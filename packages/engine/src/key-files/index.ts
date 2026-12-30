// Which files look like a key or a store of sign-ins, by their name (names.ts) or by what is in
// them. One rule for every place that asks. It is given a file's name and its bytes, opens nothing
// itself, and says only what kind of file it is: none of the contents go into its answer, a log or
// an error. It looks for what keys usually look like, and doesn't find every one.
//
// A file can hold anything, so the check gives way to the engine's other work as it goes, and ends
// on a file it can't finish. That needs each step to be short: text is read a stretch at a time, and
// no pattern here may try the same letters in more than one way.
import { roomToUnpack, unpack, type Room, type Steps } from "./archives.ts";
import {
  endOf,
  nameSays,
  namesKey,
  namesSecret,
  ownName,
  type KeyKind,
  type NameSays,
} from "./names.ts";

export { folderNameSays, type KeyKind } from "./names.ts";

/** A file larger than this is not parsed: its text is searched, and any sign of a key counts. */
const MAX_PARSED_BYTES = 2 * 1024 * 1024;
/** Archives in archives deeper than this aren't opened. */
const MAX_DEPTH = 3;
/** How long the check works before it gives way, on one file in all, and on files kept together. */
const WORK_MS = 10;
const MAX_WORK_MS = 10_000;
const MAX_WORK_TOGETHER_MS = 60_000;
const MAX_WORK_NOW_MS = 1000;

/** The work left for files kept together, such as a skill's: each file takes from it. */
export interface WorkLeft {
  ms: number;
}
export const workTogether = (): WorkLeft => ({ ms: MAX_WORK_TOGETHER_MS });

type Found = KeyKind | undefined;

/** The kind of key file the names on the way to a file make it, `parts` ending with its own. */
export function keyKindByName(parts: readonly string[]): Found {
  const says = nameSays(parts);
  return says === "hint" || says === "plain" ? undefined : says;
}

/**
 * The kind of key file the file at `parts`, with these bytes, is; undefined for any other file, and
 * "unreadable" for one that can't be judged, or not within `MAX_WORK_MS` of work and what is `left`
 * for the files it is kept with. `isStopped` is asked each time the check gives way: once it says so,
 * the check ends there with "stopped", and nothing is known of the file.
 */
export async function keyKindOf(
  parts: readonly string[],
  bytes: Uint8Array,
  left: WorkLeft = workTogether(),
  isStopped: () => boolean = () => false,
): Promise<Found | "stopped"> {
  const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const work = kindOf(parts, whole, 0, roomToUnpack());
  const end = left.ms - MAX_WORK_MS;
  while (left.ms > Math.max(end, 0)) {
    const from = performance.now();
    try {
      do {
        const step = work.next();
        if (step.done) return step.value;
      } while (performance.now() - from < WORK_MS);
    } catch {
      return "unreadable";
    } finally {
      left.ms -= performance.now() - from;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (isStopped()) return "stopped";
  }
  return "unreadable";
}

/** As `keyKindOf`, for a caller that can't wait: at once, and "unreadable" past a second of work. */
export function keyKindNow(parts: readonly string[], bytes: Uint8Array): Found {
  const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const work = kindOf(parts, whole, 0, roomToUnpack());
  const end = performance.now() + MAX_WORK_NOW_MS;
  try {
    while (performance.now() < end) {
      const step = work.next();
      if (step.done) return step.value;
    }
  } catch {
    // Damaged in a way no step tells: not judged.
  }
  return "unreadable";
}

function* kindOf(parts: readonly string[], bytes: Buffer, depth: number, room: Room): Steps<Found> {
  yield;
  const says = nameSays(parts);
  if (says !== "hint" && says !== "plain") return says;
  if (bytes.length === 0) return undefined;
  const name = parts.at(-1) ?? "";
  const packed = yield* unpack(name, bytes, room);
  if (packed === "unreadable" || (packed !== undefined && depth === MAX_DEPTH)) return "unreadable";
  if (packed !== undefined) {
    for (const file of packed) {
      const inside = file.name.split(/[/\\]/).filter((part) => part !== "" && part !== ".");
      const kind = yield* kindOf(inside, file.bytes, depth + 1, room);
      if (kind !== undefined) return kind;
    }
    return undefined;
  }
  const format = formatOf(bytes);
  if (format !== undefined) return format;
  const text = textOf(bytes);
  if (text !== undefined) return yield* kindOfText(name, text, says, isTest(parts));
  // Not text: what can be read in it, its letters two bytes wide or one.
  let seen = "";
  for (let at = 0; at < bytes.length; at += PIECE_CHARS) {
    yield;
    // Put together here: `replaceAll` leaves that for later, and then does it all at once.
    seen += bytes
      .toString("latin1", at, at + PIECE_CHARS)
      .split("\0")
      .join("");
  }
  if (seen.startsWith("SQLite format 3") && (yield* keepsSignIns(seen))) return "sign-ins";
  const key = yield* kindOfKeyText(seen);
  if (key !== undefined) return key;
  for (const piece of piecesOf(seen)) {
    yield;
    if (SIGN_IN_BINARY.test(piece)) return "secret";
  }
  return says !== "plain" && !isMedia(bytes) ? "secret" : undefined;
}

/** Text a stretch at a time, cut at a line's end where there is one, each running on into the next. */
const PIECE_CHARS = 128 * 1024;
const PIECE_OVERLAP = 16 * 1024;
function* piecesOf(text: string): Generator<string> {
  for (let at = 0; at < text.length;) {
    if (text.length - at <= PIECE_CHARS) return yield text.slice(at);
    const line = text.slice(at, at + PIECE_CHARS).lastIndexOf("\n") + 1;
    const next = at + (line > 0 ? line : PIECE_CHARS);
    yield text.slice(at, next + PIECE_OVERLAP);
    at = next;
  }
}

function* linesOf(text: string): Generator<string> {
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at);
    const next = end < 0 ? text.length : end;
    yield text.slice(at, text[next - 1] === "\r" && next > at ? next - 1 : next);
    at = next + 1;
  }
}

