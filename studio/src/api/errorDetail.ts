/**
 * Turn the `detail` field of an error response into a message for people.
 *
 * The Server and Hub send `detail` as text for most errors, but as an object
 * for unexpected errors and timeouts (`{ error, message, error_id }`) and as a
 * list for request validation failures (FastAPI's `[{ loc, msg }]`). Showing
 * those as-is gave "[object Object]".
 */
export function errorDetailMessage(detail: unknown, fallback: string): string {
  if (typeof detail === "string") return detail.trim() || fallback;

  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (!isRecord(item) || typeof item.msg !== "string") return null;
        const where = Array.isArray(item.loc)
          ? item.loc.filter((part) => part !== "body").join(".")
          : "";
        return where ? `${where}: ${item.msg}` : item.msg;
      })
      .filter((part): part is string => !!part);
    return parts.length > 0 ? parts.join("; ") : fallback;
  }

  if (isRecord(detail)) {
    const heading = typeof detail.error === "string" ? detail.error : "";
    const message = typeof detail.message === "string" ? detail.message : "";
    const text = heading && message ? `${heading}: ${message}` : heading || message;
    if (!text) return fallback;
    return typeof detail.error_id === "string" ? `${text} (error id ${detail.error_id})` : text;
  }

  return fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
