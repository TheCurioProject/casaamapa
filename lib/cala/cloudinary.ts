import { createHash } from "node:crypto";
import { DomainError } from "@/cala/domain/shared/errors";

/**
 * Private document storage on Cloudinary (raw files, delivery type
 * "authenticated"): nothing is reachable by a public URL. Uploads are signed
 * for one exact path (`cala/<organization>/<property>/<uuid>/<file>`), so a
 * browser can only write where the server allowed; downloads use short-lived
 * signed links. Configure CLOUDINARY_URL=cloudinary://<key>:<secret>@<cloud>.
 */
type Credentials = { cloud: string; key: string; secret: string };

export function cloudinaryCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | null {
  const url = env.CLOUDINARY_URL?.trim();
  if (url) {
    const match = /^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)/.exec(url);
    if (match) return { key: match[1], secret: match[2], cloud: match[3] };
  }
  if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET)
    return { cloud: env.CLOUDINARY_CLOUD_NAME, key: env.CLOUDINARY_API_KEY, secret: env.CLOUDINARY_API_SECRET };
  return null;
}
export const cloudinaryConfigured = () => cloudinaryCredentials() !== null;

function credentials() {
  const c = cloudinaryCredentials();
  if (!c) throw new DomainError("STORAGE_UNAVAILABLE", "El almacenamiento de documentos no está configurado.", 503);
  return c;
}

/** Cloudinary API signature: sorted key=value pairs + secret, SHA-1. */
export function cloudinarySignature(params: Record<string, string | number | boolean>, secret: string) {
  const payload = Object.keys(params)
    .filter((k) => params[k] !== "" && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1").update(payload + secret).digest("hex");
}

const FOLDER = "cala";
export const publicIdOf = (path: string) => `${FOLDER}/${path}`;
const now = () => Math.floor(Date.now() / 1000);

/** Form fields for one direct browser upload to exactly `path`. */
export function cloudinaryUpload(path: string) {
  const { cloud, key, secret } = credentials();
  const params = { overwrite: "false", public_id: publicIdOf(path), timestamp: now(), type: "authenticated" };
  return {
    url: `https://api.cloudinary.com/v1_1/${cloud}/raw/upload`,
    fields: { ...params, timestamp: String(params.timestamp), api_key: key, signature: cloudinarySignature(params, secret) },
  };
}

/** Real size of the stored file (never trusted from the browser). */
export async function cloudinaryInfo(path: string) {
  const { cloud, key, secret } = credentials();
  const id = publicIdOf(path).split("/").map(encodeURIComponent).join("/");
  const response = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/resources/raw/authenticated/${id}`, {
    headers: { Authorization: "Basic " + Buffer.from(`${key}:${secret}`).toString("base64") },
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!response?.ok)
    throw new DomainError("UPLOAD_MISSING", "El archivo no terminó de subirse. Vuelve a intentarlo.", 409);
  const json = (await response.json()) as { bytes?: number };
  return { size: Number(json.bytes ?? 0) };
}

export async function cloudinaryDestroy(path: string) {
  const { cloud, key, secret } = credentials();
  const params = { public_id: publicIdOf(path), timestamp: now(), type: "authenticated", invalidate: "true" };
  const body = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    api_key: key,
    signature: cloudinarySignature(params, secret),
  });
  await fetch(`https://api.cloudinary.com/v1_1/${cloud}/raw/destroy`, { method: "POST", body });
}

/** Every file under `folder` (one workspace), registered or not. */
export async function cloudinaryDestroyFolder(folder: string) {
  const { cloud, key, secret } = credentials();
  const query = new URLSearchParams({ prefix: publicIdOf(folder), invalidate: "true" });
  // Up to 1,000 files per call.
  for (let round = 0; round < 10; round++) {
    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/resources/raw/authenticated?${query}`, {
      method: "DELETE",
      headers: { Authorization: "Basic " + Buffer.from(`${key}:${secret}`).toString("base64") },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Cloudinary respondió ${response.status}`);
    const json = (await response.json()) as { partial?: boolean; next_cursor?: string };
    if (!json.partial) return;
    if (json.next_cursor) query.set("next_cursor", json.next_cursor);
  }
  throw new Error("Cloudinary: quedan archivos por borrar");
}

/** Signed, expiring download link (default 2 minutes). */
export function cloudinaryDownloadUrl(path: string, seconds = 120) {
  const { cloud, key, secret } = credentials();
  const params = {
    attachment: "true",
    expires_at: now() + seconds,
    public_id: publicIdOf(path),
    timestamp: now(),
    type: "authenticated",
  };
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    api_key: key,
    signature: cloudinarySignature(params, secret),
  });
  return `https://api.cloudinary.com/v1_1/${cloud}/raw/download?${query}`;
}
