import { ZodError } from "zod";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
/** The text of a request, which stops being read as soon as it is too long. */
export async function boundedText(request: Request, max: number) {
  const tooLarge = () => new DomainError("BODY_TOO_LARGE", "La solicitud es demasiado grande.", 413);
  if (Number(request.headers.get("content-length") ?? 0) > max) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => null);
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}
export async function body(request: Request) {
  const raw = await boundedText(request, 256000);
  invariant(
    raw.length <= 128000,
    "BODY_TOO_LARGE",
    "La solicitud es demasiado grande.",
    413,
  );
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new DomainError("INVALID_JSON", "Solicitud inválida.");
  }
}
export function failure(error: unknown) {
  const requestId = crypto.randomUUID();
  if (error instanceof DomainError)
    return Response.json(
      { code: error.code, message: error.message, request_id: requestId },
      { status: error.status },
    );
  if (error instanceof ZodError)
    return Response.json(
      {
        code: "VALIDATION",
        message: "Revisa los campos indicados.",
        request_id: requestId,
        field_errors: error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  // The kind of error only: its message could carry someone's data.
  console.error(JSON.stringify({ requestId, code: "INTERNAL_ERROR", kind: error instanceof Error ? error.name : typeof error }));
  return Response.json(
    {
      code: "INTERNAL_ERROR",
      message: "No pudimos completar la operación. Inténtalo de nuevo.",
      request_id: requestId,
    },
    { status: 500 },
  );
}
