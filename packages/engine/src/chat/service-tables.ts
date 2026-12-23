// Neither Slack nor Discord shows a table in a post, so each row of one in a bot's Markdown becomes
// a line that names its columns (#4187). No word of it is lost, and links and formatting stay.

/** How much longer an answer may get. Past that a table stays as it was written. */
const MORE_MAX = 20_000;

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;

const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) =>
      cell
        .replaceAll("\\|", "|")
        .replace(/<br ?\/?>/gi, " ")
        .trim(),
    );

/** Whether these two lines begin a table: names, and under each of them a line of dashes. */
function begins(names: string, dashes: string | undefined): boolean {
  if (!names.includes("|") || !dashes?.includes("|") || !/^[\s|:-]+$/.test(dashes)) return false;
  const marks = cellsOf(dashes);
  return marks.every((each) => /^:?-+:?$/.test(each)) && marks.length === cellsOf(names).length;
}

/** The rows as lines of a list. */
function linesOf([names, , ...rows]: string[]): string[] {
  const [indent] = /^[ \t]*/.exec(names!)!;
  const columns = cellsOf(names!);
  const lines = rows.map((row) =>
    cellsOf(row)
      .map((cell, at) => {
        const name = columns[at]?.replace(/:$/, "");
        return cell && name ? `${name}: ${cell}` : cell;
      })
      .filter(Boolean)
      .join(" · "),
  );
  const said = rows.length > 0 ? lines : [columns.filter(Boolean).join(" · ")];
  return said.filter(Boolean).map((line) => `${indent}- ${line}`);
}

/** `markdown` with a line for each row of its tables. What stands in a code block stays. */
export function withoutTables(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let room = MORE_MAX;
  let fence: string | undefined;
  for (let at = 0; at < lines.length;) {
    const line = lines[at]!;
    const marks = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (marks?.startsWith(fence) && line.trim() === marks) fence = undefined;
    } else if (marks !== undefined) fence = marks;
    else if (begins(line, lines[at + 1])) {
      let end = at + 2;
      while (lines[end]?.includes("|") && !FENCE.test(lines[end]!)) end += 1;
      const written = lines.slice(at, end);
      const said = linesOf(written);
      const more = said.join("\n").length - written.join("\n").length;
      out.push(...(more <= room ? said : written));
      if (more <= room) room -= Math.max(more, 0);
      at = end;
      continue;
    }
    out.push(line);
    at += 1;
  }
  return out.join("\n");
}
