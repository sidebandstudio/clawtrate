// A recording of one agent's traffic, as JSON lines: a header, then one entry a line.

export type RecordingEntry =
  /** The adapter must send exactly this frame next. */
  | { readonly type: "expect_outbound"; readonly label?: string; readonly frame: unknown }
  /** The player delivers this frame to the adapter. */
  | {
      readonly type: "emit_inbound";
      readonly label?: string;
      readonly frame: unknown;
      readonly afterMs?: number;
    }
  /** The agent's program ends. */
  | {
      readonly type: "runtime_exit";
      readonly status: "success" | "error" | "cancelled";
      readonly error?: unknown;
    };

export interface Recording {
  readonly provider: string;
  readonly protocol: string;
  readonly version: string;
  readonly scenario: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly entries: readonly RecordingEntry[];
}

export class RecordingError extends Error {
  readonly line: number;
  constructor(line: number, problem: string) {
    super(`recording line ${line}: ${problem}`);
    this.name = "RecordingError";
    this.line = line;
  }
}

const HEADER_KEYS = ["type", "provider", "protocol", "version", "scenario", "metadata"];
const ENTRY_KEYS: Record<RecordingEntry["type"], readonly string[]> = {
  expect_outbound: ["type", "label", "frame"],
  emit_inbound: ["type", "label", "frame", "afterMs"],
  runtime_exit: ["type", "status", "error"],
};

/** Parses a recording strictly: any line that is not exactly the format fails with its number. */
export function parseRecording(text: string): Recording {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) throw new RecordingError(1, "empty; the first line must be a header");
  const header = parseHeader(readObject(lines[0] ?? "", 1));
  const entries = lines
    .slice(1)
    .map((line, index) => parseEntry(readObject(line, index + 2), index + 2));
  return { ...header, entries };
}

function readObject(line: string, number: number): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    throw new RecordingError(number, `not JSON (${(error as Error).message})`);
  }
  if (!isRecord(value)) throw new RecordingError(number, "not a JSON object");
  return value;
}

function parseHeader(record: Record<string, unknown>): Omit<Recording, "entries"> {
  if (record.type !== "transcript_start") {
    throw new RecordingError(1, 'the first line must have "type":"transcript_start"');
  }
  onlyKeys(record, HEADER_KEYS, 1);
  const field = (name: string) => {
    const value = record[name];
    if (typeof value !== "string" || value.trim() === "") {
      throw new RecordingError(1, `"${name}" must be a non-empty string`);
    }
    return value;
  };
  const header = {
    provider: field("provider"),
    protocol: field("protocol"),
    version: field("version"),
    scenario: field("scenario"),
  };
  if (record.metadata === undefined) return header;
  if (!isRecord(record.metadata)) throw new RecordingError(1, '"metadata" must be an object');
  return { ...header, metadata: record.metadata };
}

function parseEntry(record: Record<string, unknown>, number: number): RecordingEntry {
  const type = record.type;
  if (type !== "expect_outbound" && type !== "emit_inbound" && type !== "runtime_exit") {
    throw new RecordingError(number, `unknown type ${JSON.stringify(type)}`);
  }
  onlyKeys(record, ENTRY_KEYS[type], number);
  if (type === "runtime_exit") {
    const status = record.status;
    if (status !== "success" && status !== "error" && status !== "cancelled") {
      throw new RecordingError(number, '"status" must be "success", "error" or "cancelled"');
    }
    return "error" in record ? { type, status, error: record.error } : { type, status };
  }
  if (!("frame" in record)) throw new RecordingError(number, `${type} needs a "frame"`);
  const label = record.label;
  if (label !== undefined && (typeof label !== "string" || label.trim() === "")) {
    throw new RecordingError(number, '"label" must be a non-empty string');
  }
  const labelled = label === undefined ? {} : { label };
  if (type === "expect_outbound") return { type, ...labelled, frame: record.frame };
  const afterMs = record.afterMs;
  if (afterMs === undefined) return { type, ...labelled, frame: record.frame };
  if (typeof afterMs !== "number" || !Number.isInteger(afterMs) || afterMs < 0) {
    throw new RecordingError(number, '"afterMs" must be a whole number of milliseconds, 0 or more');
  }
  return { type, ...labelled, frame: record.frame, afterMs };
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], number: number) {
  const extra = Object.keys(record).find((key) => !allowed.includes(key));
  if (extra !== undefined) throw new RecordingError(number, `unexpected field "${extra}"`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
