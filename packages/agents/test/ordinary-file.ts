// The text of an ordinary file a bot may write in one command, for the checks of a long command.

/**
 * A script of `chars` characters with little space in it, so most of it is read as words that
 * could be paths: the kind of file that costs a command's check the most look-ups.
 */
export function ordinaryFile(chars: number): string {
  let text = "";
  for (let n = 0; text.length < chars; n += 1)
    text += `function f${n}(a,b){return a+b*${n}+c${n}[a]};var v${n}={k${n}:f${n}(${n},2),z:"q${n}"};\n`;
  return text.slice(0, chars);
}

/** A table of `chars` characters with a number a line: the most words a file of that size has. */
export const numberTable = (chars: number): string =>
  Array.from({ length: chars }, (_, n) => n)
    .join("\n")
    .slice(0, chars);

/** JSON of `chars` characters with no space in it: what costs the most look-ups on Windows. */
export function compactJson(chars: number): string {
  let text = "{";
  for (let n = 0; text.length < chars; n += 1) text += `"k${n + 1}":{"n":${n}},`;
  return text.slice(0, chars);
}

/**
 * A command of nearly the most characters that on Windows takes all the look-ups there are, read
 * from two folders: a name of dots alone can be three folders there, and so is what is below it,
 * and a path that starts with `~` is read as written and from the home. No slower one is known.
 */
export const costlyCommand = (): string =>
  `rm ${Array.from({ length: 32 }, (_, n) => `~/${n}/...${"/a".repeat(240)}/bot.json`).join(" ")}`;

/** The commands that write `text` to `file`: by a here-document, and by PowerShell's here-string. */
export const writing = (file: string, text: string): readonly [string, string][] => [
  ["Bash", `cat > ${file} <<'EOF'\n${text}\nEOF`],
  ["PowerShell", `Set-Content ${file} @'\n${text}\n'@`],
];
