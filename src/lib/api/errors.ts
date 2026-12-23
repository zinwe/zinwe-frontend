/**
 * The API error type and its plain-language copy, apart from `http.ts` so code that `node --test` loads (the member
 * client core, F9) can use them: `http.ts` reads `import.meta.env`, which only exists under Vite. `http.ts` re-exports
 * everything here, so `ApiError` is one class for the whole app (`instanceof` keeps working everywhere).
 */

export type ApiErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation"
  | "rate_limited"
  | "network"
  | "server";

/** Thrown by every authenticated call. `message` is plain language, safe to show. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  /** Flattened DRF messages for a 400, keyed by top-level field (e.g. `usb`). */
  readonly fieldErrors: Record<string, string[]>;
  /** Seconds to wait on a 429, when the server said. */
  readonly retryAfter: number | null;
  /** v1.6: the parsed body of a 409, for answers that carry more than a sentence (undo: `code`, `task`). */
  readonly body: unknown;

  constructor(
    kind: ApiErrorKind,
    status: number,
    message: string,
    fieldErrors: Record<string, string[]> = {},
    retryAfter: number | null = null,
    body: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.fieldErrors = fieldErrors;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

/** The `code` of a refusal body (`{"code", "detail"}`, core §3.13), or "" when there is none. */
export function errorCode(error: unknown): string {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object" || Array.isArray(error.body)) return "";
  const code = (error.body as Record<string, unknown>).code;
  return typeof code === "string" ? code : "";
}

/** The `detail` sentence of a refusal body, or "" (403/503 messages are generic otherwise). */
export function errorDetail(error: unknown): string {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object" || Array.isArray(error.body)) return "";
  const detail = (error.body as Record<string, unknown>).detail;
  return typeof detail === "string" ? detail : "";
}

export const ERROR_COPY: Record<ApiErrorKind, string> = {
  unauthorized: "Your session has ended. Please log in again.",
  forbidden: "Your account isn't allowed to do that.",
  not_found: "We couldn't find that. It may have been removed.",
  conflict: "That's already been done. Refresh the page to see the latest.",
  validation: "Some details weren't accepted. Check them and try again.",
  rate_limited: "Too many attempts. Try again in a few minutes.",
  network: "Couldn't reach Zinwe. Check your internet connection and try again.",
  server: "Something went wrong on our side. Try again in a moment.",
};

export function toMessages(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(toMessages);
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(toMessages);
  return [];
}
