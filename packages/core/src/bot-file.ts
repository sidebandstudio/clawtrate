// A Clawtrate file (docs/parity.md F-049, F-265; docs/design/bots.md section 26): a bot moved
// between gateways as Clawtrate's own JSON, read and written by this module alone. It carries
// the bot's name, label and picture, its model by name and its effort, and AGENTS.md and SOUL.md
// when the person chose them, and the files the owner gave it that they chose (#3870); never an
// account, a sign-in, tool settings or anything that grants access. A file is untrusted: it is
// read in one order (its size, then the JSON, then the format and its version, then every field's
// name at every level, each there once, then each field's type and limit, then the picture), and
// the first check it fails refuses all of it, with only that reason.
// Export checks its own file the same way before it is written.

// The two bounds below are the desktop host's save limit (`MAX_SAVE_BYTES`, files.ts) and what
// Clawtrate keeps of a picture (`MAX_PICTURE_CHARS`, avatar.ts), held here as numbers so this
// module loads before those (a test holds them equal).
import { fromBase64, utf8Bytes } from "./bytes.ts";
import { utf8Length } from "./encoding.ts";
import { GIVEN_FILE_REFUSED, NEEDS_NEWER } from "./given-file-words.ts";
import { withoutProfile } from "./model-allow.ts";

export const BOT_FILE_FORMAT = "clawtrate.bot";
export const BOT_FILE_VERSION = 1;
/**
 * The version of a file that holds files the owner gave the bot, and only of one: a file without
 * any keeps version 1, which every Clawtrate opens.
 */
export const BOT_FILE_GIVEN_VERSION = 2;
/** The version of one that holds such a file under a name that isn't plain, and only of one. */
export const BOT_FILE_NAMES_VERSION = 3;
/** The whole file: what the desktop host saves at most. */
export const MAX_BOT_FILE_BYTES = 5_242_880;
/** `writtenBy`, `name`, `label`, `effort` and `model`: the engine's cap on a name. */
export const MAX_BOT_FILE_TEXT_CHARS = 256;
/** An instruction file, in UTF-8 bytes: the gateway's bound on a bootstrap file. */
export const MAX_BOT_FILE_INSTRUCTION_BYTES = 2_097_152;
/** A file's picture, as its `data:` URL: what Clawtrate keeps of a picture. */
export const MAX_BOT_FILE_PICTURE_CHARS = 32_768;
/** What the bot is for, in characters (code points): a bot's job (`MAX_BOT_JOB_CHARS`). */
export const MAX_BOT_FILE_JOB_CHARS = 400;
/** Files the owner gave the bot, at most (the engine's `REFERENCE_FILES_MAX`). */
export const MAX_BOT_FILE_GIVEN = 50;
/** One such file, in UTF-8 bytes (the engine's `BOT_FILE_MAX_BYTES`). */
export const MAX_BOT_FILE_GIVEN_BYTES = 1_048_576;
/** The longest name of one in UTF-8 bytes (the engine's `PLAIN_NAME_MAX_BYTES`). */
export const MAX_BOT_FILE_GIVEN_NAME = 200;
/** The file's name ending, offered by the save dialog and named in the import's drop area. */
export const BOT_FILE_SUFFIX = ".clawtrate-bot.json";

export type BotFileInstructions = { "AGENTS.md"?: string; "SOUL.md"?: string };

/** A file the owner gave the bot: its name in its `references/`, and its text. */
export type BotFileGiven = { name: string; text: string };

/** What a Clawtrate file holds, once read. */
export type BotFile = {
  writtenBy: string | null;
  name: string;
  label: string | null;
  /** A `data:` URL of a PNG, JPEG, WebP or GIF picture; its raster was checked against its type. */
  picture: string | null;
  /** `<provider>/<model>`, never with an account. */
  model: string | null;
  effort: string | null;
  /** What the bot is for, as the person said it; null in a file without one (an older file). */
  job: string | null;
  instructions: BotFileInstructions;
  /** The files the owner gave it; absent when it holds none. */
  references?: BotFileGiven[];
};

