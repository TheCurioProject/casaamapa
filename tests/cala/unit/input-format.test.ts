import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { codeOf, DIAL } from "@/cala/domain/shared/dial-codes";
import * as f from "@/cala/domain/shared/input-format";
import { parseMoney } from "@/cala/domain/shared/money";

describe("phones", () => {
  test.each([
    ["55 1234 5678", "MX", "+525512345678"],
    ["(322) 123-4567", "MX", "+523221234567"],
    ["52 322 123 4567", "MX", "+523221234567"],
    ["+52 1 322 123 4567", "MX", "+523221234567"],
    ["5213221234567", "MX", "+523221234567"],
    ["044 55 1234 5678", "MX", "+525512345678"],
    ["0052 5512345678", "MX", "+525512345678"],
    ["34612345678", "MX", "+34612345678"],
    ["14155550100", "MX", "+14155550100"],
    ["(415) 555-0100", "US", "+14155550100"],
    ["612 345 678", "ES", "+34612345678"],
    ["07911 123456", "GB", "+447911123456"],
    ["+44 (0)20 7946 0958", "GB", "+442079460958"],
    ["5512345678", "OTHER", "+525512345678"],
    // Not understood with certainty: left as written.
    ["12345", "MX", "12345"],
    ["+52 55 1234", "MX", "+52 55 1234"],
    ["5512345678 ext 12", "MX", "5512345678 ext 12"],
    ["5512345678/3312345678", "MX", "5512345678/3312345678"],
    ["", "MX", ""],
  ])("%s (%s) → %s", (raw, country, out) => {
    expect(f.formatPhone(raw, country)).toBe(out);
    expect(f.formatPhone(out, country)).toBe(out);
  });
  test("spaced for guests", () => {
    expect(f.formatPhoneSpaced("3221234567")).toBe("+52 322 123 4567");
    expect(f.formatPhoneSpaced("612345678", "ES")).toBe("+34 612 345 678");
    expect(f.formatPhoneSpaced("12")).toBe("12");
  });
});
describe("calling code chosen from the menu", () => {
  test.each([
    ["MX", "322 123 4567", "+523221234567"],
    ["MX", "044 55 1234 5678", "+525512345678"],
    ["MX", "525512345678", "+525512345678"],
    ["GB", "07911 123456", "+447911123456"],
    ["IT", "06 6982 1234", "+390669821234"],
    // 55 is also an area of Brazil, and 49… a number of Germany.
    ["BR", "55 99999 1234", "+5555999991234"],
    ["SN", "77 123 45 67", "+221771234567"],
    ["US", "+34 612 345 678", "+34612345678"],
    ["MX", "", ""],
  ])("%s · %s → %s", (country, typed, out) => expect(f.joinPhone(country, typed)).toBe(out));
  test.each([
    ["MX", "55123456"], ["US", "555123456"], ["ES", "61234567"], ["DE", "123"], ["UY", "1234"], ["MX", "33123456789"],
  ])("%s · %s is not taken as valid", (country, typed) => {
    const value = f.joinPhone(country, typed);
    expect(f.guestProblem(f.formatGuest({ email: "", phone: value, country: "MX" }))).toContain("teléfono");
    expect(f.splitPhone(value)).toEqual({ country, national: typed });
  });
  test.each([
    ["+523221234567", "MX", "322 123 4567"],
    ["+5213221234567", "MX", "322 123 4567"],
    ["+52 322 123 4567", "MX", "322 123 4567"],
    ["+14155550100", "US", "415 555 0100"],
    ["+14165550100", "CA", "416 555 0100"],
    ["+18095550100", "DO", "809 555 0100"],
    ["+77012345678", "KZ", "701 234 5678"],
    ["3221234567", "", "3221234567"],
    ["", "", ""],
  ])("%s is shown as %s %s", (raw, country, national) => expect(f.splitPhone(raw)).toEqual({ country, national }));
  test("every country has a code of its own list and a flag", () => {
    for (const [iso, [code]] of Object.entries(DIAL)) {
      expect(codeOf(code + "5550100000")).toBe(code);
      expect(existsSync(`public/flags/${iso.toLowerCase()}.webp`), iso).toBe(true);
    }
  });
});
test.each([
  [" Ana@Gmial,com ", "ana@gmail.com"],
  ["Ana Ruiz <ana@hotel.mx>", "ana@hotel.mx"],
  ["mailto:ana@hotmail.con.", "ana@hotmail.com"],
  ["ana@empresa.co", "ana@empresa.co"],
  ["ana@gmail.co", "ana@gmail.co"],
  ["ana", "ana"],
])("email %s → %s", (raw, out) => expect(f.formatEmail(raw)).toBe(out));
test.each([
  ["$1,500.50 MXN", "1500.50"],
  ["1.500,50", "1500.50"],
  ["1,500", "1500"],
  ["1.500", "1500"],
  ["1,234,567", "1234567"],
  ["1500,5", "1500.5"],
  ["2 800", "2800"],
  ["MXN 2800", "2800"],
  ["16%", "16"],
  ["2800 pesos", "2800"],
  [".5", "0.5"],
  ["0.001", "0.001"],
  ["-50", "-50"],
  ["12,34,567", "12,34,567"],
  ["1,500,00", "1,500,00"],
  ["mil", "mil"],
])("money %s → %s", (raw, out) => expect(f.formatMoney(raw)).toBe(out));
test("amounts are read the way they are written", () => {
  expect(parseMoney("$2,800")).toBe(280000);
  expect(() => parseMoney("-50")).toThrow();
});
test.each([
  ["maría de la cruz", "María de la Cruz"],
  ["JOSÉ LUIS", "José Luis"],
  ["  ana   ruiz ", "Ana Ruiz"],
  ["jean-pierre o'neil", "Jean-Pierre O'Neil"],
  ["McDonald", "McDonald"],
  ["JP", "JP"],
])("name %s → %s", (raw, out) => expect(f.formatName(raw)).toBe(out));
test.each([
  ["México", "MX"],
  ["mx", "MX"],
  ["Estados Unidos", "US"],
  ["EE.UU.", "US"],
  ["Germany", "DE"],
  ["uk", "GB"],
  ["reino unido", "GB"],
  ["Narnia", "Narnia"],
])("country %s → %s", (raw, out) => expect(f.formatCountry(raw)).toBe(out));
test.each([
  ["Español", "es"],
  ["es_mx", "es-MX"],
  ["EN", "en"],
])("language %s → %s", (raw, out) => expect(f.formatLanguage(raw)).toBe(out));
test("links", () => {
  expect(f.formatUrl("www.hotel.mx/aviso")).toBe("https://www.hotel.mx/aviso");
  expect(f.formatUrl("HTTPS//hotel.mx")).toBe("https://hotel.mx");
  expect(f.formatUrl("http:/hotel.mx")).toBe("http://hotel.mx");
  expect(f.formatUrl("https://maps.app.goo.gl/AbC?x=1")).toBe("https://maps.app.goo.gl/AbC?x=1");
  expect(f.formatUrl("hola")).toBe("hola");
  expect(f.formatUrl("javascript:alert(1)")).toBe("javascript:alert(1)");
  expect(f.formatUrl("ana@hotel.mx", true)).toBe("mailto:ana@hotel.mx");
  expect(f.formatUrl("322 123 4567", true)).toBe("tel:+523221234567");
});
test("a guest is ready to save, or says what is wrong", () => {
  const guest = f.formatGuest({ firstName: "ana", lastName: "RUIZ", email: "ANA@x.mx", phone: "3001234567", country: "colombia", notes: "ana" });
  expect(guest).toEqual({ firstName: "Ana", lastName: "Ruiz", email: "ana@x.mx", phone: "+573001234567", country: "CO", notes: "ana" });
  expect(f.guestProblem(guest)).toBe("");
  expect(f.guestProblem({ ...guest, phone: "12" })).toMatch(/teléfono/);
  expect(f.guestProblem({ ...guest, country: "Narnia" })).toMatch(/país/);
});
