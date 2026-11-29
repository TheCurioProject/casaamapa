/**
 * Small SMTP client for the host's own mailbox (465 TLS, 587/2525 STARTTLS).
 * Works on Cloudflare Workers (TCP sockets API) and on Node; the previous
 * library needed Node sockets that Workers only partly provide.
 */
export type SmtpConfig = { email: string; host: string; port: number; username: string; password: string };

interface Wire {
  read(): Promise<string | null>;
  write(data: string): Promise<void>;
  startTls(): Promise<void>;
  close(): Promise<void>;
}
export class SmtpError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly responseCode = 0,
    readonly response = "",
  ) {
    super(message);
  }
}

// ---- sockets ---------------------------------------------------------------
type CloudflareSocket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  startTls(): CloudflareSocket;
  close(): Promise<void>;
  opened?: Promise<unknown>;
};
type CloudflareConnect = (
  address: { hostname: string; port: number },
  options: { secureTransport: "on" | "starttls"; allowHalfOpen: boolean },
) => CloudflareSocket;

/** Set by cloudflare-worker.mjs (`import { connect } from "cloudflare:sockets"`). */
const cloudflareConnect = () => (globalThis as { __calaConnect?: CloudflareConnect }).__calaConnect;

function cloudflareWire(connect: CloudflareConnect, config: SmtpConfig): Wire {
  let socket = connect(
    { hostname: config.host, port: config.port },
    { secureTransport: config.port === 465 ? "on" : "starttls", allowHalfOpen: false },
  );
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  return {
    async read() {
      const { value, done } = await reader.read();
      return done ? null : decoder.decode(value, { stream: true });
    },
    write: (data) => writer.write(new TextEncoder().encode(data)),
    async startTls() {
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
    },
    close: () => socket.close().catch(() => {}),
  };
}

async function nodeWire(config: SmtpConfig): Promise<Wire> {
  const net = await import("node:net");
  const tls = await import("node:tls");
  type Socket = import("node:net").Socket;
  let queue: string[] = [];
  let waiting: ((v: string | null) => void) | null = null;
  let ended: Error | true | null = null;
  const give = (v: string | null) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(v);
    } else if (v !== null) queue.push(v);
  };
  const attach = (s: Socket) => {
    s.on("data", (d: Buffer) => give(d.toString("utf8")));
    s.on("error", (e: Error) => {
      ended = e;
      give(null);
    });
    s.on("close", () => {
      ended ??= true;
      give(null);
    });
    s.setTimeout(20000, () => s.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    return s;
  };
  const ready = (s: Socket, event: string) =>
    new Promise<Socket>((resolve, reject) => {
      s.once(event, () => resolve(s));
      s.once("error", reject);
    });
  const direct = config.port === 465;
  let socket: Socket = direct
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });
  await ready(socket, direct ? "secureConnect" : "connect");
  attach(socket);
  return {
    async read() {
      if (queue.length) return queue.shift()!;
      if (ended) {
        if (ended !== true) throw ended;
        return null;
      }
      const value = await new Promise<string | null>((resolve) => (waiting = resolve));
      if (value === null && ended && ended !== true) throw ended;
      return value;
    },
    write: (data) =>
      new Promise((resolve, reject) => socket.write(data, "utf8", (e) => (e ? reject(e) : resolve()))),
    async startTls() {
      socket.removeAllListeners("data").removeAllListeners("close").removeAllListeners("error");
      socket.setTimeout(0);
      queue = [];
      socket = tls.connect({ socket, servername: config.host });
      await ready(socket, "secureConnect");
      attach(socket);
    },
    async close() {
      socket.destroy();
    },
  };
}

// ---- protocol --------------------------------------------------------------
const base64 = (text: string) => {
  let binary = "";
  for (const b of new TextEncoder().encode(text)) binary += String.fromCharCode(b);
  return btoa(binary);
};
const wrap = (text: string) => text.replace(/.{1,76}/g, "$&\r\n").trimEnd();

export class SmtpConnection {
  private wire: Wire | null = null;
  private buffer = "";
  constructor(private config: SmtpConfig) {}

