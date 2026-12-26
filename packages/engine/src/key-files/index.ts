// Which files are a key or a store of sign-ins, by their name (names.ts) or by what is in them. One
// rule for every place that asks. It is given a file's name and its bytes, opens nothing itself, and
// says only what kind of file it is: none of the contents go into its answer, a log or an error.
import { unpack } from "./archives.ts";
import { endOf, nameSays, namesSecret, ownName, type KeyKind } from "./names.ts";

export type { KeyKind } from "./names.ts";

/** A file larger than this is not parsed: its text is searched, and any sign of a key counts. */
const MAX_PARSED_BYTES = 2 * 1024 * 1024;
/** Archives in archives deeper than this aren't opened. */
const MAX_DEPTH = 3;

type Found = KeyKind | undefined;

/** The kind of key file the names on the way to a file make it, `parts` ending with its own. */
export function keyKindByName(parts: readonly string[]): Found {
  const says = nameSays(parts);
  return says === "hint" || says === "plain" ? undefined : says;
}

/** The kind of key file the file at `parts`, with these bytes, is; undefined for any other file. */
export function keyKindOf(parts: readonly string[], bytes: Uint8Array): Found {
  return kindOf(parts, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0);
}

function kindOf(parts: readonly string[], bytes: Buffer, depth: number): Found {
  const says = nameSays(parts);
  if (says !== "hint" && says !== "plain") return says;
  if (bytes.length === 0) return undefined;
  const name = parts.at(-1) ?? "";
  const packed = unpack(name, bytes);
  if (packed === "unreadable" || (packed !== undefined && depth === MAX_DEPTH)) return "unreadable";
  if (packed !== undefined) {
    for (const file of packed) {
      const inside = file.name.split(/[/\\]/).filter((part) => part !== "" && part !== ".");
      const kind = kindOf(inside, file.bytes, depth + 1);
      if (kind !== undefined) return kind;
    }
    return undefined;
  }
  const format = formatOf(bytes);
  if (format !== undefined) return format;
  const hint = says === "hint";
  const text = textOf(bytes);
  if (text !== undefined) return kindOfText(name, text, hint, isTest(parts));
  // Not text: what can be read in it, its letters two bytes wide or one.
  const seen = bytes.toString("latin1").replaceAll("\0", "");
  if (seen.startsWith("SQLite format 3")) return kindOfDatabase(seen);
  const key = kindOfKeyText(seen);
  if (key !== undefined) return key;
  return SIGN_IN_BINARY.test(seen) || (hint && !isMedia(seen)) ? "secret" : undefined;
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

const isMedia = (seen: string) =>
  /^(?:\x89PNG|\xff\xd8\xff|GIF8|RIFF|%PDF|ID3|OggS|wOF[F2]|true|OTTO|.{1,4}ftyp|BM)/s.test(seen);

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
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)));
    return swapped.swap16().toString("utf16le");
  }
  if (bytes.includes(0)) return undefined;
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}

