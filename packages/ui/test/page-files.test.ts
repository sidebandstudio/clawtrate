// A page of a bot's folder drawn with the files beside it: what is drawn while they are read, and how
// much of them is read. The bridge is a stand-in. Every name is made up.
import { MAX_TRANSFER_BYTES, toBase64, type ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { useFilesBeside } from "../src/work/page-files.ts";
import { act, create } from "./rail-harness.ts";

const { DOMParser } = createRequire(import.meta.url)("../../engine/node_modules/linkedom") as {
  DOMParser: typeof globalThis.DOMParser;
};
vi.stubGlobal("DOMParser", DOMParser);

const settle = (ms = 20) => act(async () => new Promise<void>((done) => setTimeout(done, ms)));

/** The page drawn for `html`, and a way to draw it for another; `answer` gives each file read. */
async function drawnPage(html: string, answer: (path: string) => Promise<unknown>) {
  const bridge = {
    invoke: (command: { path: string }) => answer(command.path),
  } as unknown as ClawtrateBridge;
  let page: string | null = null;
  function Page({ html, at }: { html: string; at: number }) {
    page = useFilesBeside(bridge, { botId: "ada", path: "site/index.html", key: null }, html, at);
    return null;
  }
  let at = 0;
  const element = (html: string) => createElement(Page, { html, at: (at += 1) });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(element(html))));
  await settle();
  return {
    page: () => page,
    show: async (html: string) => {
      await act(async () => tree.update(element(html)));
      await settle();
    },
  };
}
const content = (path: string, data: Uint8Array, mimeType: string) => ({
  status: "content",
  kind: mimeType === "text/css" ? "text" : "image",
  mimeType,
  facts: { name: path, path, size: data.length, updatedAt: 1, mimeType },
  bytes: data.length,
  transfer: { id: null, chunks: 1, data: toBase64(data) },
});

it("#8859: a page whose words changed waits for a file beside it, and shows them without it once that is slow", async () => {
  const css = content("site/site.css", new TextEncoder().encode("h1 { color: teal; }"), "text/css");
  let slow = Promise.resolve();
  const drawn = await drawnPage(
    '<html><link rel="stylesheet" href="site.css"><h1>One</h1></html>',
    async () => {
      await slow;
      return css;
    },
  );
  expect(drawn.page()).toContain("color: teal");
  const held = Promise.withResolvers<void>();
  slow = held.promise;
  await drawn.show('<html><link rel="stylesheet" href="site.css"><h1>Two</h1></html>');
  expect(drawn.page()).toContain("<h1>One</h1>");
  await settle(1_100);
  expect(drawn.page()).toContain("<h1>Two</h1>");
  held.resolve();
  await settle();
  expect(drawn.page()).toContain("<h1>Two</h1>");
  expect(drawn.page()).toContain("color: teal");
});

it("#8859: a page that names more pictures than it may hold has no more of them read", async () => {
  const picture = new Uint8Array(MAX_TRANSFER_BYTES * 0.4);
  const read: string[] = [];
  const drawn = await drawnPage(
    `<html>${Array.from({ length: 40 }, (_, n) => `<img src="${n}.png">`).join("")}</html>`,
    async (path) => {
      read.push(path);
      return content(path, picture, "image/png");
    },
  );
  // Two fit; the third is the one that doesn't.
  expect(read).toEqual(["site/0.png", "site/1.png", "site/2.png"]);
  expect(drawn.page()!.match(/src="data:image/g)).toHaveLength(2);
});
