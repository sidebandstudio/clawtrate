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

/** The most files read for one page; its pictures come to at most `MAX_TRANSFER_BYTES` in all. */
const MAX_PAGE_FILES = 40;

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
  read: (path: string) => Promise<Shown | null>,
): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const files = new Map<string, Shown | null>();
  let pictures = MAX_TRANSFER_BYTES;
  // Within what cleaning the page's styles may take, or the page would not be drawn at all.
  let styles = MAX_DRAWN_PAGE_BYTES;
  const named = 'link[rel~="stylesheet" i]:not([rel~="alternate" i])[href], img[src]';
  for (const element of doc.querySelectorAll(named)) {
    const picture = element.localName === "img";
    const path = besidePage(page, element.getAttribute(picture ? "src" : "href")!);
    if (path === null) continue;
    if (!files.has(path)) {
      if (files.size === MAX_PAGE_FILES) break;
      files.set(path, await read(path));
    }
    const file = files.get(path);
    if (!file) continue;
    if (picture) {
      const type = /\.svg$/i.test(path) ? "image/svg+xml" : file.mimeType;
      if (!type.startsWith("image/") || file.data.length > pictures) continue;
      pictures -= file.data.length;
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
 * page is (`readAt`): one of them can change alone. Null until they are first read, and with no
 * `html`.
 */
export function useFilesBeside(
  bridge: ClawtrateBridge,
  { botId, path, key }: { botId?: string | undefined; path: string; key: string | null },
  html: string | null,
  readAt: number | null,
): string | null {
  const [page, setPage] = useState<string | null>(null);
  useEffect(() => {
    if (html === null || botId === undefined) return;
    let live = true;
    const read = async (path: string) => {
      if (!live) return null;
      const command = { type: "readWorkspaceFile", botId, path, size: null, key } as const;
      const file = await bridge.invoke(command).then((answer) => collect(bridge, answer));
      return isShown(file) ? file : null;
    };
    withFilesBeside(html, path, (path) => read(path).catch(() => null))
      .catch(() => html)
      .then((page) => {
        if (live) setPage(page);
      });
    return () => {
      live = false;
    };
  }, [bridge, botId, path, key, html, readAt]);
  return html === null ? null : page;
}
