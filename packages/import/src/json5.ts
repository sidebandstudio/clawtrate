// The part of JSON5 a hand-edited `openclaw.json` uses, which OpenClaw reads: comments, a comma
// after the last item, strings in single quotes and keys without quotes. The text is turned into
// JSON and given to `JSON.parse`, which refuses anything else JSON5 allows (hexadecimal numbers,
// `Infinity`, a leading `+` or `.`, a line continued inside a string).

const SPACE = /\s/;
const NAME_START = /[A-Za-z_$]/;
const NAME_PART = /[A-Za-z0-9_$]/;
const NUMBER_START = /[-0-9]/;
/** The characters a number is read across; `JSON.parse` then takes or refuses the whole. */
const NUMBER_PART = /[A-Za-z0-9.+-]/;
/** Bare words JSON has; any other is a key. */
const WORDS = new Set(["true", "false", "null"]);

/** Parses `text` as JSON with those additions; throws a `SyntaxError` as `JSON.parse` does. */
export function parseJson5(text: string): unknown {
  return JSON.parse(toJson(text.replace(/^\uFEFF/, "")));
}

function toJson(text: string): string {
  let out = "";
  // A comma is held until what follows it is known: before `}` or `]` it is dropped.
  let comma = false;
  const put = (token: string) => {
    if (comma) out += ",";
    comma = false;
    out += token;
  };
  for (let at = 0; at < text.length;) {
    const char = text[at] as string;
    const next = text[at + 1];
    if (char === "/" && next === "/") {
      const end = text.slice(at).search(/[\n\r\u2028\u2029]/);
      at = end < 0 ? text.length : at + end;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) throw new SyntaxError("A comment is not closed.");
      at = end + 2;
      if (!comma) out += " ";
    } else if (SPACE.test(char)) {
      at += 1;
      if (!comma) out += " ";
    } else if (char === ",") {
      if (comma) throw new SyntaxError("Two commas in a row.");
      comma = true;
      at += 1;
    } else if (char === "}" || char === "]") {
      comma = false;
      out += char;
      at += 1;
    } else if (char === '"' || char === "'") {
      const [json, end] = readString(text, at);
      put(json);
      at = end;
    } else if (NUMBER_START.test(char)) {
      let end = at + 1;
      while (end < text.length && NUMBER_PART.test(text[end] as string)) end += 1;
      put(text.slice(at, end));
      at = end;
    } else if (NAME_START.test(char)) {
      let end = at + 1;
      while (end < text.length && NAME_PART.test(text[end] as string)) end += 1;
      const word = text.slice(at, end);
      put(WORDS.has(word) ? word : JSON.stringify(word));
      at = end;
    } else {
      put(char);
      at += 1;
    }
  }
  if (comma) out += ",";
  return out;
}

/** The string starting at `start`, in either quote, as a JSON string, and where it ends. */
function readString(text: string, start: number): [string, number] {
  const quote = text[start];
  let body = "";
  for (let at = start + 1; at < text.length; at += 1) {
    const char = text[at] as string;
    if (char === quote) return [`"${body}"`, at + 1];
    if (char === "\\") {
      const escaped = text[at + 1];
      if (escaped === undefined) break;
      // `\'` is JSON5's own; every other escape is left for `JSON.parse` to read or refuse.
      body += escaped === "'" ? "'" : `\\${escaped}`;
      at += 1;
    } else body += char === '"' ? '\\"' : char;
  }
  throw new SyntaxError("A string is not closed.");
}
