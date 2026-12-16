// A picture row's small picture across versions of its file: a new version that can't be drawn
// takes the row back to its icon, never leaving the earlier version's picture. Mounted through
// the real component on a stand-in bridge, with the page's decoder and canvas stood in for.
// Every name is made up.
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";
import { TaskFileThumb } from "../src/work/Thumb.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const BROKEN = new Uint8Array([0, 1, 2, 3]);
let bytes = PNG;

// The page's decoder: only bytes that start as a PNG does are a picture.
vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
  const head = new Uint8Array(await blob.arrayBuffer());
  if (head[0] !== 0x89) throw new Error("The source image could not be decoded.");
  return { width: 200, height: 100, close: () => {} };
});
vi.stubGlobal("document", {
  createElement: () => ({
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
    toDataURL: () => "data:image/png;base64,c21hbGw=",
  }),
});
afterAll(() => vi.unstubAllGlobals());

let reads = 0;
const bridge = {
  invoke: async () => {
    reads += 1;
    return {
      status: "content",
      kind: "image",
      mimeType: "image/png",
      bytes: bytes.length,
      transfer: { id: null, chunks: 1, data: Buffer.from(bytes).toString("base64") },
    };
  },
  send: async () => {},
} as unknown as ClawtrateBridge;

const row = (version: number) =>
  createElement(TaskFileThumb, {
    bridge,
    taskKey: "agent:fern:pictures",
    path: "charts/plot.png",
    version,
    fallback: createElement("span", { className: "icon" }),
  });
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

describe("F-771: a picture row across its file's versions", () => {
  it("shows the picture, then its icon once a new version can't be drawn", async () => {
    let tree: Renderer | undefined;
    await act(async () => {
      tree = create(row(1));
    });
    await settle();
    const images = () => tree!.root.findAll((node) => node.type === "img");
    const icons = () =>
      tree!.root.findAll((node) => node.type === "span" && node.props.className === "icon");
    expect(images()).toHaveLength(1);
    expect(images()[0]!.props.src).toBe("data:image/png;base64,c21hbGw=");
    bytes = BROKEN;
    await act(async () => tree!.update(row(2)));
    await settle();
    expect(images()).toHaveLength(0);
    expect(icons()).toHaveLength(1);
    tree!.unmount();
  });
});

describe("F-783: a picture row drawn again", () => {
  it("shows the picture already made for that version without reading the file again", async () => {
    bytes = PNG;
    let first: Renderer | undefined;
    await act(async () => {
      first = create(row(3));
    });
    await settle();
    first!.unmount();
    const before = reads;
    // The same row in another list, as when it is pinned: made once.
    let again: Renderer | undefined;
    await act(async () => {
      again = create(row(3));
    });
    await settle();
    expect(again!.root.findAll((node) => node.type === "img")[0]!.props.src).toBe(
      "data:image/png;base64,c21hbGw=",
    );
    expect(reads).toBe(before);
    again!.unmount();
  });
});
