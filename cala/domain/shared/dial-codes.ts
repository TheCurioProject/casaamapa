/**
 * Calling code of every country and, where all its numbers have the same size,
 * their national length. COMMON also helps to read numbers typed without "+".
 */
export type Dial = [code: string, digits?: number];
export const COMMON: Record<string, Dial> = {
  MX: ["52", 10], US: ["1", 10], CA: ["1", 10], PR: ["1", 10], DO: ["1", 10], JM: ["1", 10],
  ES: ["34", 9], FR: ["33", 9], PT: ["351", 9], IT: ["39"], DE: ["49"], GB: ["44", 10], IE: ["353"],
  NL: ["31", 9], BE: ["32"], LU: ["352"], CH: ["41", 9], AT: ["43"], DK: ["45", 8], SE: ["46"], NO: ["47", 8],
  FI: ["358"], IS: ["354"], PL: ["48", 9], CZ: ["420", 9], SK: ["421", 9], HU: ["36"], RO: ["40", 9],
  BG: ["359"], GR: ["30", 10], HR: ["385"], SI: ["386"], RS: ["381"], UA: ["380", 9], RU: ["7", 10], TR: ["90", 10],
  IL: ["972"], AE: ["971"], SA: ["966"], QA: ["974"], EG: ["20"], MA: ["212", 9], ZA: ["27", 9], NG: ["234"], KE: ["254"],
  CO: ["57", 10], AR: ["54"], CL: ["56", 9], PE: ["51"], BR: ["55"], UY: ["598"], PY: ["595"], BO: ["591"],
  EC: ["593"], VE: ["58", 10], GT: ["502", 8], SV: ["503", 8], HN: ["504", 8], NI: ["505", 8], CR: ["506", 8],
  PA: ["507"], CU: ["53"], BZ: ["501"], JP: ["81"], CN: ["86"], KR: ["82"], IN: ["91", 10], ID: ["62"], TH: ["66"],
  VN: ["84"], PH: ["63"], MY: ["60"], SG: ["65", 8], HK: ["852", 8], TW: ["886"], AU: ["61", 9], NZ: ["64"],
};

const rest =
  "AD376 AF93 AL355 AM374 AO244 AW297 AZ994 BA387 BD880 BF226 BH973 BI257 BJ229 BN673 BQ599 BT975 BW267 BY375 " +
  "CD243 CF236 CG242 CI225 CK682 CM237 CV238 CW599 CY357 DJ253 DZ213 EE372 ER291 ET251 FJ679 FK500 FM691 FO298 " +
  "GA241 GE995 GF594 GH233 GI350 GL299 GM220 GN224 GP590 GQ240 GW245 GY592 HT509 IQ964 IR98 JO962 KG996 KH855 " +
  "KI686 KM269 KP850 KW965 KZ7 LA856 LB961 LI423 LK94 LR231 LS266 LT370 LV371 LY218 MC377 MD373 ME382 MG261 " +
  "MH692 MK389 ML223 MM95 MN976 MO853 MQ596 MR222 MT356 MU230 MV960 MW265 MZ258 NA264 NC687 NE227 NP977 NR674 " +
  "NU683 OM968 PF689 PG675 PK92 PM508 PS970 PW680 RE262 RW250 SB677 SC248 SD249 SH290 SL232 SM378 SN221 SO252 " +
  "SR597 SS211 ST239 SY963 SZ268 TD235 TG228 TJ992 TK690 TL670 TM993 TN216 TO676 TV688 TZ255 UG256 UZ998 VA39 " +
  "VU678 WF681 WS685 XK383 YE967 ZM260 ZW263";

/** Countries under +1: only their area codes tell them apart. */
const AREAS: Record<string, string> = {
  CA: "204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942",
  PR: "787 939", DO: "809 829 849", JM: "876 658", BS: "242", BB: "246", AI: "264", AG: "268", VG: "284", VI: "340",
  KY: "345", BM: "441", GD: "473", TC: "649", MS: "664", MP: "670", GU: "671", AS: "684", SX: "721", LC: "758",
  DM: "767", VC: "784", TT: "868", KN: "869",
};

export const DIAL: Record<string, Dial> = { ...COMMON };
for (const entry of rest.split(" ")) DIAL[entry.slice(0, 2)] = [entry.slice(2)];
DIAL.KZ = ["7", 10];
for (const iso of Object.keys(AREAS)) DIAL[iso] = ["1", 10];

/** Calling code → its main country ("1" → US, "7" → RU, "39" → IT). */
const MAIN = new Map<string, string>([["1", "US"]]);
for (const [iso, [code]] of Object.entries(DIAL)) if (!MAIN.has(code)) MAIN.set(code, iso);
const AREA = new Map(Object.entries(AREAS).flatMap(([iso, list]) => list.split(" ").map((area) => [area, iso] as const)));

/** Calling code at the start of an international number (its digits, no "+"). */
export const codeOf = (digits: string) => [1, 2, 3].map((n) => digits.slice(0, n)).find((c) => MAIN.has(c)) ?? "";
/** National length of the numbers of a calling code, when it is always the same. */
export const sizeOf = (code: string) => DIAL[MAIN.get(code) ?? ""]?.[1];
/** Country of an international number; "" when its code doesn't exist. */
export function countryOf(digits: string): string {
  const code = codeOf(digits);
  if (code === "1") return AREA.get(digits.slice(1, 4)) ?? "US";
  if (code === "7") return /^7[67]/.test(digits) ? "KZ" : "RU";
  return MAIN.get(code) ?? "";
}