/** Why a bot's picture isn't in its file, or isn't taken from one. */
export type PictureLost = "unread" | "too-large";

/** `without`: only its picture can't be used, and this is the rest of it. */
export type BotFileRead =
  | { ok: true; file: BotFile }
  | { ok: false; reason: string; without?: { file: BotFile; lost: PictureLost } };

// The characters a job never holds (`cleanJob`): control characters, and those that change a
// line's direction or hide in it.
const JOB_UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
const TOP_FIELDS = ["format", "formatVersion", "writtenBy", "bot"];
const BOT_FIELDS = ["name", "label", "picture", "model", "effort", "job", "instructions"];
const FILE_FIELDS = ["AGENTS.md", "SOUL.md"];
const GIVEN_FIELDS = ["name", "text"];

/** How the person reads a field's name. */
const FIELD_WORDS: Record<string, string> = {
  format: "format",
  formatVersion: "format version",
  writtenBy: "author",
  bot: "bot",
  name: "name",
  label: "label",
  picture: "picture",
  model: "model",
  effort: "effort",
  job: "job",
  instructions: "instructions",
  "AGENTS.md": "AGENTS.md",
  "SOUL.md": "SOUL.md",
};

/** "6.2 MB": a size as the refusal says it, in millions of bytes, one decimal. */
export function megabytes(bytes: number): string {
  const value = bytes / 1_000_000;
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} MB`;
}

const kind = (value: unknown): string =>
  value === null
    ? "empty"
    : Array.isArray(value)
      ? "a list"
      : typeof value === "number"
        ? "a number"
        : typeof value === "boolean"
          ? "true or false"
          : typeof value === "object"
            ? "a set of fields"
            : "text";

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const quoted = (text: string) => `“${text.length > 64 ? `${text.slice(0, 63)}…` : text}”`;

/**
 * A given file's name as a refusal shows it: short, with no control or direction character and no
 * quotation mark, so that a name written as a sentence can't pass for one of Clawtrate's own.
 */
const shownName = (name: string) => {
  const plain = name
    .replace(new RegExp(JOB_UNSAFE, "g"), " ")
    .replace(
      /["'`\p{Pi}\p{Pf}\u201a\u201e\u2032-\u2037\u275b-\u2760\u301d-\u301f\uff02\uff07]/gu,
      "",
    );
  return `“${plain.length > 40 ? `${plain.slice(0, 39)}…` : plain}”`;
};

// Before `BOT_FILE_NAMES_VERSION`, only a plain name.
export const PLAIN_GIVEN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REFUSED_IN_NAME =
  /^[.\s]|[.\s]$|~\d|\s\s|[^\S ]|[<>:"|?*/\\\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cs}\p{Zl}\p{Zp}\u2800\uFFFD]/u;
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\..*)?$/i;
// A sharp s folds to ss, but an i without its dot stays apart from i.
export const foldFileCase = (name: string): string =>
  name
    .split("\u0131")
    .map((part) => part.toLowerCase().toUpperCase())
    .join("\u0131");

export const foldedGivenName = (name: string): string =>
  foldFileCase(name.normalize("NFKC")).normalize("NFKC");

// Leave room for the engine’s temporary file and refuse names Windows treats as aliases or devices.
export const isGivenName = (name: string): boolean =>
  name !== "" &&
  utf8Length(name) <= MAX_BOT_FILE_GIVEN_NAME &&
  !REFUSED_IN_NAME.test(name) &&
  name.normalize("NFC") === name &&
  !DEVICE_NAME.test(name) &&
  !name.endsWith(".tmp");
