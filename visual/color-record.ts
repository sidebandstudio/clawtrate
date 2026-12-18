import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import type { Page } from "@playwright/test";

/** The table, the record, the resolver and its DOM adapter, as one script for the page. */
const SOURCE = ["paint-tokens.ts", "inspect/record.ts", "inspect/resolve.ts", "inspect/elements.ts"]
  .map((path) =>
    stripTypeScriptTypes(
      readFileSync(new URL(`../packages/ui/src/appearance/${path}`, import.meta.url), "utf8"),
    )
      .replaceAll(/^import\s[^;]*;$/gm, "")
      .replaceAll(/^export /gm, ""),
  )
  .join("\n");

/** What the page holds on `window.colorRecord` (resolve.ts). */
export type ColorRecord = {
  record: unknown;
  elements: unknown;
  resolve: {
    paintOf(
      element: Element,
      property: string,
    ): { kind: "token"; token: string } | { kind: "fixed" | "none" };
  };
  usesOf(record: unknown, elements: unknown, token: string): { element: Element; box: Box }[];
};
type Box = { x: number; y: number; width: number; height: number };

/** Puts the record of the page now on `window.colorRecord`; evaluated, as the page's CSP allows. */
export async function withRecord(page: Page) {
  await page.evaluate(`(() => {
    ${SOURCE}
    const record = readRecord(document);
    const elements = domElements(document);
    window.colorRecord = { record, elements, resolve: resolver(record, elements), usesOf };
  })()`);
}