/** Whether a database has a table or a column for sign-ins, by the statements that made them. */
function kindOfDatabase(seen: string): Found {
  for (const [, table = "", columns = ""] of seen.matchAll(
    /CREATE TABLE (?:IF NOT EXISTS )?["'`[]?(\w{1,80})["'`\]]?\s*\(([^]{0,4000})/gi,
  )) {
    if (
      namesSecret(table) ||
      /^(?:auth_|oauth|logins?$|moz_logins|nssprivate|metadata$)/i.test(table)
    )
      return "sign-ins";
    const own = columns.split(/CREATE (?:TABLE|INDEX|TRIGGER|VIEW)/i)[0] ?? "";
    for (const [, column = ""] of own.matchAll(/(?:^|[,(])\s*["'`[]?(\w{1,80})/g))
      if (namesSecret(column)) return "sign-ins";
  }
  return kindOfKeyText(seen);
}

/** Keys that show themselves in any text by their own form. */
const PEM =
  /-----BEGIN (?:[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?|OpenVPN Static key V1)-----([^]{0,8000}?)(?:-----END|$)/gi;
const WRAPPED_PEM = /LS0tLS1CRUdJTi[A-Za-z0-9+/=]{60,}/g;
const OTHER_KEYS =
  /^PuTTY-User-Key-File-\d[^]{0,4000}^Private-Lines:|^---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----|AGE-SECRET-KEY-1[0-9A-Z]{50}/m;
const TOKENS =
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|glpat-[\w-]{18,}|xox[abeoprs]-[\w-]{20,}|xapp-[\w-]{20,}|sk-(?:ant-|proj-|or-|svcacct-)[\w-]{20,}|sk-[A-Za-z0-9]{32,}|[rs]k_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{20,}|AIza[\w-]{35}|ya29\.[\w-]{20,}|GOCSPX-[\w-]{20,}|npm_[A-Za-z0-9]{36}|pypi-[\w-]{40,}|hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|do[opr]_v1_[a-f0-9]{60,}|\d{8,10}:AA[\w-]{33})(?![\w-])/g;
const WEBHOOKS =
  /\bhooks\.slack\.com\/services\/T\w+\/B\w+\/(\w{20,})|\bdiscord(?:app)?\.com\/api\/webhooks\/\d+\/([\w-]{50,})/g;

const distinct = (text: string) => new Set(text).size;

function kindOfKeyText(text: string): Found {
  if (OTHER_KEYS.test(text)) return "private-key";
  for (const [, body = ""] of text.matchAll(PEM)) if (isKeyBody(body)) return "private-key";
  for (const [wrapped] of text.matchAll(WRAPPED_PEM))
    if (/BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(Buffer.from(wrapped, "base64").toString("latin1")))
      return "private-key";
  for (const [token] of text.matchAll(TOKENS))
    if (distinct(token.replace(/^[a-z]+[-_]/, "")) >= 10 && !isPlaceholder(token)) return "secret";
  for (const [, slack, discord] of text.matchAll(WEBHOOKS))
    if (distinct(slack ?? discord ?? "") >= 10) return "secret";
  return undefined;
}

/** The body of a real key block, however its lines are joined; not one that shows how it looks. */
function isKeyBody(body: string): boolean {
  const key = body
    .replace(/\\+[nr]/g, "\n")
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
  /^(?:\$\w+$|process\.env|import\.meta|os\.|getenv|(?:env|file|op|vault|secretref|keychain|ref|var|exec|keyring):)/i;
/** The signature of the token that jwt.io and many guides show. */
const SHOWN_JWT = "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

const isPlaceholder = (value: string) =>
  PLACEHOLDER.test(value) || REFERENCE.test(value) || value.includes(SHOWN_JWT);

/** Letters that read as words, `ArrayBuffer` and `Passwort` among them. */
const isWord = (piece: string) =>
  piece.length <= 40 && /^(?:\p{Lu}{1,15}|\p{Lu}?[^\P{L}\p{Lu}]{2,15}|\p{L})?$/u.test(piece)
    ? true
    : /^(?:\p{Lu}[^\P{L}\p{Lu}]{1,14}|\p{Lu}{1,8}(?!\p{Ll}))*$/u.test(
        piece.replace(/^[^\P{L}\p{Lu}]{2,15}/u, ""),
      );

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A value with the look of a real secret, in a file that keeps values: not a word, a size or a link. */
function isReal(value: string): boolean {
  if (value.length < 6 || distinct(value) < 4 || isPlaceholder(value)) return false;
  // A version or a range of them, a colour or a size.
  if (/^[~^=v<>]*\d+\.\d+[\w.-]*$/.test(value) || /^[\d\s.*x~^=<>|-]+$/.test(value)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(value)) return false;
  if (/^-?[\d.,]+\s?[a-z%]{0,4}$/i.test(value)) return false;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value) || value.split(/\s+/).length > 3) return false;
  if (/^(?:\.{0,2}|~)[/\\]/.test(value) && !value.split(/[/\\]/).some(isRandom)) return false;
  // A sentence in a language that writes without spaces.
  if (/\p{Lo}{3}/u.test(value)) return false;
  // An environment's variable: its name, not its value.
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]{1,12})+$/.test(value)) return false;
  const bare = value.replace(/[*.!?:)\u2026]+$/, "");
  return !bare.split(/[-_. /:,|('*]+/).every(isWord);
}

/** A value that reads as a real key wherever it stands: long, and no words. */
function isRandom(value: string): boolean {
  if (value.length < 20 || !/^[\w+/=.~:-]+$/.test(value) || isPlaceholder(value)) return false;
  if (!/\d/.test(value) || distinct(value) < 10) return false;
  // An address counts by what stands behind its host, and a program's `asn1.result.key` not at all.
  const address = /^[a-z][a-z\d+.-]*:\/\/[^/]*(.*)$/i.exec(value);
  if (address) return (address[1] as string).split(/[/=]+/).some(isRandom);
  if (/^(?:[a-z_]+\d{0,3}[a-z_]*(?:\.|$)){2,}$/i.test(value) && !/[^.]{20}/.test(value))
    return false;
  const wordy = (piece: string) => piece.length < 4 || isWord(piece) || /^\d{1,8}$/.test(piece);
  if (value.split(/[-_./:]+/).every(wordy)) return false;
  let bits = 0;
  for (const alike of Map.groupBy(value, (each) => each).values()) {
    const share = alike.length / value.length;
    bits -= share * Math.log2(share);
  }
  return bits >= 3.2;
}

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
  if (/(?:^|[/:_-])(?:key|auth|private)$/i.test(name))
    return isRandom(value) && !value.includes(":") && !UUID.test(value) && !isSum(value);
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

function kindOfText(name: string, text: string, hint: boolean, test: boolean): Found {
  const key = kindOfKeyText(text);
  if (key !== undefined) return key;
  if (isKnownStore(text)) return "sign-ins";
  const end = endOf(ownName(name.replace(/\.(?:example|sample|template|dist)$/i, "")));
  return holdsSecret(end, text, hint, test) ? "secret" : undefined;
}

function holdsSecret(end: string, text: string, hint: boolean, test: boolean): boolean {
  const bar = { counts: test ? hasLongRun : isReal, hint };
  const large = text.length > MAX_PARSED_BYTES;
  const braced = /^\s*[{[]/.test(text);
  if (braced && !large) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      // Read line by line instead.
    }
    if (data !== undefined) return dataHoldsSecret(data, bar);
  }
  if (/^\s*<[?!a-z]/i.test(text) && /^(?:xml|plist|config|props|targets|)$/.test(end))
    return xmlHoldsSecret(text, bar);
  if (end === "csv" || end === "tsv") return tableHoldsSecret(text, bar);
  if (/^ya?ml$/.test(end) && nestedHoldSecret(text, bar)) return true;
  if (hint && end === "" && text.split(/\s+/).some((each) => isRandom(each) && !isSum(each)))
    return true;
  const keeps = KEEPS_VALUES.has(end) || large || braced || isList(text);
  return pairsHoldSecret(text, keeps ? bar : { counts: test ? hasLongRun : isRandom, hint: false });
}

/** Sign-in stores that are lines of text with a form of their own. */
function isKnownStore(text: string): boolean {
  // Cookies as curl and browsers' exports write them.
  const cookie =
    /^(?:#HttpOnly_)?[\w.-]+\t(?:TRUE|FALSE)\t\/[^\t\n]*\t(?:TRUE|FALSE)\t\d+\t[^\t\n]+\t[^\t\n]{6,}$/m;
  const hashed = /^[\w.@-]+:(?:\$apr1\$|\$2[aby]\$|\{SHA\}|\$[56]\$)[\w./$+=]{16,}/m;
  if (cookie.test(text) || hashed.test(text)) return true;
  const machines = text.matchAll(/^\s*machine\s+\S+\s+login\s+\S+\s+password\s+(\S+)/gm);
  return [...machines].some(([, password = ""]) => isReal(password));
}

/** Where a schema or a guide says how a value looks. */
const TELLS = new Set(
  "type description title format pattern example examples default $ref".split(" "),
);

/** Whether parsed settings hold a secret, looked at one by one, however deep they go. */
function dataHoldsSecret(data: unknown, bar: Bar): boolean {
  const waiting = [{ name: "", value: data, under: false }];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { name, value, under } = next;
    if (typeof value === "string") {
      if (isSecretPair(name, value, bar)) return true;
      if (under && isRandom(value) && !isSum(value)) return true;
    } else if (typeof value === "number") {
      if (/pass(?:word|code)|pwd/i.test(name) && namesSecret(name) && value >= 100_000) return true;
    } else if (Array.isArray(value)) {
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
  /^[ \t]*(?:[#;]+[ \t]*|\/\/[ \t]+)?(?:-[ \t]+)?(?:export[ \t]+|setx?[ \t]+|\$env:|const[ \t]+|let[ \t]+|var[ \t]+)?["']?([\w.$@:/-]{1,120}?)["']?[ \t]*(?::=|=>|[:=])[ \t]*(\S.{0,8000})$/gm;
const QUOTED =
  /(?<![\w.$-])([\w.$-]{2,80})["'\])]*\s{0,4}(?::=|=>|[:=])\s{0,4}[bfru]?["'`]([^"'`\n]{6,8000})["'`]/g;

/** A value as it is written: out of its quotes, without a comment or a comma behind it. */
const written = (text: string) => {
  const value = text.trim();
  const quoted = /^[bfru]?(["'`])(.*?)\1/.exec(value);
  return quoted ? (quoted[2] as string) : value.replace(/\s+[#;].*$/, "").replace(/[,;]+$/, "");
};

function pairsHoldSecret(text: string, bar: Bar): boolean {
  for (const [, name = "", rest = ""] of text.matchAll(PAIR)) {
    const value = written(rest);
    if (isSecretPair(name, value, bar)) return true;
    // `//registry.example/:_authToken=...`: the name goes on behind the first sign.
    const more = /^([\w.-]{1,80})=(.+)$/.exec(value);
    if (more && isSecretPair(more[1] as string, written(more[2] as string), bar)) return true;
  }
  for (const [, name = "", value = ""] of text.matchAll(QUOTED))
    if (isSecretPair(name, value, bar)) return true;
  return false;
}

/** Whether YAML's nested lines hold a secret: a value, a list or a block under a secret's name. */
function nestedHoldSecret(text: string, bar: Bar): boolean {
  const above: { indent: number; name: string }[] = [];
  let label: { indent: number; value: string } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const [, space = "", dashes = "", rest = ""] = /^(\s*)((?:- +)*)(.*)$/.exec(line) ?? [];
    const indent = space.length + dashes.length;
    while ((above.at(-1)?.indent ?? -1) >= indent) above.pop();
    const pair = /^["']?([\w.$@/-]{1,120})["']?\s*:(?:\s+(.*))?$/.exec(rest);
    const value = written((pair ? pair[2] : rest) ?? "");
    const parent = above.at(-1)?.name ?? "";
    const under = above.some((each) => namesSecret(each.name));
    if (pair) {
      const name = pair[1] as string;
      if (/^(?:name|key)$/i.test(name)) label = { indent, value };
      else if (
        name === "value" &&
        label?.indent === indent &&
        isSecretPair(label.value, value, bar)
      )
        return true;
      if (value === "" || /^[|>][-+\d]*$/.test(value)) above.push({ indent, name });
      if (TELLS.has(name)) continue;
    } else if (namesSecret(parent) && bar.counts(value)) return true;
    if (under && isRandom(value) && !isSum(value)) return true;
    for (const [, name = "", each = ""] of rest.matchAll(
      /[{,]\s*["']?([\w.-]{1,80})["']?\s*:\s*["']?([^,"'{}\]]{6,400})/g,
    ))
      if (isSecretPair(name, each.trim(), bar)) return true;
  }
  return false;
}

/** Whether nearly every line is a name and its value: a plain list of them, whatever its ending. */
function isList(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => /^\s*[^\s#;]/.test(line));
  const pairs = lines.filter((line) =>
    /^\s*(?:export\s+|setx?\s+|\$env:)?["']?[\w./@-]{1,80}["']?\s*[:=]\s*[^\s=]\S*(?:\s+\S+)?\s*$/.test(
      line,
    ),
  );
  return lines.length > 0 && pairs.length >= lines.length * 0.8;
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

/** A table with a column of secrets, such as a password program's export. */
function tableHoldsSecret(text: string, bar: Bar): boolean {
  const lines = text.split(/\r?\n/);
  const cells = (line: string) =>
    line.split(/[,;\t]/).map((cell) => cell.replaceAll('"', "").trim());
  const secret = cells(lines[0] ?? "").flatMap((name, index) => (namesSecret(name) ? [index] : []));
  if (secret.length === 0) return false;
  return lines.slice(1).some((line) => {
    const row = cells(line);
    return secret.some((index) => bar.counts(row[index] ?? ""));
  });
}
