import type { Page } from "@playwright/test";

// On Windows, writeText and the browser's own selection copy can give CRLF back
// where the source and a copy event's text/plain have LF.
export function normalizeClipboardText(text: string): string {
  return process.platform === "win32" ? text.replaceAll("\r\n", "\n") : text;
}

export async function readClipboardText(page: Page): Promise<string> {
  return normalizeClipboardText(await page.evaluate(() => navigator.clipboard.readText()));
}