/** The lines of a text, one that is longer than a stretch in stretches of its own. */
function* stretchesOf(text: string): Generator<string> {
  for (const line of linesOf(text)) yield* piecesOf(line);
}

/** A test or its data, where made-up secrets are usual: only a long run of a real key counts there. */
const isTest = (parts: readonly string[]) =>
  /(?:^test_|[._-](?:test|spec)\.)/i.test(parts.at(-1) ?? "") ||
  parts
    .slice(0, -1)
    .some((part) => /^(?:tests?|__tests__|specs?|e2e|fixtures?|testdata|mocks?)$/i.test(part));

/** A name of a sign-in's value with a long value close behind it, in a file that isn't text. */
const SIGN_IN_BINARY =
  /(?:refresh_token|client_secret|private_key|access_token)[^A-Za-z0-9]{1,12}(?:\w{1,3}[^\w]{1,4}){0,3}(?=[A-Za-z0-9_/+.-]{0,60}\d)[A-Za-z0-9_/+.-]{24,}/;

/** Pictures, sound, films, fonts and documents, by how they begin. */
const isMedia = (bytes: Buffer) =>
  /^(?:\x89PNG|\xff\xd8\xff|GIF8|RIFF|%PDF|ID3|OggS|wOF[F2]|true|OTTO|.{4}ftyp|BM)/s.test(
    bytes.toString("latin1", 0, 16),
  ) ||
  // A font, an icon, a film and sound with no other mark.
  /^(?:0001000000|00000100|1a45dfa3|ffe3|fff[23ab])/.test(bytes.toString("hex", 0, 5));

/** Keystores and keys that are not text, by how they begin, and a live database's own log. */
function formatOf(bytes: Buffer): Found {
  const head = bytes.toString("hex", 0, 16);
  if (/^(?:377f068[23]|d9d505f920a163d7)/.test(head)) return "sign-ins";
  if (/^(?:feedfeed|cececece|03d9a29a|6b796368|05020000)/.test(head)) return "private-key";
  // DER: a private key (its version, then an algorithm or a number), or a PKCS#12 store.
  if (/^30(?:82....|81..|[0-7].)0201(?:0030|0002|0104|0330)/.test(head)) return "private-key";
  // OpenPGP: a secret key packet, old or new, with its version.
  return /^(?:94..0[345]|95....0[345]|c5..0[345]|c5[cd]...0[345])[0-9a-f]{8}/.test(head)
    ? "private-key"
    : undefined;
}

/** The file as text, or undefined when it isn't any. */
function textOf(bytes: Buffer): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return bigEndian(bytes.subarray(2));
  if (!bytes.includes(0)) return bytes.toString("utf8").replace(/^\uFEFF/, "");
  // Two bytes a letter with no mark in front: every other byte is empty, the others are not.
  const start = bytes.subarray(0, Math.min(bytes.length, 4096) & ~1);
  const empty = [0, 0];
  for (const [at, byte] of start.entries()) if (byte === 0) empty[at % 2]! += 1;
  const [first = 0, second = 0] = empty;
  if (first === 0 && second >= start.length * 0.45) return bytes.toString("utf16le");
  return second === 0 && first >= start.length * 0.45 ? bigEndian(bytes) : undefined;
}

