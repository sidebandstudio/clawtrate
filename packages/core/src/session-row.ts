import type { RawRecord } from "./mapping.ts";

export function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function sessionRowKey(row: RawRecord): string | null {
  return str(row.key) ?? str(row.sessionKey);
}
