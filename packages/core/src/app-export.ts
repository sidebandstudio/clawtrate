import type { AppExport, AppValue } from "./apps.ts";
import type { GatewayStamp } from "./types.ts";

export interface AppExportFile {
  appId: string;
  stamp: GatewayStamp;
  name: string;
  /** One collection as CSV, or the whole app as JSON. */
  collection: string | null;
}

function cell(value: AppValue | undefined): string {
  if (typeof value !== "string") return String(value ?? "");
  // Quoting alone doesn't stop spreadsheets from evaluating text as a formula.
  const guard = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value) ? "'" : "";
  return `"${guard}${value.replaceAll('"', '""')}"`;
}

export async function* appExportParts(
  collection: string | null,
  read: (after?: string) => Promise<AppExport>,
): AsyncGenerator<string> {
  let page = await read();
  const { app, changed } = page;
  if (!app) throw new Error("The app didn’t load.");
  const csv = app.collections.find(({ key }) => key === collection);
  if (collection !== null && !csv) throw new Error("That collection isn’t available.");
  yield csv
    ? "\uFEFF" + ["id", ...csv.fields.map(({ label }) => label)].map(cell).join(",") + "\r\n"
    : `{"app":${JSON.stringify(app)},"records":[`;
  let separator = "";
  for (;;) {
    if (page.changed !== changed) throw new Error("Entries changed during export. Try again.");
    if (csv) {
      yield page.records
        .filter((record) => record.collection === csv.key)
        .map(
          ({ id, values }) =>
            [id, ...csv.fields.map(({ key }) => values[key])].map(cell).join(",") + "\r\n",
        )
        .join("");
    } else if (page.records.length) {
      yield separator + JSON.stringify(page.records).slice(1, -1);
      separator = ",";
    }
    if (page.next === null) break;
    page = await read(page.next);
  }
  if (!csv) yield "]}";
}
