/** Language for account e-mails: the CALA interface cookie. */
export function requestLocale(request: Request): "es" | "en" {
  return /(?:^|;\s*)cala-locale=en(?:;|$)/.test(request.headers.get("cookie") ?? "") ? "en" : "es";
}
