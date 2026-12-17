export function isPublicAddress(address: string) {
  if (address.includes(":")) {
    const canonical = new URL(`https://[${address}]/`).hostname.slice(1, -1);
    const [first, second = "0"] = canonical.split(":");
    const prefix = parseInt(first, 16);
    const subnet = parseInt(second || "0", 16);
    return prefix >= 0x2000 && prefix <= 0x3fff &&
      prefix !== 0x2002 &&
      !(prefix === 0x2001 && (subnet < 0x200 || subnet === 0xdb8)) &&
      !(prefix === 0x3fff && subnet < 0x1000);
  }
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

/** The caller must use one of these addresses for the socket and the hostname for TLS. */
export async function resolvePublicHost(host: string, signal = AbortSignal.timeout(10000)) {
  const { lookup } = await import("node:dns/promises");
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const addresses = await Promise.race([
    lookup(host, { all: true }),
    new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    }),
  ]).finally(() => signal.removeEventListener("abort", abort));
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address)))
    return null;
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}
