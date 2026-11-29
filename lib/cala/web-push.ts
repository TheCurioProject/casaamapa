/**
 * Web Push with the platform's WebCrypto (RFC 8291 aes128gcm + RFC 8292 VAPID):
 * native speed on Cloudflare Workers and Node, and no dependencies.
 */
const utf8 = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export function fromBase64Url(value: string): Bytes {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
export function toBase64Url(bytes: ArrayBuffer | Uint8Array) {
  let binary = "";
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function join(...parts: (ArrayBuffer | Uint8Array)[]): Bytes {
  const arrays = parts.map((p) => new Uint8Array(p));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}
async function hkdf(salt: Bytes, secret: ArrayBuffer | Bytes, info: Bytes, length: number) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** Encrypted body for one device. `fixed` only makes tests reproducible. */
export async function encryptPush(
  payload: string,
  device: { p256dh: string; auth: string },
  fixed?: { salt: Bytes; keys: CryptoKeyPair },
) {
  const clientPublic = fromBase64Url(device.p256dh);
  const authSecret = fromBase64Url(device.auth);
  const keys =
    fixed?.keys ??
    ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const peer = await crypto.subtle.importKey("raw", clientPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, keys.privateKey, 256);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(authSecret, shared, join(utf8.encode("WebPush: info\0"), clientPublic, serverPublic), 32);
  const contentKey = await hkdf(salt, ikm, utf8.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(utf8.encode(payload), new Uint8Array([2])));
  const size = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return join(salt, size, new Uint8Array([serverPublic.length]), serverPublic, sealed);
}

const tokens = new Map<string, { value: string; until: number }>();
/** VAPID header for a push service (one signature per service every 6 h). */
export async function vapidHeader(audience: string, subject: string, publicKey: string, privateKey: string) {
  const cached = tokens.get(audience + publicKey);
  if (cached && cached.until > Date.now()) return cached.value;
  const pub = fromBase64Url(publicKey);
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33, 65)), d: privateKey },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const part = (value: unknown) => toBase64Url(utf8.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(unsigned));
  const value = `vapid t=${unsigned}.${toBase64Url(signature)}, k=${publicKey}`;
  tokens.set(audience + publicKey, { value, until: Date.now() + 6 * 3600_000 });
  return value;
}

/** The browsers' own push services: CALA never posts to any other address. */
export function pushEndpoint(value: string) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const known = /(^|\.)(googleapis\.com|google\.com|mozilla\.com|mozilla\.org|windows\.com|apple\.com)$/;
  return url.protocol === "https:" && !url.port && !url.username && known.test(url.hostname) ? url : null;
}

export async function sendPush(
  device: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapid: { subject: string; publicKey: string; privateKey: string },
  options: { ttl: number; urgency: "normal" | "high" },
) {
  const endpoint = pushEndpoint(device.endpoint);
  if (!endpoint) throw new Error("unknown push service");
  return fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(options.ttl),
      Urgency: options.urgency,
      Authorization: await vapidHeader(endpoint.origin, vapid.subject, vapid.publicKey, vapid.privateKey),
    },
    body: await encryptPush(payload, device),
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
}
