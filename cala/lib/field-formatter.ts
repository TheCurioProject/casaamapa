import {
  E164,
  formatCountry,
  formatEmail,
  formatLanguage,
  formatMoney,
  formatName,
  formatPhone,
  formatPhoneSpaced,
  formatPostalCode,
  formatUrl,
} from "@/cala/domain/shared/input-format";

/**
 * Corrects the format of every field of a page when the person leaves it, presses
 * Enter or reaches for a button. One listener for all: a field is recognised by
 * what it already says about itself (type="tel", inputMode="decimal",
 * name="country"…), so new forms get it for free. `data-format` chooses a format
 * by hand ("phone-spaced", "name"…) and `data-format="off"` leaves it alone.
 */
const BY_NAME: Record<string, string> = {
  firstName: "name",
  lastName: "name",
  country: "country",
  language: "language",
  postalCode: "postal",
};

function kindOf(input: HTMLInputElement): string {
  if (input.dataset.format) return input.dataset.format;
  if (input.type === "tel") return "phone";
  if (input.type === "email" || input.inputMode === "email") return "email";
  if (input.type === "url") return "url";
  if (input.type !== "text") return "";
  if (input.inputMode === "decimal") return "money";
  if (input.inputMode === "url") return "link";
  return BY_NAME[input.name] ?? (/^(given|family)-name$/.test(input.autocomplete) ? "name" : "");
}

const groupOf = (el: Element) => el.closest("form, [data-fields]");
export const COUNTRY = 'select[name="country"], input[name="country"], [data-format="country"]';
function countryFor(input: HTMLInputElement) {
  const field = groupOf(input)?.querySelector<HTMLInputElement | HTMLSelectElement>(COUNTRY);
  return field ? formatCountry(field.value) : "MX";
}

function formatted(input: HTMLInputElement, text: string): string {
  switch (kindOf(input)) {
    case "phone":
      return formatPhone(text, countryFor(input));
    case "phone-spaced":
      return formatPhoneSpaced(text, countryFor(input));
    case "email":
      return formatEmail(text);
    case "money":
      return formatMoney(text);
    case "name":
      return formatName(text);
    case "country":
      return formatCountry(text);
    case "language":
      return formatLanguage(text);
    case "postal":
      return formatPostalCode(text);
    case "url":
      return formatUrl(text);
    case "link":
      return formatUrl(text, true);
    default:
      return text;
  }
}

/** Writes like the person would, so React and plain forms both notice. */
function write(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function watchFields(): () => void {
  const before = new WeakMap<Element, string>();
  /** What was typed in a phone whose code came from the country field. */
  const typed = new WeakMap<Element, { raw: string; value: string }>();

  const enter = (e: Event) => {
    if (e.target instanceof HTMLInputElement) before.set(e.target, e.target.value);
  };
  function settle(target: EventTarget | null) {
    if (!(target instanceof HTMLInputElement) || target.readOnly || target.disabled) return;
    const raw = target.value;
    // Only what was just written: saved data isn't rewritten by looking at it.
    if (!raw.trim() || before.get(target) === raw) return;
    const value = formatted(target, raw);
    if (target.type === "tel") {
      if (E164.test(value.replace(/ /g, "")) && !raw.trim().startsWith("+")) typed.set(target, { raw, value });
      else typed.delete(target);
    }
    if (value !== raw) write(target, value);
    before.set(target, target.value);
  }
  /** The country chosen after the phone also decides its code. */
  function recode(target: EventTarget | null) {
    if (!(target instanceof Element) || !target.matches(COUNTRY)) return;
    for (const phone of groupOf(target)?.querySelectorAll<HTMLInputElement>('input[type="tel"]') ?? []) {
      const last = typed.get(phone);
      if (!last || phone.value !== last.value) continue;
      const value = formatted(phone, last.raw);
      if (value === last.value) continue;
      typed.set(phone, { raw: last.raw, value });
      write(phone, value);
    }
  }
  const leave = (e: Event) => {
    settle(e.target);
    recode(e.target);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.isComposing) leave(e);
  };
  // On iPhone tapping a button doesn't take the focus out of the field.
  const press = (e: Event) => {
    const active = document.activeElement;
    if (active && active !== e.target) {
      settle(active);
      recode(active);
    }
  };
  const changed = (e: Event) => {
    if (e.target instanceof HTMLSelectElement) recode(e.target);
  };
  const events: [string, (e: never) => void][] = [
    ["focusin", enter],
    ["focusout", leave],
    ["keydown", key],
    ["pointerdown", press],
    ["change", changed],
  ];
  for (const [name, run] of events) document.addEventListener(name, run as EventListener, true);
  return () => {
    for (const [name, run] of events) document.removeEventListener(name, run as EventListener, true);
  };
}
