import { expect, test } from "vitest";
import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { createRequire } from "node:module";
import { encryptPush, fromBase64Url, toBase64Url, vapidHeader } from "@/lib/cala/web-push";

const require = createRequire(import.meta.url);

test("a browser can read what CALA encrypts (checked with the reference library)", async () => {
  // http_ece is the reference RFC 8188/8291 implementation (dev dependency).
  const ece = require(require.resolve("http_ece", { paths: [require.resolve("web-push")] })) as {
    decrypt(b: Buffer, o: object): Buffer;
  };
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  const auth = randomBytes(16);
  for (const text of ["hola", JSON.stringify({ title: "Nueva reserva 🌊", body: "Sofía · Hab. 3" }), "x".repeat(3000)]) {
    const body = await encryptPush(text, { p256dh: toBase64Url(browser.getPublicKey()), auth: toBase64Url(auth) });
    const plain = ece.decrypt(Buffer.from(body), { version: "aes128gcm", privateKey: browser, authSecret: auth });
    expect(plain.toString("utf8")).toBe(text);
  }
});

test("the VAPID token is signed by the configured key and names the push service", async () => {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  const publicKey = toBase64Url(pair.getPublicKey());
  const header = await vapidHeader("https://fcm.googleapis.com", "mailto:a@b.mx", publicKey, toBase64Url(pair.getPrivateKey()));
  const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  expect(key).toBe(publicKey);
  const [h, c, s] = token.split(".");
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "mailto:a@b.mx" });
  expect(claims.exp - Date.now() / 1000).toBeLessThan(24 * 3600);
  const raw = fromBase64Url(publicKey);
  const jwk = { kty: "EC", crv: "P-256", x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33)) };
  expect(
    verify("sha256", Buffer.from(`${h}.${c}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")),
  ).toBe(true);
});