// eslint-disable-next-line no-control-regex
const NOT_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** A file's `references`, each held to the rules above; the reason of the first that isn't. */
function givenFiles(value: unknown, plain: boolean): BotFileGiven[] | string {
  if (!Array.isArray(value)) return GIVEN_FILE_REFUSED.list(kind(value));
  if (value.length > MAX_BOT_FILE_GIVEN)
    return GIVEN_FILE_REFUSED.tooMany(value.length, MAX_BOT_FILE_GIVEN);
  const files: BotFileGiven[] = [];
  const named = new Map<string, string>();
  for (const each of value as unknown[]) {
    const entry = record(each);
    if (!entry) return GIVEN_FILE_REFUSED.entry(kind(each));
    const { name, text } = entry;
    if (typeof name !== "string" || name === "") return GIVEN_FILE_REFUSED.noName;
    const shown = shownName(name);
    if (!isGivenName(name) || (plain && !PLAIN_GIVEN_NAME.test(name)))
      return GIVEN_FILE_REFUSED.name(shown);
    // A folder may take two names that differ only in capitals as one.
    const folded = foldedGivenName(name);
    const other = named.get(folded);
    if (other !== undefined)
      return other === name
        ? GIVEN_FILE_REFUSED.twice(shown)
        : GIVEN_FILE_REFUSED.capitals(shownName(other), shown);
    named.set(folded, name);
    if (text === undefined || text === null) return GIVEN_FILE_REFUSED.noText(shown);
    if (typeof text !== "string") return GIVEN_FILE_REFUSED.text(shown, kind(text));
    // Half of a pair is text JSON can carry and no file can hold.
    if (NOT_IN_TEXT.test(text) || !text.isWellFormed()) return GIVEN_FILE_REFUSED.character(shown);
    if (utf8Bytes(text).length > MAX_BOT_FILE_GIVEN_BYTES)
      return GIVEN_FILE_REFUSED.tooLarge(shown, megabytes(MAX_BOT_FILE_GIVEN_BYTES));
    files.push({ name, text });
  }
  return files;
}

/**
 * UTF-8 text, or null for bytes that aren't: an overlong form, a surrogate, a code point past
 * U+10FFFF or a sequence cut short. A byte-order mark at the start is dropped, as JSON allows.
 */
export function utf8Strict(bytes: Uint8Array): string | null {
  const points: number[] = [];
  let out = "";
  let n = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (n < bytes.length) {
    const first = bytes[n]!;
    const size =
      first < 0x80
        ? 1
        : first >= 0xc2 && first < 0xe0
          ? 2
          : first >= 0xe0 && first < 0xf0
            ? 3
            : first >= 0xf0 && first < 0xf5
              ? 4
              : 0;
    if (size === 0 || n + size > bytes.length) return null;
    let point = size === 1 ? first : first & (0xff >> (size + 1));
    for (let k = 1; k < size; k += 1) {
      const next = bytes[n + k]!;
      if ((next & 0xc0) !== 0x80) return null;
      point = (point << 6) | (next & 0x3f);
    }
    if (
      (size === 3 && (point < 0x800 || (point >= 0xd800 && point <= 0xdfff))) ||
      (size === 4 && (point < 0x10000 || point > 0x10ffff))
    )
      return null;
    points.push(point);
    if (points.length >= 4096) {
      out += String.fromCodePoint(...points);
      points.length = 0;
    }
    n += size;
  }
  return out + String.fromCodePoint(...points);
}

/** The raster format a picture's first bytes name, or null for none of the four. */
export function rasterType(bytes: Uint8Array): (typeof PICTURE_TYPES)[number] | null {
  const starts = (...sig: number[]) => sig.every((byte, n) => bytes[n] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (
    starts(0x47, 0x49, 0x46, 0x38) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  )
    return "image/gif";
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    [0x57, 0x45, 0x42, 0x50].every((b, n) => bytes[8 + n] === b)
  )
    return "image/webp";
  return null;
}

/** A picture in the file itself, not at an address. */
const INLINE = /^data:/i;

