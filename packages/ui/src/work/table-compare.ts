import type { ArtifactPhase } from "./ArtifactReader.tsx";
import { visibleText } from "./compare.ts";
import type { Table } from "./table.ts";

// Allow a single space between words, but never align on hidden or lookalike spacing.
const invisible = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/gu;
const extraSpaces = /^ | $|  /;
const unreliable = (value: string) =>
  !value || extraSpaces.test(value) || value.search(invisible) !== -1;

export function shownValue(value: string) {
  // Quote first so a literal backslash cannot masquerade as an escape.
  const quoted = JSON.stringify(value).replace(invisible, (char) => {
    const code = char.codePointAt(0)!.toString(16).toUpperCase();
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
  });
  return extraSpaces.test(value) ? quoted.replaceAll(" ", "\\u0020") : quoted;
}

export function comparisonTable(
  name: string,
  { table, preview }: Extract<ArtifactPhase, { status: "content" }>,
): Table | string {
  const file = visibleText(name);
  if (!table?.rows.length || !preview)
    return `${file} has no readable table. Choose a CSV or TSV with headings.`;
  if (preview.cut || table.totalRows !== table.rows.length || table.widest !== table.columns)
    return `Only part of ${file} is shown. Choose a smaller table to compare all rows and columns.`;
  if (table.irregular) return `Check the quotes and number of fields in each row of ${file}.`;
  const headings = table.rows[0]!;
  if (
    headings.some(unreliable) ||
    new Set(headings.map((name) => name.normalize())).size !== headings.length
  )
    return `${file} needs distinct, nonempty column names without extra spaces or invisible characters.`;
  return table;
}

function indexRows(table: Table, column: number, side: string) {
  const index = new Map<string, number>();
  for (let row = 1; row < table.rows.length; row++) {
    const value = table.rows[row]![column]!;
    if (unreliable(value))
      return `Row ${row + 1} in the ${side} file has ${value.trim() ? "extra spaces or invisible characters" : "a blank value"}. Choose another column.`;
    const seen = index.get(value);
    if (seen !== undefined)
      return `Rows ${seen + 1} and ${row + 1} in the ${side} file have the same value. Choose a unique column.`;
    index.set(value, row);
  }
  return index;
}

type Change = {
  key: string;
  before: number | null;
  after: number | null;
  fields: { name: string; before: string | undefined; after: string | undefined }[];
};

export function compareTables(first: Table, second: Table, key: string) {
  const head = first.rows[0]!;
  const other = new Map(second.rows[0]!.map((name, column) => [name, column]));
  if (head.length !== other.size || head.some((name) => !other.has(name)))
    return "The column names differ. Choose two tables with the same columns.";
  if (!key) return null;
  const column = head.indexOf(key);
  if (column === -1) return "Choose a column in both tables.";
  const left = indexRows(first, column, "first");
  if (typeof left === "string") return left;
  const right = indexRows(second, other.get(key)!, "second");
  if (typeof right === "string") return right;

  const changes: Change[] = [];
  let added = 0;
  let removed = 0;
  const columns = head.map((name) => other.get(name)!);
  const keys = [...new Set([...left.keys(), ...right.keys()])];
  if (new Set(keys.map((value) => value.normalize())).size !== keys.length)
    return "Some values look the same but use different characters. Choose another column.";
  for (const value of keys) {
    const a = left.get(value);
    const b = right.get(value);
    const fields: Change["fields"] = [];
    for (const [i, j] of columns.entries()) {
      if (i === column) continue;
      const before = a === undefined ? undefined : first.rows[a]![i]!;
      const after = b === undefined ? undefined : second.rows[b]![j]!;
      if (before !== after) fields.push({ name: head[i]!, before, after });
    }
    if (a === undefined) added++;
    else if (b === undefined) removed++;
    else if (!fields.length) continue;
    changes.push({
      key: value,
      before: a === undefined ? null : a + 1,
      after: b === undefined ? null : b + 1,
      fields,
    });
  }
  // Swap must keep a row on the same page, including distinct keys like "01" and "1".
  const order = new Intl.Collator("en", { numeric: true });
  changes.sort(
    (a, b) => order.compare(a.key, b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  return { changes, added, removed, edited: changes.length - added - removed };
}
