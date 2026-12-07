/** A copy of `value` with every occurrence of `secret` in its strings replaced. */
export function scrubbed<T>(value: T, secret: string): T {
  if (secret === "") return value;
  if (typeof value === "string") return value.split(secret).join("[hidden]") as T;
  if (Array.isArray(value)) return value.map((item: unknown) => scrubbed(item, secret)) as T;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).map(([key, item]) => [key, scrubbed(item, secret)]);
    return Object.fromEntries(entries) as T;
  }
  return value;
}