/**
 * A picture's own check, before it is shown: an inline `data:` URL of one of the four types,
 * within its bound, whose base64 decodes and whose first bytes are of the type it names. An outside
 * address is refused unopened. The page draws it again small afterwards.
 */
export function pictureProblem(value: string): string | null {
  if (!INLINE.test(value))
    return "This file's picture is at an outside address. A Clawtrate file requires an inline raster picture.";
  if (value.length > MAX_BOT_FILE_PICTURE_CHARS)
    return `Its picture is longer than ${MAX_BOT_FILE_PICTURE_CHARS.toLocaleString("en-US")} characters.`;
  const match = /^data:([a-z/]+);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(value);
  const type = match?.[1]?.toLowerCase();
  const bytes = match ? fromBase64(match[2]!) : null;
  if (
    !type ||
    !bytes ||
    !(PICTURE_TYPES as readonly string[]).includes(type) ||
    rasterType(bytes) !== type
  )
    return "Its picture isn't a PNG, JPEG, WebP or GIF image that decodes.";
  return null;
}

/**
 * The first field that a set of fields in `text`, which is JSON, has twice, or null. `JSON.parse`
 * keeps only the last of two, so what the first one held would never be checked.
 */
function fieldTwice(text: string): string | null {
  // The names so far in each set of fields that is open; a list has none.
  const open: Set<string>[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === "{" || char === "[") open.push(new Set());
    else if (char === "}" || char === "]") open.pop();
    if (char !== '"') continue;
    const from = at;
    for (at += 1; text[at] !== '"'; at += 1) if (text[at] === "\\") at += 1;
    let after = at + 1;
    while (/\s/.test(text[after] ?? "")) after += 1;
    // Only a field's name has a colon after it.
    if (text[after] !== ":") continue;
    const name = JSON.parse(text.slice(from, at + 1)) as string;
    const names = open.at(-1)!;
    if (names.has(name)) return name;
    names.add(name);
  }
  return null;
}

/**
 * Read a Clawtrate file, in order. The first check that fails refuses the file with its reason,
 * and nothing in it is used. One refused only for its picture says what the rest of it is, for an
 * import that leaves the picture out.
 */