const bigEndian = (bytes: Buffer): string =>
  Buffer.from(bytes.subarray(0, bytes.length & ~1))
    .swap16()
    .toString("utf16le");

const SIGN_IN_TABLE = /^(?:auth_|oauth|logins?$|moz_logins|nssprivate|metadata$)/i;

/** Whether a database has a table or a column for sign-ins, by every statement that made one. */
function* keepsSignIns(seen: string): Steps<boolean> {
  // What stands behind `CREATE`, up to the next one: a table has its name and its columns there.
  for (const made of seen.split(
    /CREATE (?=(?:VIRTUAL )?TABLE |(?:UNIQUE )?INDEX |TRIGGER |VIEW )/i,
  )) {
    yield;
    const table =
      /^(?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?(?:["'`[]([^"'`\]]{1,200})["'`\]]|(\w{1,200}))\s{0,8}\(/i.exec(
        made.slice(0, 500),
      );
    if (table === null) continue;
    const name = table[1] ?? table[2] ?? "";
    if (namesSecret(name) || SIGN_IN_TABLE.test(name)) return true;
    const columns = made.slice(table[0].length - 1, 16_000);
    for (const [, column = ""] of columns.matchAll(/[,(]\s{0,40}["'`[]?(\w{1,80})/g))
      if (namesSecret(column)) return true;
  }
  return false;
}

/** Keys that show themselves in any text by their own form. */
const PEM_START =
  /-----BEGIN (?:[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?|OpenVPN Static key V1)-----/gi;
const MAX_PEM_CHARS = 8000;
const WRAPPED_PEM = /LS0tLS1CRUdJTi[A-Za-z0-9+/=]{60,}/g;
const OTHER_KEYS = /^---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----|AGE-SECRET-KEY-1[0-9A-Z]{50}/m;
const TOKENS =
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|glpat-[\w-]{18,}|xox[abeoprs]-[\w-]{20,}|xapp-[\w-]{20,}|sk-(?:ant-|proj-|or-|svcacct-)[\w-]{20,}|sk-[A-Za-z0-9]{32,}|[rs]k_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{20,}|AIza[\w-]{35}|ya29\.[\w-]{20,}|GOCSPX-[\w-]{20,}|npm_[A-Za-z0-9]{36}|pypi-[\w-]{40,}|hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|do[opr]_v1_[a-f0-9]{60,}|ntn_[A-Za-z0-9]{40,}|lin_api_[A-Za-z0-9]{40,}|(?:bot)?\d{8,10}:AA[\w-]{33})(?![\w-])/g;
/** Discord's for a bot: the bot's own number in base64, then two more parts. */
const BOT_TOKENS = /\b([MNO][\w-]{22,27})\.[\w-]{6}\.[\w-]{27,40}(?![\w-])/g;
const WEBHOOKS =
  /\bhooks\.slack\.com\/services\/T\w+\/B\w+\/(\w{20,})|\bdiscord(?:app)?\.com\/api\/webhooks\/\d+\/([\w-]{50,})/g;

const distinct = (text: string) => new Set(text).size;

function* kindOfKeyText(text: string): Steps<Found> {
  for (const piece of piecesOf(text)) {
    yield;
    const kind = kindOfPiece(piece);
    if (kind !== undefined) return kind;
  }
  return undefined;
}

function kindOfPiece(text: string): Found {
  if (OTHER_KEYS.test(text)) return "private-key";
  if (/^PuTTY-User-Key-File-\d/m.test(text) && /^Private-Lines:/m.test(text)) return "private-key";
  for (const { 0: start, index } of text.matchAll(PEM_START)) {
    const from = index + start.length;
    const body = text.slice(from, from + MAX_PEM_CHARS);
    if (isKeyBody(body.split("-----", 1)[0] ?? "")) return "private-key";
  }
  for (const [wrapped] of text.matchAll(WRAPPED_PEM))
    if (/BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/.test(Buffer.from(wrapped, "base64").toString("latin1")))
      return "private-key";
  for (const [token] of text.matchAll(TOKENS))
    if (distinct(token.replace(/^[a-z]+[-_]/, "")) >= 10 && !isPlaceholder(token)) return "secret";
  for (const [token, id = ""] of text.matchAll(BOT_TOKENS))
    if (/^\d{17,20}$/.test(Buffer.from(id, "base64").toString("latin1")) && distinct(token) >= 10)
      return "secret";
  for (const [, slack, discord] of text.matchAll(WEBHOOKS))
    if (distinct(slack ?? discord ?? "") >= 10) return "secret";
  return undefined;
}

/** The body of a real key block, however its lines are joined; not one that shows how it looks. */
function isKeyBody(body: string): boolean {
  const key = body
    .replace(/\\{1,8}[nr]/g, "\n")
    .split(/[\s"'`,;\\]+/)
    .filter((line) => /^[A-Za-z0-9+/=]{16,}$/.test(line))
    .join("");
  if (/\.{3}|\u2026|[<>]|example/i.test(body) && key.length < 200) return false;
  return key.length >= 48 && /\d/.test(key) && distinct(key) >= 12;
}

/** Stands where a real value would go. */
const PLACEHOLDER =
  /example|placeholder|change[-_ ]?me|redacted|replace[-_ ]|xxx|\*{3}|\.{3}|\u2026|[<>]|\$\{|\{\{|\$\(|%\w+%|(?:^|[-_ ])(?:your|insert|paste|todo|goes|here)(?:$|[-_ ])/i;
/** Says where the value is kept, not what it is. */
const REFERENCE =
  /^(?:\$\w+$|process\.env|import\.meta|os\.|getenv|(?:env|file|op|vault|arn|secretref|keychain|ref|var|exec|keyring):)/i;
/** The signature of the token that jwt.io and many guides show. */
const SHOWN_JWT = "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

const isPlaceholder = (value: string) =>
  PLACEHOLDER.test(value) || REFERENCE.test(value) || value.includes(SHOWN_JWT);

/** Letters that read as words, `ArrayBuffer` and `Passwort` among them. */
const isWord = (piece: string) =>
  /^(?:\p{Lu}?[^\P{L}\p{Lu}]{2,15}|\p{L}?)$/u.test(piece) ||
  /^(?:[^\P{L}\p{Lu}]{2,15})?(?:\p{Lu}+[^\P{L}\p{Lu}]{1,14})*\p{Lu}*$/u.test(piece);

/** A longer value is judged by its start. */
const MAX_VALUE_CHARS = 16 * 1024;

/** `text` without the letters of `ends` at its end. */
function withoutEnd(text: string, ends: string): string {
  let to = text.length;
  while (to > 0 && ends.includes(text[to - 1] as string)) to -= 1;
  return text.slice(0, to);
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A value with the look of a real secret, in a file that keeps values: not a word, a size or a link. */
function isReal(given: string): boolean {
  const value = given.slice(0, MAX_VALUE_CHARS);
  if (value.length < 6 || distinct(value) < 4 || isPlaceholder(value)) return false;
  // A version or a range of them, a time, a score, a colour or a size.
  if (/^[~^=v<>]*\d+\.\d[\w.-]*$/.test(value) || /^[\d\s.*x~^=<>|/:%-]+$/.test(value)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(value)) return false;
  if (/^-?[\d.,]+\s?[a-z%]{0,4}$/i.test(value)) return false;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || value.split(/\s+/).length > 3) return false;
  if (/^(?:\.{0,2}|~)[/\\]/.test(value) && !value.split(/[/\\]/).some(isRandom)) return false;
  // A sentence in a language that writes without spaces.
  if (/\p{Lo}{3}/u.test(value)) return false;
  // An environment's variable: its name, not its value.
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]{1,12})+$/.test(value)) return false;
  const bare = withoutEnd(value, "*.!?:)\u2026");
  return !bare.split(/[-_. /:,|('*]+/).every(isWord);
}

/** A value that reads as a real key wherever it stands: long, and no words. */
function isRandom(given: string): boolean {
  const value = given.slice(0, MAX_VALUE_CHARS);
  if (value.length < 20 || !/^[\w+/=.~:-]+$/.test(value) || isPlaceholder(value)) return false;
  if (!/\d/.test(value) || distinct(value) < 10) return false;
  if (/^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-][\d:]+)?$/.test(value)) return false;
  // An address counts by what stands behind its host, and a program's `asn1.result.key` not at all.
  const address = /^[a-z][a-z\d+.-]*:\/\/[^/]*(.*)$/i.exec(value);
  if (address) return (address[1] as string).split(/[/=]+/).some(isRandom);
  const steps = withoutEnd(value, ".").split(".");
  if (steps.length > 1 && steps.every((each) => /^[a-z_]{1,19}\d{0,3}[a-z_]{0,19}$/i.test(each)))
    return false;
  if (value.split(/[-_./:]+/).every(isWordy)) return false;
  let bits = 0;
  for (const alike of Map.groupBy(value, (each) => each).values()) {
    const share = alike.length / value.length;
    bits -= share * Math.log2(share);
  }
  return bits >= 3.2;
}

const isWordy = (piece: string) => piece.length < 4 || isWord(piece) || /^\d{1,8}$/.test(piece);

/** A long password with signs in it, as a program makes one: letters of both cases and digits too. */
function isStrong(value: string): boolean {
  if (value.length < 16 || value.length > 200 || isPlaceholder(value)) return false;
  // Letters that a pattern, a path, an address or a piece of a program has, and a password seldom.
  if (/[\s(){}[\]\\<>]|:\/\/|^[./]|\*\*|&&/.test(value) || distinct(value) < 12) return false;
  if (![/[a-z]/, /[A-Z]/, /\d/].every((letters) => letters.test(value))) return false;
  const signs = new Set(value.replace(/[\w./:-]/g, ""));
  return signs.size >= 2 && !value.split(/[^\p{L}\p{N}]+/u).every(isWordy);
}

/** What counts as a secret in a program or in plain text, where a value may be anything. */
const isKeyInText = (value: string) => isRandom(value) || isStrong(value);

/** As `isRandom`, with a run of a key's length in it. */
const hasLongRun = (value: string) => value.split(/[-_./:]+/).some(isRandom);

/** A sum or a commit: long, and no secret. */
const isSum = (value: string) =>
  /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i.test(value) ||
  /^(?:sha\d+|md5)[-:]/i.test(value);

type Bar = {
  /** How a value under a secret's name must look to count. */
  counts: (value: string) => boolean;
  hint: boolean;
};

/** Whether a name and its value are a secret. */
function isSecretPair(name: string, value: string, { counts, hint }: Bar): boolean {
  if (namesSecret(name)) return counts(value);
  const key = namesKey(name);
  if (key === "bare")
    return (
      isRandom(value) && !value.includes(":") && !UUID.test(value) && !value.split("/").some(isSum)
    );
  // `ELEVENLABS_KEY`: a sum's form is a key's here, also behind an id, as `<id>:<key>`.
  if (key === "whose" && !UUID.test(value) && !/^(?:sha\d+|md5)[-:]|:\/\//i.test(value))
    return value.split(":", 3).some(isRandom);
  const password = /^[a-z][a-z\d+.-]*:\/\/[^\s/:@]*:([^\s/@]+)@/i.exec(value)?.[1];
  if (password !== undefined && counts(password)) return true;
  return hint && isRandom(value) && !isSum(value);
}

/** Endings of files that keep settings, each a name and its value. */
const KEEPS_VALUES = new Set(
  "json jsonc json5 jsonl yaml yml toml ini cfg conf config env properties tfvars tfstate".split(
    " ",
  ),
);

function* kindOfText(name: string, text: string, says: NameSays, test: boolean): Steps<Found> {
  const key = yield* kindOfKeyText(text);
  if (key !== undefined) return key;
  for (const piece of piecesOf(text)) {
    yield;
    if (isKnownStore(piece)) return "sign-ins";
  }
  const end = endOf(ownName(name.replace(/\.(?:example|sample|template|dist)$/i, "")));
  return (yield* holdsSecret(end, text, says, test)) ? "secret" : undefined;
}

function* holdsSecret(end: string, text: string, says: NameSays, test: boolean): Steps<boolean> {
  const hint = says !== "plain";
  const bar = { counts: test ? hasLongRun : isReal, hint };
  const inText = { counts: test ? hasLongRun : isKeyInText, hint: false };
  const large = text.length > MAX_PARSED_BYTES;
  const braced = /^\s*[{[]/.test(text);
  if (braced && !large) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      // Read line by line instead.
    }
    if (data !== undefined) return yield* dataHoldsSecret(data, bar, inText);
  }
  if (/^\s*<[?!a-z]/i.test(text) && /^(?:xml|plist|config|props|targets|)$/.test(end)) {
    for (const piece of piecesOf(text)) {
      yield;
      if (xmlHoldsSecret(piece, bar)) return true;
    }
    return false;
  }
  if (end === "csv" || end === "tsv") return yield* tableHoldsSecret(text, bar);
  if (/^ya?ml$/.test(end) && (yield* nestedHoldSecret(text, bar))) return true;
  if (hint && end === "") {
    // A file named for a key with nothing but one value in it, whatever its form.
    const only = text.slice(0, MAX_VALUE_CHARS).trim();
    if (!/\s/.test(only) && isRandom(only)) return true;
    for (const line of stretchesOf(text)) {
      yield;
      if (line.split(/\s+/).some((each) => isRandom(each) && !isSum(each))) return true;
    }
  }
  const keeps = KEEPS_VALUES.has(end) || large || braced || (yield* isList(text));
  for (const piece of piecesOf(text)) {
    yield;
    if (pairsHoldSecret(piece, keeps ? bar : inText, !KEEPS_VALUES.has(end))) return true;
    if (textHoldsSecret(piece, inText)) return true;
    // `curl -u sam:password`, which a guide shows with a password that is none.
    const signsIn = /^(?:md|mdx|markdown|rst)$/.test(end) ? inText.counts : bar.counts;
    for (const [, password = ""] of piece.matchAll(USER_AND_PASSWORD))
      if (signsIn(password)) return true;
  }
  return false;
}

/** Sign-in stores that are lines of text with a form of their own. */
function isKnownStore(text: string): boolean {
  // Cookies as curl and browsers' exports write them.
  const cookie =
    /^(?:#HttpOnly_)?[\w.-]+\t(?:TRUE|FALSE)\t\/[^\t\n]*\t(?:TRUE|FALSE)\t\d+\t[^\t\n]+\t[^\t\n]{6,}$/m;
  const hashed = /^[\w.@-]+:(?:\$apr1\$|\$2[aby]\$|\{SHA\}|\$[56]\$)[\w./$+=]{16,}/m;
  if (cookie.test(text) || hashed.test(text)) return true;
  const machines = text.matchAll(/^[ \t]*machine\s+\S+\s+login\s+\S+\s+password\s+(\S+)/gm);
  return [...machines].some(([, password = ""]) => isReal(password));
}

/** Where a schema or a guide says how a value looks. */
const TELLS = new Set(
  "type description title format pattern example examples default $ref".split(" "),
);

/**
 * Whether parsed settings hold a secret, looked at one by one, however deep they go; a text among
 * them, such as a command or a notebook's lines, by `inText`.
 */
function* dataHoldsSecret(data: unknown, bar: Bar, inText: Bar): Steps<boolean> {
  const waiting = [{ name: "", value: data, under: false }];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    yield;
    const { name, value, under } = next;
    if (typeof value === "string") {
      if (isSecretPair(name, value, bar)) return true;
      if (under && isRandom(value) && !isSum(value)) return true;
      if (value.length < 20 || !/[\s:=]/.test(value)) continue;
      for (const piece of piecesOf(value)) {
        yield;
        if (pairsHoldSecret(piece, inText) || textHoldsSecret(piece, inText)) return true;
      }
    } else if (typeof value === "number") {
      if (/pass(?:word|code)|pwd/i.test(name) && namesSecret(name) && value >= 100_000) return true;
    } else if (Array.isArray(value)) {
      if (yield* optionsHoldSecret(value, bar)) return true;
      for (const each of value) waiting.push({ name, value: each, under });
    } else if (value !== null && typeof value === "object") {
      const fields = value as Record<string, unknown>;
      if (isSignIn(fields, name, bar)) return true;
      const inside = under || namesSecret(name);
      for (const [key, each] of Object.entries(fields))
        waiting.push({ name: key, value: each, under: inside && !TELLS.has(key) });
    }
  }
  return false;
}

/** A program's options, one after another: `"--api-key", "..."` and `"--api-key=..."`. */
function* optionsHoldSecret(list: unknown[], bar: Bar): Steps<boolean> {
  for (const [at, each] of list.entries()) {
    if (at % 100 === 99) yield;
    const [, name = "", joined] =
      (typeof each === "string" && /^--?([A-Za-z][\w-]{0,60})(?:=(.{1,8000}))?$/s.exec(each)) || [];
    const value = joined ?? list[at + 1];
    if (name !== "" && typeof value === "string" && isSecretPair(name, value, bar)) return true;
  }
  return false;
}

/** One record that is a sign-in as a whole: a cookie, a kept profile, a named value, a raw key. */
function isSignIn(fields: Record<string, unknown>, name: string, bar: Bar): boolean {
  const text = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");
  const cookie = ["domain", "expires", "expirationDate", "httpOnly", "sameSite"];
  if (text("name") !== "" && text("value").length >= 8)
    if (cookie.filter((key) => key in fields).length >= 2) return true;
  if (/^(?:api_?key|oauth2?|token|authorized_user|service_account)$/i.test(text("type")))
    if (["key", "access", "refresh", "token"].some((key) => bar.counts(text(key)))) return true;
  const named = text("name") || text("key") || text("Name") || text("Key");
  if (named !== "" && isSecretPair(named, text("value") || text("Value"), bar)) return true;
  return fields.type === "Buffer" && Boolean(fields.data) && /private|secret|key/i.test(name);
}

const PAIR =
  /^[ \t]*(?:[#;]+[ \t]*|\/\/[ \t]+)?(?:-[ \t]+)?(?:export[ \t]+|setx?[ \t]+|\$env:|const[ \t]+|let[ \t]+|var[ \t]+)?["']?([\w.$@:/-]{1,120}?)["']?[ \t]*(?::=|=>|[:=])[ \t]*(\S.{0,8000})/gm;
const QUOTED =
  /(?<![\w.$-])([\w.$-]{2,80}(?: [\w-]{1,20})?)["'\])]*\s{0,4}(?::=|=>|[:=])\s{0,4}[bfru]?["'`]([^"'`\n]{6,8000})["'`]/g;

/** A name and its value anywhere in a line: in a command, a header, an address, a list or a table. */
const LABELLED =
  /(?<![\w.$-])([\w.$-]{2,80}(?: [\w-]{1,20})?)["'\])*_`]{0,6} {0,4}(?::=|=>|[:=|])[*_`"'| ]{0,10}([\w+/=.~:-]{20,8000})/g;
/** An option of a command and its value, also as a list has them: `"--api-key", "..."`. */
const OPTION =
  /(?<![\w-])--?([A-Za-z][\w-]{1,60})(?:["'],?\s{0,20}["']|=["']?|\s{1,4}["']?)([^\s"'`,]{8,8000})/g;
const BEARER = /(?:\bbearer|[:=]["' ]{0,3}(?:basic|token))\s{1,4}([\w+/=.~:-]{20,8000})/gi;
/** Docker's `ENV NAME value`, with no sign between the two. */
const ENV_LINE = /^[ \t]*ENV[ \t]+(\w{2,80})[ \t]+(\S{6,8000})/gm;
const USER_AND_PASSWORD = /(?<!\S)(?:-u|--user)[ =]["']?[^\s:"'/%+]{1,80}:([^\s"']{6,200})/g;

/**
 * A value's name out of the one or two words before it. The last says what it is, an `API key` and
 * not a `Token check`, and the first may say that it only finds something: a `File key`.
 */
function nameIn(label: string): string {
  const last = label.slice(label.lastIndexOf(" ") + 1);
  if (last === label || namesSecret(last) || namesKey(last) === undefined) return last;
  return namesSecret(label) || namesKey(label) === undefined ? label : last;
}

/** Whether a text says a secret in the middle of a line. */
function textHoldsSecret(text: string, bar: Bar): boolean {
  for (const { 0: whole, 1: label = "", 2: value = "", index } of text.matchAll(LABELLED)) {
    // One that goes on in letters no key has is no key, and an id beside a name is as often its own.
    if (/[^\s"'`,;|&)\]}<>\\]/.test(text[index + whole.length] ?? "") || UUID.test(value)) continue;
    if (isSecretPair(nameIn(label), value, bar)) return true;
  }
  for (const pattern of [OPTION, ENV_LINE])
    for (const [, name = "", value = ""] of text.matchAll(pattern))
      if (isSecretPair(name, value, bar)) return true;
  return [...text.matchAll(BEARER)].some(([, value = ""]) => bar.counts(value));
}

/** A value as it is written: out of its quotes, without a comment or a comma behind it. */
const written = (text: string) => {
  const value = text.trim();
  const quoted = /^[bfru]?(["'`])(.*?)\1/.exec(value);
  if (quoted) return quoted[2] as string;
  const comment = value.search(/\s[#;]/);
  return withoutEnd(comment < 0 ? value : value.slice(0, comment).trimEnd(), ",;");
};

/** Whether a value, not in quotes, is what a program asks for: `env("API_KEY")`, with no key in it. */
function isCall(text: string, { counts }: Bar): boolean {
  const [, name = "", given = ""] =
    /^(?:await |new )?([A-Za-z_$][\w$.]{0,200})\((.*)$/.exec(text.trim()) ?? [];
  if (name === "" || !name.split(/[._$]/).every(isWord)) return false;
  // A password may have brackets: a call has a quote or nothing in them, and nothing stuck to them.
  if (!/^(?:$|\)|[bfru]?["'`])/.test(given) || /\)[^\s.,:;)\]}[]/.test(given)) return false;
  return !given.split(/["'`,()\s]+/).some(counts);
}

/** Whether a text has a secret behind its name; with `calls`, a call for one is none. */
function pairsHoldSecret(text: string, bar: Bar, calls = true): boolean {
  for (const [, name = "", rest = ""] of text.matchAll(PAIR)) {
    if (calls && isCall(rest, bar)) continue;
    const value = written(rest);
    if (isSecretPair(name, value, bar)) return true;
    // `//registry.example/:_authToken=...`: the name goes on behind the first sign.
    const more = /^([\w.-]{1,80})=(.+)$/.exec(value);
    if (more && isSecretPair(more[1] as string, written(more[2] as string), bar)) return true;
  }
  for (const [, name = "", value = ""] of text.matchAll(QUOTED))
    if (isSecretPair(nameIn(name), value, bar)) return true;
  return false;
}

/** Whether YAML's nested lines hold a secret: a value, a list or a block under a secret's name. */
function* nestedHoldSecret(text: string, bar: Bar): Steps<boolean> {
  const above: { indent: number; name: string; secret: boolean }[] = [];
  let label: { indent: number; value: string } | undefined;
  for (const line of linesOf(text)) {
    yield;
    if (/^\s*(?:#|$)/.test(line)) continue;
    const [start = ""] = /^\s*(?:- +)*/.exec(line) ?? [];
    const rest = line.slice(start.length);
    const indent = start.length;
    while ((above.at(-1)?.indent ?? -1) >= indent) above.pop();
    const pair = /^["']?([\w.$@/-]{1,120})["']?\s*:(?=\s|$)/.exec(rest);
    const value = written(pair ? rest.slice(pair[0].length) : rest);
    const parent = above.at(-1)?.name ?? "";
    const under = above.at(-1)?.secret ?? false;
    if (pair) {
      const name = pair[1] as string;
      if (/^(?:name|key)$/i.test(name)) label = { indent, value };
      else if (
        name === "value" &&
        label?.indent === indent &&
        isSecretPair(label.value, value, bar)
      )
        return true;
      if (value === "" || /^[|>][-+\d]*$/.test(value))
        above.push({ indent, name, secret: under || namesSecret(name) });
      if (TELLS.has(name)) continue;
    } else if (namesSecret(parent) && bar.counts(value)) return true;
    if (under && isRandom(value) && !isSum(value)) return true;
    for (const piece of piecesOf(rest)) {
      yield;
      for (const [, name = "", each = ""] of piece.matchAll(
        /[{,]\s*["']?([\w.-]{1,80})["']?\s*:\s*["']?([^,"'{}\]]{6,400})/g,
      ))
        if (isSecretPair(name, each.trim(), bar)) return true;
    }
  }
  return false;
}

/** Whether nearly every line is a name and its value: a plain list of them, whatever its ending. */
function* isList(text: string): Steps<boolean> {
  let lines = 0;
  let pairs = 0;
  for (const line of linesOf(text)) {
    yield;
    if (!/^\s*[^\s#;]/.test(line)) continue;
    lines += 1;
    if (
      /^\s*(?:export\s+|setx?\s+|\$env:)?["']?[\w./@-]{1,80}["']?\s*[:=]\s*[^\s=]\S*(?:\s+\S+)?\s*$/.test(
        line,
      )
    )
      pairs += 1;
  }
  return lines > 0 && pairs >= lines * 0.8;
}

function xmlHoldsSecret(text: string, bar: Bar): boolean {
  const pairs = [
    /<([\w.:-]{1,80})(?:\s[^<>]{0,400})?>([^<>]{6,8000})<\//g,
    /<key>([^<>]{1,120})<\/key>\s*<(?:string|data)>([^<>]{6,8000})</g,
    /\b(?:key|name)="([^"<>]{1,120})"\s+value="([^"<>]{6,8000})"/g,
    /\b([\w.:-]{1,80})="([^"<>]{6,8000})"/g,
  ];
  return pairs.some((pair) =>
    [...text.matchAll(pair)].some(([, name = "", value = ""]) =>
      isSecretPair(name, value.trim(), bar),
    ),
  );
}

/** What ends a table's cell, or its row. */
const CELL_END = /[,;\t\n]/g;

/**
 * A table with a column of secrets, such as a password program's export. It is read cell by cell,
 * as all of it may be one row.
 */
function* tableHoldsSecret(text: string, bar: Bar): Steps<boolean> {
  const secret = new Set<number>();
  let header = true;
  let column = 0;
  let at = 0;
  for (let read = 1; at < text.length; read += 1) {
    if (read % 100 === 0) yield;
    CELL_END.lastIndex = at;
    const end = CELL_END.exec(text);
    const to = end?.index ?? text.length;
    if (header || secret.has(column)) {
      const cell = text.slice(at, to).replaceAll('"', "").trim();
      if (header && namesSecret(cell)) secret.add(column);
      if (!header && bar.counts(cell)) return true;
    }
    column += 1;
    if (end?.[0] === "\n") {
      if (secret.size === 0) return false;
      header = false;
      column = 0;
    }
    at = to + 1;
  }
  return false;
}
