import { afterEach, expect, test } from "vitest";
import { createServer, type Server, type Socket } from "node:net";
import { SmtpConnection, textMessage } from "@/lib/cala/connectors/smtp-client";

type Session = { commands: string[]; data: string };
/** Scripted SMTP peer. Speaks over any pair of "send"/"receive" functions. */
function peer(session: Session, say: (s: string) => void, options: { auth?: string } = {}) {
  let mode: "command" | "data" = "command";
  let buffer = "";
  let step = 0;
  return (chunk: string) => {
    buffer += chunk;
    for (;;) {
      if (mode === "data") {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        session.data = buffer.slice(0, end);
        buffer = buffer.slice(end + 5);
        mode = "command";
        say("250 2.0.0 OK\r\n");
        continue;
      }
      const i = buffer.indexOf("\r\n");
      if (i < 0) return;
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      session.commands.push(line);
      if (step > 0) {
        step++;
        if (step === 2) say("334 UGFzc3dvcmQ6\r\n");
        else {
          step = 0;
          say(options.auth ?? "235 2.7.0 Accepted\r\n");
        }
      } else if (/^EHLO/.test(line)) say("250-hola\r\n250-STARTTLS\r\n250 AUTH LOGIN\r\n");
      else if (line === "AUTH LOGIN") {
        step = 1;
        say("334 VXNlcm5hbWU6\r\n");
      } else if (line === "DATA") {
        mode = "data";
        say("354 go\r\n");
      } else if (line === "STARTTLS") say("220 ready\r\n");
      else if (line === "QUIT") say("221 bye\r\n");
      else say("250 OK\r\n");
    }
  };
}

/** Same interface as `connect` of cloudflare:sockets. */
function cloudflareSockets(session: Session, log: string[], options: { auth?: string; greeting?: string } = {}) {
  return (address: { hostname: string; port: number }, opts: { secureTransport: string }) => {
    log.push(`${address.hostname}:${address.port}:${opts.secureTransport}`);
    const make = () => {
      let out!: ReadableStreamDefaultController<Uint8Array>;
      const readable = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
      const say = (s: string) => out.enqueue(new TextEncoder().encode(s));
      const receive = peer(session, say, options);
      const writable = new WritableStream<Uint8Array>({ write: (d) => receive(new TextDecoder().decode(d)) });
      return { readable, writable, say, close: async () => {} };
    };
    const first = make();
    first.say(options.greeting ?? "220 smtp ready\r\n");
    return {
      ...first,
      startTls() {
        log.push("tls");
        return { ...make(), startTls: () => undefined };
      },
    };
  };
}
const config = { email: "casa@x.mx", host: "smtp.x.mx", port: 587, username: "casa@x.mx", password: "clave" };
afterEach(() => {
  delete (globalThis as { __calaConnect?: unknown }).__calaConnect;
});

test("on Workers: STARTTLS before the password, dot-stuffing and UTF-8", async () => {
  const session: Session = { commands: [], data: "" };
  const log: string[] = [];
  (globalThis as { __calaConnect?: unknown }).__calaConnect = cloudflareSockets(session, log);
  const smtp = new SmtpConnection(config);
  await smtp.open();
  const message = textMessage({
    from: { name: "Posada Ñandú", address: "casa@x.mx" },
    to: "ana.123@guest.booking.com",
    subject: "Re: ¿Llegada a las 13:00?",
    text: "¡Claro que sí!\n.oculto\nTe esperamos 🌊",
    inReplyTo: "<abc@booking.com>",
    references: ["<abc@booking.com>"],
    headers: { "X-CALA-Message": "id-1" },
  });
  await smtp.send(message);
  await smtp.close();
  expect(log).toEqual(["smtp.x.mx:587:starttls", "tls"]);
  const i = (c: string) => session.commands.findIndex((x) => x.startsWith(c));
  expect(i("STARTTLS")).toBeLessThan(i("AUTH LOGIN"));
  expect(session.commands).toContain(Buffer.from("clave").toString("base64"));
  expect(session.commands).toContain("MAIL FROM:<casa@x.mx>");
  expect(session.commands).toContain("RCPT TO:<ana.123@guest.booking.com>");
  const [head, body] = session.data.split("\r\n\r\n");
  expect(Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8")).toBe("¡Claro que sí!\r\n.oculto\r\nTe esperamos 🌊");
  expect(head).toContain("In-Reply-To: <abc@booking.com>");
  expect(head).toContain("X-CALA-Message: id-1");
  const subject = /^Subject: ([\s\S]*?)\r\n(?! )/m.exec(head)![1];
  expect(
    subject.replace(/\r\n /g, "").replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8")),
  ).toBe("Re: ¿Llegada a las 13:00?");
});

test("port 465 is encrypted from the first byte and a wrong password is reported as such", async () => {
  const log: string[] = [];
  (globalThis as { __calaConnect?: unknown }).__calaConnect = cloudflareSockets(
    { commands: [], data: "" },
    log,
    { auth: "535-5.7.8 Username and Password not accepted\r\n535 5.7.8 x\r\n" },
  );
  await expect(new SmtpConnection({ ...config, port: 465 }).open()).rejects.toMatchObject({ code: "EAUTH", responseCode: 535 });
  expect(log).toEqual(["smtp.x.mx:465:on"]);
});

test("on Node it talks to a real socket and refuses to go on without STARTTLS", async () => {
  const session: Session = { commands: [], data: "" };
  let open: Socket | undefined;
  const server: Server = createServer((s) => {
    open = s;
    const receive = peer(session, (x) => s.write(x.replace("220 ready", "454 TLS not available")));
    s.write("220 hola\r\n");
    s.on("data", (d) => receive(d.toString()));
    s.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  await expect(new SmtpConnection({ ...config, host: "127.0.0.1", port }).open()).rejects.toMatchObject({ code: "ESOCKET" });
  expect(session.commands).not.toContain("AUTH LOGIN");
  open?.destroy();
  server.close();
  await expect(new SmtpConnection({ ...config, host: "127.0.0.1", port: 1 }).open()).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test("nothing typed by a person can add headers or recipients", () => {
  const m = textMessage({
    from: { name: 'X"\r\nBcc: todos@x.mx', address: "casa@x.mx" },
    to: "a@x.mx",
    subject: "hola\r\nBcc: otro@x.mx",
    text: "x",
  });
  expect(m.data.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/m);
  for (const to of ["a@x.mx>\r\nRCPT TO:<b@x.mx", "a@x.mx, b@x.mx", "sin arroba"])
    expect(() => textMessage({ from: { name: "x", address: "casa@x.mx" }, to, subject: "x", text: "x" })).toThrow();
});
