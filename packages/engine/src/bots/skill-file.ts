// A skill's `SKILL.md` as the two parts a person edits: the description in its front matter and the
// instructions after it. Saving puts them back and keeps every other line of the front matter as it
// was. No file system here: the engine and its clients, the iPhone's among them, share it.

/** A name that reads the same in YAML without quotes. */
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FRONT = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export type SkillParts = { description: string; body: string };

/** The front matter's lines, null when there is none, and the body after one blank line. */
function cut(text: string): { front: string[] | null; body: string } {
  const found = FRONT.exec(text);
  if (found === null) return { front: null, body: text };
  return {
    front: (found[1] as string).split(/\r?\n/),
    body: text.slice(found[0].length).replace(/^\r?\n/, ""),
  };
}

/**
 * Where the `description:` line is, and how many lines go on with it: the indented ones, and the
 * empty ones between them, as a description of several paragraphs has.
 */
function descriptionAt(front: readonly string[]): [number, number] | undefined {
  const at = front.findIndex((line) => line.startsWith("description:"));
  if (at < 0) return undefined;
  let more = 0;
  for (const [index, line] of front.slice(at + 1).entries()) {
    if (/^[ \t]+\S/.test(line)) more = index + 1;
    else if (line.trim() !== "") break;
  }
  return [at, more];
}

/** Whether `value` alone is a string `joinSkill` wrote. */
function isWritten(value: string): boolean {
  if (!value.startsWith('"')) return false;
  try {
    return typeof JSON.parse(value) === "string";
  } catch {
    return false;
  }
}

function unquote(value: string): string {
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (value.length > 1 && value.startsWith("'") && value.endsWith("'"))
    return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

/** The description, empty when the front matter has none, and the instructions after it. */
export function splitSkill(text: string): SkillParts {
  const { front, body } = cut(text);
  const found = front === null ? undefined : descriptionAt(front);
  if (front === null || found === undefined) return { description: "", body };
  const [at, more] = found;
  const first = (front[at] as string).slice("description:".length).trim();
  const rest = front.slice(at + 1, at + 1 + more).flatMap((line) => line.trim() || []);
  // Before #7433 a save left the later paragraphs behind the first one it wrote: read together again,
  // and whole from the next save.
  if (rest.length > 0 && isWritten(first))
    return { description: [unquote(first), ...rest].join(" "), body };
  // A block (`>` or `|`) is its indented lines; either way it is shown as one line.
  const value = /^[>|][-+]?$/.test(first) ? rest.join(" ") : [first, ...rest].join(" ").trim();
  return { description: unquote(value), body };
}

/** Whether its front matter keeps it from being run by name: the agent alone starts it. */
export const isAgentsAlone = (text: string): boolean =>
  cut(text).front?.some((line) => /^user-invocable:\s*(["']?)false\1\s*(?:#.*)?$/i.test(line)) ===
  true;

/**
 * `text` with its description and instructions replaced: every other front matter line stays as
 * it was. A file with no front matter gets one, with `name`, once it has a description.
 */
export function joinSkill(text: string, name: string, { description, body }: SkillParts): string {
  const { front } = cut(text);
  // A JSON string is a quoted YAML string: a description with a colon or a quote stays one value.
  const line =
    description.trim() === "" ? [] : [`description: ${JSON.stringify(description.trim())}`];
  const end = body.trimEnd() === "" ? "" : `${body.trimEnd()}\n`;
  if (front === null) {
    const named = PLAIN_NAME.test(name) ? name : JSON.stringify(name);
    return line.length === 0 ? end : `---\nname: ${named}\n${line[0]}\n---\n\n${end}`;
  }
  const found = descriptionAt(front);
  const kept =
    found === undefined
      ? [...front, ...line]
      : [...front.slice(0, found[0]), ...line, ...front.slice(found[0] + 1 + found[1])];
  return `---\n${kept.join("\n")}\n---\n\n${end}`;
}