export function readBotFile(bytes: Uint8Array): BotFileRead {
  const refuse = (reason: string): BotFileRead => ({ ok: false, reason });
  // 1. The size.
  if (bytes.length > MAX_BOT_FILE_BYTES)
    return refuse(`It is ${megabytes(bytes.length)}, and a Clawtrate bot file holds at most 5 MB.`);
  // 2. The JSON, in UTF-8.
  let root: unknown;
  let twice: string | null;
  try {
    const text = utf8Strict(bytes);
    if (text === null) throw new Error("not UTF-8");
    root = JSON.parse(text);
    twice = fieldTwice(text);
  } catch {
    return refuse("It isn't JSON text.");
  }
  // 3. The format and its version.
  const top = record(root);
  if (!top || top.format !== BOT_FILE_FORMAT) return refuse("It isn't a Clawtrate bot file.");
  const plain = top.formatVersion !== BOT_FILE_NAMES_VERSION;
  const withGiven = top.formatVersion === BOT_FILE_GIVEN_VERSION || !plain;
  if (typeof top.formatVersion === "number" && top.formatVersion > BOT_FILE_NAMES_VERSION)
    return refuse(NEEDS_NEWER);
  if (top.formatVersion !== BOT_FILE_VERSION && !withGiven) {
    const read = `version of Clawtrate reads versions ${BOT_FILE_VERSION}, ${BOT_FILE_GIVEN_VERSION} and ${BOT_FILE_NAMES_VERSION}.`;
    return refuse(
      typeof top.formatVersion === "number" && Number.isFinite(top.formatVersion)
        ? `Its format version is ${top.formatVersion}, and this ${read}`
        : `Its format version isn't one Clawtrate reads. This ${read}`,
    );
  }
  // 4. Every field's name, at every level, each there once.
  const unknown = (fields: Record<string, unknown>, known: string[]) =>
    Object.keys(fields).find((key) => !known.includes(key));
  const bot = record(top.bot);
  const instructions = bot ? record(bot.instructions) : null;
  const extra =
    unknown(top, TOP_FIELDS) ??
    (bot ? unknown(bot, withGiven ? [...BOT_FIELDS, "references"] : BOT_FIELDS) : undefined) ??
    (instructions ? unknown(instructions, FILE_FIELDS) : undefined) ??
    (Array.isArray(bot?.references) ? bot.references : [])
      .map((each) => unknown(record(each) ?? {}, GIVEN_FIELDS))
      .find((field) => field !== undefined);
  if (extra !== undefined)
    return refuse(`It has a field Clawtrate doesn't read: ${quoted(extra)}.`);
  if (twice !== null) return refuse(`It has the field ${quoted(twice)} more than once.`);
  // 5. Each field's type and limit.
  if (!bot)
    return refuse(
      top.bot === undefined
        ? "It has no bot."
        : `Its bot is ${kind(top.bot)}, not a set of fields.`,
    );
  const text = (
    value: unknown,
    field: string,
    required: boolean,
  ): { ok: true; value: string | null } | { ok: false; reason: string } => {
    const words = FIELD_WORDS[field] ?? field;
    if (value === undefined || value === null) {
      if (required) return { ok: false, reason: `It has no ${words}.` };
      return { ok: true, value: null };
    }
    if (typeof value !== "string")
      return { ok: false, reason: `Its ${words} is ${kind(value)}, not text.` };
    if (value.length > MAX_BOT_FILE_TEXT_CHARS)
      return {
        ok: false,
        reason: `Its ${words} is longer than ${MAX_BOT_FILE_TEXT_CHARS} characters.`,
      };
    if (required && value.trim() === "") return { ok: false, reason: `It has no ${words}.` };
    return { ok: true, value };
  };
  const fields: Record<string, string | null> = {};
  for (const [field, value, required] of [
    ["writtenBy", top.writtenBy, false],
    ["name", bot.name, true],
    ["label", bot.label, false],
    ["model", bot.model, false],
    ["effort", bot.effort, false],
  ] as const) {
    const read = text(value, field, required);
    if (!read.ok) return refuse(read.reason);
    fields[field] = read.value;
  }
  // Both are one line, as the review's field shows them and the engine keeps them.
  const oneLine = (value: string) => value.replace(/\s*[\n\r\u2028\u2029]\s*/g, " ").trim();
  const name = oneLine(fields.name!);
  const label = oneLine(fields.label ?? "") || null;
  const model = fields.model ?? null;
  if (model !== null) {
    // Google Vertex ends its model ids in `@` and a date, which `withoutProfile` passes over, or in
    // `@default`, which it takes for an account. What names a provider (`@openai:home`) is always one.
    const own = model.replace(/@default$/, "");
    if (/@[^@/]+:/.test(own) || withoutProfile(own) !== own)
      return refuse(
        `Its model names an account, ${quoted(model)}. A Clawtrate file names models without accounts.`,
      );
    if (!/^[^/\s]+\/\S+$/.test(model)) return refuse("Its model isn't written as provider/model.");
  }
  // The job, by a job's own rules (`bot-job.ts`): text, bounded, with no control or direction
  // character; empty is none. An older file leaves it out; Export never writes it as null, so a
  // null is refused like any other job that isn't text.
  let job: string | null = null;
  if (bot.job !== undefined) {
    if (typeof bot.job !== "string") return refuse(`Its job is ${kind(bot.job)}, not text.`);
    if (Array.from(bot.job).length > MAX_BOT_FILE_JOB_CHARS)
      return refuse(`Its job is longer than ${MAX_BOT_FILE_JOB_CHARS} characters.`);
    if (JOB_UNSAFE.test(bot.job)) return refuse("Its job has a control or direction character.");
    job = bot.job.trim() === "" ? null : bot.job;
  }
  if (bot.instructions !== undefined && !instructions)
    return refuse(`Its instructions are ${kind(bot.instructions)}, not a set of fields.`);
  const files: BotFileInstructions = {};
  for (const name of FILE_FIELDS as Array<keyof BotFileInstructions>) {
    const value = instructions?.[name];
    if (value === undefined) continue;
    if (typeof value !== "string") return refuse(`Its ${name} is ${kind(value)}, not text.`);
    if (utf8Bytes(value).length > MAX_BOT_FILE_INSTRUCTION_BYTES)
      return refuse(`Its ${name} is larger than ${megabytes(MAX_BOT_FILE_INSTRUCTION_BYTES)}.`);
    files[name] = value;
  }
  const references = bot.references === undefined ? [] : givenFiles(bot.references, plain);
  if (typeof references === "string") return refuse(references);
  if (bot.picture !== undefined && bot.picture !== null && typeof bot.picture !== "string")
    return refuse(`Its picture is ${kind(bot.picture)}, not text.`);
  // 6. The picture.
  const picture = typeof bot.picture === "string" ? bot.picture : null;
  const file: BotFile = {
    writtenBy: fields.writtenBy ?? null,
    name,
    label,
    picture,
    model,
    effort: fields.effort ?? null,
    job,
    instructions: files,
    ...(references.length > 0 ? { references } : {}),
  };
  const problem = picture === null ? null : pictureProblem(picture);
  if (picture === null || problem === null) return { ok: true, file };
  if (!INLINE.test(picture)) return refuse(problem);
  const lost = picture.length > MAX_BOT_FILE_PICTURE_CHARS ? "too-large" : "unread";
  return { ok: false, reason: problem, without: { file: { ...file, picture: null }, lost } };
}

