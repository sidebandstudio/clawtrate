// A page in a bot's folder is often only its markup, with its styles and pictures in files beside
// it. The frame that draws it loads nothing (`page.ts`), so those are read here, as the reader reads
// any file of the folder, and put in the page before it is cleaned. A page reaches nothing the
// person couldn't open in Files themselves, and its scripts are still not run.

import {
  MAX_DRAWN_PAGE_BYTES,
  MAX_TRANSFER_BYTES,
  toBase64,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { useEffect, useState } from "react";
import { collect, isShown, type Shown } from "./content.ts";

/** The most files read for one page, `MAX_TRANSFER_BYTES` in all: none is read past that. */
const MAX_PAGE_FILES = 40;

/** How long a page waits for the files beside it before it is drawn without them. */
const SLOW_FILES_MS = 1_000;

/** Where in the bot's folder the file is that the page at `page` names by `address`; null elsewhere. */
export function besidePage(page: string, address: string): string | null {
  try {
    const base = new URL(page.split("/").map(encodeURIComponent).join("/"), "https://page.invalid");
    // A site's own top, "/", is the folder its page is in.
    const at = new URL(address.trim().replace(/^\/(?!\/)/, ""), base);
    return at.origin === base.origin ? decodeURIComponent(at.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

async function withFilesBeside(
  html: string,
  page: string,
  read: (path: string) => ReturnType<typeof collect>,
): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const files = new Map<string, Shown | null>();
  let room = MAX_TRANSFER_BYTES;
  // Within what cleaning the page's styles may take, or the page would not be drawn at all.
  let styles = MAX_DRAWN_PAGE_BYTES;
  const named = 'link[rel~="stylesheet" i]:not([rel~="alternate" i])[href], img[src]';
  for (const element of doc.querySelectorAll(named)) {
    const picture = element.localName === "img";
    const path = besidePage(page, element.getAttribute(picture ? "src" : "href")!);
    if (path === null) continue;
    if (!files.has(path)) {
      if (files.size === MAX_PAGE_FILES || room <= 0) break;
      const got = await read(path).catch(() => null);
      room -= (got && "data" in got && got.data?.length) || 0;
      files.set(path, isShown(got) && room >= 0 ? got : null);
    } else room -= files.get(path)?.data.length ?? 0;
    const file = files.get(path);
    if (!file || room < 0) continue;
    if (picture) {
      const type = /\.svg$/i.test(path) ? "image/svg+xml" : file.mimeType;
      if (!type.startsWith("image/")) continue;
      element.setAttribute("src", `data:${type};base64,${toBase64(file.data)}`);
    } else if (file.text !== null && file.text.length <= styles) {
      styles -= file.text.length;
      const style = doc.createElement("style");
      style.textContent = file.text;
      style.media = element.getAttribute("media") ?? "";
      element.replaceWith(style);
    }
  }
  return doc.documentElement.outerHTML;
}

/**
 * The page `html` at `page` in the bot's folder with the files beside it, read again each time the
 * page is (`readAt`): one of them can change alone. Until they are read, the page before it, or null:
 * drawn first without its styles, it would flash at each change. It is given so only once they are
 * slow (`SLOW_FILES_MS`), as its own words may be new.
 */
export function useFilesBeside(
  bridge: ClawtrateBridge,
  { botId, path, key }: { botId?: string | undefined; path: string; key: string | null },
  html: string | null,
  readAt: number | null,
): string | null {
  const [drawn, setDrawn] = useState<{ path: string; html: string; page: string } | null>(null);
  useEffect(() => {
    if (html === null || botId === undefined) return;
    let live = true;
    const slow = setTimeout(
      () =>
        setDrawn((last) =>
          last?.path === path && last.html === html ? last : { path, html, page: html },
        ),
      SLOW_FILES_MS,
    );
    const read = async (path: string) => {
      if (!live) throw new Error("This page is no longer shown.");
      const command = { type: "readWorkspaceFile", botId, path, size: null, key } as const;
      return collect(bridge, await bridge.invoke(command));
    };
    withFilesBeside(html, path, read)
      .catch(() => html)
      .then((page) => {
        clearTimeout(slow);
        if (live) setDrawn({ path, html, page });
      });
    return () => {
      live = false;
      clearTimeout(slow);
    };
  }, [bridge, botId, path, key, html, readAt]);
  return html !== null && drawn?.path === path ? drawn.page : null;
}