  private async line(): Promise<string> {
    for (;;) {
      const i = this.buffer.indexOf("\n");
      if (i >= 0) {
        const line = this.buffer.slice(0, i).replace(/\r$/, "");
        this.buffer = this.buffer.slice(i + 1);
        return line;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        this.wire!.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new SmtpError("timeout", "ETIMEDOUT")), 20000);
        }),
      ]).finally(() => clearTimeout(timer));
      if (chunk === null) throw new SmtpError("connection closed", "ECONNECTION");
      // No mail server answers this much: whoever does is not one.
      if (this.buffer.length + chunk.length > 64_000) throw new SmtpError("answer too long", "EPROTOCOL");
      this.buffer += chunk;
    }
  }
  private async reply(expected: number[], failure = "EPROTOCOL") {
    const lines: string[] = [];
    for (;;) {
      const line = await this.line();
      lines.push(line);
      if (lines.length > 100) throw new SmtpError("answer too long", "EPROTOCOL");
      if (!/^\d{3}-/.test(line)) break;
    }
    const text = lines.join(" ");
    const code = Number(text.slice(0, 3));
    if (!expected.includes(code)) throw new SmtpError(`SMTP ${text}`.slice(0, 400), failure, code, text.slice(0, 400));
    return lines;
  }
  private async send_(command: string, expected: number[], failure?: string) {
    await this.wire!.write(command + "\r\n");
    return this.reply(expected, failure);
  }

  /** Connects and signs in (once; later calls reuse the connection). */
  async open() {
    if (this.wire) return;
    const connect = cloudflareConnect();
    try {
      this.wire = connect ? cloudflareWire(connect, this.config) : await nodeWire(this.config);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "ECONNECTION";
      throw new SmtpError((error as Error).message, code);
    }
    try {
      await this.reply([220], "ECONNECTION");
      await this.send_("EHLO cala.app", [250]);
      if (this.config.port !== 465) {
        // Never sends the password over an unencrypted connection.
        await this.send_("STARTTLS", [220], "ESOCKET");
        this.buffer = "";
        await this.wire.startTls();
        await this.send_("EHLO cala.app", [250]);
      }
      await this.send_("AUTH LOGIN", [334], "EAUTH");
      await this.send_(base64(this.config.username), [334], "EAUTH");
      await this.send_(base64(this.config.password), [235], "EAUTH");
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async send(message: ReturnType<typeof textMessage>) {
    await this.send_(`MAIL FROM:<${message.from}>`, [250]);
    await this.send_(`RCPT TO:<${message.to}>`, [250, 251]);
    await this.send_("DATA", [354]);
    await this.wire!.write(message.data.replace(/^\./gm, "..") + "\r\n.\r\n");
    await this.reply([250]);
  }

  async close() {
    const wire = this.wire;
    this.wire = null;
    this.buffer = "";
    if (!wire) return;
    await wire.write("QUIT\r\n").catch(() => {});
    await wire.close().catch(() => {});
  }
}

// ---- message ---------------------------------------------------------------
/** Header text can never add lines (header injection). */
const clean = (value: string) => value.replace(/[\r\n\0]+/g, " ").trim();
function encodeHeader(value: string) {
  const text = clean(value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let word = "";
  for (const char of text) {
    if (new TextEncoder().encode(word + char).length > 42) {
      words.push(word);
      word = "";
    }
    word += char;
  }
  words.push(word);
  return words.map((w) => `=?UTF-8?B?${base64(w)}?=`).join("\r\n ");
}
function address(value: string) {
  const text = clean(value);
  if (!/^[^\s<>@"(),;:\\]+@[^\s<>@"(),;:\\]+$/.test(text)) throw new SmtpError("invalid address", "EENVELOPE", 501, "5.1.0 invalid recipient");
  return text;
}

export function textMessage(input: {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string | null;
  references?: string[];
  headers?: Record<string, string>;
}) {
  const from = address(input.from.address);
  const to = address(input.to);
  const id = `<${crypto.randomUUID()}@${from.split("@")[1]}>`;
  const name = encodeHeader(input.from.name.replace(/["<>]/g, ""));
  const headers = [
    `From: ${/^=\?/.test(name) ? name : `"${name}"`} <${from}>`,
    `To: ${to}`,
    `Subject: ${encodeHeader(input.subject)}`,
    `Message-ID: ${id}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${clean(input.inReplyTo)}`] : []),
    ...(input.references?.length ? [`References: ${input.references.map(clean).join(" ")}`] : []),
    ...Object.entries(input.headers ?? {}).map(([k, v]) => `${k}: ${clean(v)}`),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ];
  return { from, to, id, data: `${headers.join("\r\n")}\r\n\r\n${wrap(base64(input.text.replace(/\r?\n/g, "\r\n")))}` };
}
