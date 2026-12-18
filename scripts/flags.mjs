// Makes public/flags/*.webp (88×66) from the SVGs of flag-icons (MIT):
//   npm pack flag-icons@7.2.3 && tar xzf flag-icons-*.tgz
//   npx tsx scripts/flags.mjs package/flags/4x3
// Pictures and not emoji: Windows doesn't draw flag emoji.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DIAL } from "../src/cala/domain/shared/dial-codes.ts";

const from = process.argv[2];
if (!from) throw new Error("Indica la carpeta flags/4x3 de flag-icons.");
mkdirSync("public/flags", { recursive: true });
for (const iso of Object.keys(DIAL)) {
  const name = iso.toLowerCase();
  await sharp(join(from, `${name}.svg`), { density: 144 }).resize(88, 66, { fit: "fill" }).webp({ quality: 82, effort: 6 }).toFile(`public/flags/${name}.webp`);
}
console.log(`✓ ${Object.keys(DIAL).length} banderas`);