/**
 * The bytes of a file read before, with `picture` in place of its own, or with none. The rest is
 * as it was, written without spaces: with no picture it is never larger than the file read.
 */
export function withPicture(bytes: Uint8Array, picture: string | null): Uint8Array {
  const root = JSON.parse(utf8Strict(bytes)!) as { bot: { picture?: string } };
  if (picture === null) delete root.bot.picture;
  else root.bot.picture = picture;
  return utf8Bytes(JSON.stringify(root));
}

/** The bytes of a Clawtrate file for these values, unchecked: their count is the file's size. */
export function botFileBytes(file: BotFile): Uint8Array {
  const given = file.references !== undefined && file.references.length > 0;
  const plain = file.references?.every(({ name }) => PLAIN_GIVEN_NAME.test(name));
  const body = {
    format: BOT_FILE_FORMAT,
    formatVersion: !given
      ? BOT_FILE_VERSION
      : plain
        ? BOT_FILE_GIVEN_VERSION
        : BOT_FILE_NAMES_VERSION,
    writtenBy: file.writtenBy,
    bot: {
      name: file.name,
      label: file.label,
      picture: file.picture,
      model: file.model,
      effort: file.effort,
      // Left out when there is none, so the file still opens where a job isn't read.
      ...(file.job !== null ? { job: file.job } : {}),
      ...(Object.keys(file.instructions).length > 0 ? { instructions: file.instructions } : {}),
      ...(given ? { references: file.references } : {}),
    },
  };
  return utf8Bytes(`${JSON.stringify(body, null, 2)}\n`);
}

/**
 * The bytes of a Clawtrate file for these values, checked as an import would check them; throws
 * the reason when they wouldn't pass. Only the instruction files and the owner's files given are
 * written.
 */
export function writeBotFile(file: BotFile): Uint8Array {
  const bytes = botFileBytes(file);
  const read = readBotFile(bytes);
  if (!read.ok) throw new Error(read.reason);
  return bytes;
}

/** A file's name for a bot: its name, made safe, and the format's ending. */
export function botFileName(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "bot";
  return `${base}${BOT_FILE_SUFFIX}`;
}
