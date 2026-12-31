// A Word document, a presentation or a spreadsheet opened from a bot's workspace: drawn by the
// readers a handed-over one is, from the bytes already sent for Save. Mounted through the real pane
// on a stand-in bridge, with a stand-in worker that reads when the test lets it. Every name is made
// up.
import {
  initialState,
  MAX_CHAT_FILE_BYTES,
  type ClawtrateBridge,
  type FileRead,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { readArtifact, type ArtifactRequest } from "../src/work/ArtifactReader.tsx";
import { readDocx } from "../src/work/docx/docx.ts";
import { DOCX_WORDS } from "../src/work/docx/words.ts";
import { FilesTab } from "../src/work/FilesTab.tsx";
import { readPptx } from "../src/work/pptx/pptx.ts";
import { PPTX_WORDS } from "../src/work/pptx/words.ts";
import { XLSX_WORDS } from "../src/work/xlsx/words.ts";
import { readXlsx } from "../src/work/xlsx/xlsx.ts";
import { docxFiles, para, run, zip } from "./docx-fixtures.ts";
import { talkPptx } from "./pptx-fixtures.ts";
import { budgetXlsx } from "./xlsx-fixtures.ts";

type Instance = {
  props: Record<string, unknown> & { onClick?: () => void };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = {
  root: Instance;
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const READERS = { docx: readDocx, pptx: readPptx, xlsx: readXlsx };
/** Each worker started: what it was given, and whether it was ended. */
const workers: StandIn[] = [];
/** While set, a worker keeps what it was given until `answer`. */
let held = false;

class StandIn {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  ended = false;
  given: Uint8Array | null = null;
  answered: Promise<void> | null = null;
  readonly name: keyof typeof READERS;
  constructor(_url: URL, options: { name: string }) {
    this.name = options.name as keyof typeof READERS;
    workers.push(this);
  }
  postMessage(data: Uint8Array) {
    this.given = data;
    if (!held) this.answered = this.answer();
  }
  async answer() {
    const data = await READERS[this.name](this.given!).then(
      (doc) => ({ ok: true, doc }),
      () => ({ ok: false }),
    );
    this.onmessage?.({ data });
  }
  terminate() {
    this.ended = true;
  }
}

const listens = { addEventListener() {}, removeEventListener() {} };
vi.stubGlobal("document", { ...listens, activeElement: null, documentElement: { dataset: {} } });
vi.stubGlobal("window", { ...listens, matchMedia: () => ({ ...listens, matches: false }) });
vi.stubGlobal("Worker", StandIn);
vi.stubGlobal("cancelAnimationFrame", () => {});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  workers.length = 0;
  held = false;
});

const word = (words: string) => zip(docxFiles({ body: para(run(words)) }));
const ZIP_ONLY = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
const NOT_ZIP = new Uint8Array([0x00, 0xff, 0x10, 0x20]);

/** As the engine answers a file no view of its own draws: its facts, its limit and its bytes. */
const sent = (path: string, bytes: Uint8Array, updatedAt = 1): FileRead => ({
  status: "cannot-show",
  facts: { name: path, path, size: bytes.length, updatedAt, mimeType: "application/octet-stream" },
  limit: { code: "not-text-or-media", mimeType: null },
  file: {
    bytes: bytes.length,
    transfer: { id: null, chunks: 1, data: Buffer.from(bytes).toString("base64") },
  },
});

/** The tasks opened: the pane remembers where each was, so every workspace is another task's. */
let tasks = 0;

/** The pane open on the bot's workspace, which holds `files`. */
async function workspace(files: Record<string, FileRead>, host: Partial<ClawtrateBridge> = {}) {
  tasks += 1;
  const taskKey = `main-${tasks}`;
  const asked: { type: string }[] = [];
  const saved: { name: string; data: Uint8Array }[] = [];
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...live, engine: true as const },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    save: async ({ name, data }: { name: string; data: ArrayBuffer }) => {
      saved.push({ name, data: new Uint8Array(data) });
      return { status: "saved", name };
    },
    ...host,
    invoke: async (command: { type: string; path?: string }) => {
      if (command.type === "listWorkspace") {
        const entries = Object.keys(files).map((name) => ({
          ...{ path: name, name, kind: "file", size: 9, updatedAt: 1 },
        }));
        const count = entries.length;
        return {
          ...{ botId: "parcel", path: "", entries, totalEntries: count, offset: 0 },
          ...{ nextOffset: count, checkedAt: 1, missing: false },
        };
      }
      if (command.type === "readWorkspaceFile") {
        asked.push(command);
        return files[command.path!];
      }
      if (command.type !== "listTaskFiles") throw new Error(`not expected: ${command.type}`);
      return {
        ...{ key: taskKey, root: null, files: [], omitted: 0, checkedAt: 1, gitCheckout: null },
        folder: { kind: "workspace", sameAsWorkspace: true },
      };
    },
  } as unknown as ClawtrateBridge;
  const pane = (visible: boolean) =>
    createElement(FilesTab, {
      ...{ key: taskKey, bridge, taskKey, artifactRequest: null, visible },
      ...{ botId: "parcel", bot: "Parcel", bots: [], transcript: undefined, request: null },
      ...{ online: true, drawer: false, now: 0, connectedAt: 1 },
      announce() {},
      onShowInChat: null,
      onPathChange() {},
    });
  const turn = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  /** Until what was asked is answered, each document let go is read, and the pane has drawn it. */
  const settle = async () => {
    await turn();
    await act(async () => void (await Promise.all(workers.map(({ answered }) => answered))));
    await turn();
  };
  let tree!: Renderer;
  await act(() => void (tree = create(pane(true))));
  await settle();
  const press = async (label: RegExp) => {
    const [button] = tree.root.findAll(
      ({ props }) =>
        typeof props.onClick === "function" &&
        typeof props["aria-label"] === "string" &&
        label.test(props["aria-label"]),
    );
    if (!button) throw new Error(`nothing to press for ${label}`);
    await act(() => button.props.onClick!());
    await settle();
  };
  await press(/^Parcel's workspace/);
  return {
    ...{ taskKey, asked, saved, press, settle },
    open: (name: string) => press(new RegExp(`^${name.replace(".", "\\.")}`)),
    words: () => JSON.stringify(tree.toJSON()),
    show: async (visible: boolean) => {
      await act(() => tree.update(pane(visible)));
      await settle();
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#6502: a Word document, a presentation and a spreadsheet in the workspace open drawn, each from the one read it already had", async () => {
  const pane = await workspace({
    "manifest.docx": sent("manifest.docx", word("Night transfer")),
    "route.pptx": sent("route.pptx", talkPptx()),
    "budget.xlsx": sent("budget.xlsx", budgetXlsx()),
  });
  for (const [name, inside] of [
    ["manifest.docx", "Night transfer"],
    ["route.pptx", "Ridge loop: spring repairs"],
    ["budget.xlsx", "Boards"],
  ] as const) {
    await pane.open(name);
    expect(pane.words()).toContain(inside);
    expect(pane.words()).not.toMatch(/no preview|can't be shown/);
    await pane.press(/^Back/);
  }
  expect(pane.asked).toEqual(
    ["manifest.docx", "route.pptx", "budget.xlsx"].map((path) => ({
      ...{ type: "readWorkspaceFile", botId: "parcel", path, size: 9, key: pane.taskKey },
    })),
  );
  expect(workers.map(({ name, ended }) => [name, ended])).toEqual([
    ["docx", true],
    ["pptx", true],
    ["xlsx", true],
  ]);
  await pane.close();
});

it("#6502: Save gives an Office file's bytes as they came, while it is read and once it is drawn", async () => {
  const bytes = word("Night transfer");
  const pane = await workspace({ "manifest.docx": sent("manifest.docx", bytes) });
  held = true;
  await pane.open("manifest.docx");
  expect(pane.words()).toContain("Opening manifest.docx");
  expect(pane.words()).not.toMatch(/no preview|Night transfer/);
  await pane.press(/^Save manifest\.docx$/);
  // The reader has a copy: whatever it does to it, the file kept for Save is as it came.
  await act(() => workers[0]!.answer());
  workers[0]!.given!.fill(0);
  await pane.settle();
  expect(pane.words()).toContain("Night transfer");
  await pane.press(/^Save manifest\.docx$/);
  expect(pane.saved).toEqual([
    { name: "manifest.docx", data: bytes },
    { name: "manifest.docx", data: bytes },
  ]);
  await pane.close();
});

it("#6502: an Office file that can't be read says so as a handed-over one does, and Save keeps it", async () => {
  const files: Record<string, [Uint8Array, string]> = {
    "cut.docx": [ZIP_ONLY, DOCX_WORDS.unreadable],
    "cut.pptx": [ZIP_ONLY, PPTX_WORDS.unreadable],
    "cut.xlsx": [ZIP_ONLY, XLSX_WORDS.unreadable],
    "other.docx": [NOT_ZIP, DOCX_WORDS.unreadable],
  };
  const pane = await workspace(
    Object.fromEntries(Object.entries(files).map(([name, [bytes]]) => [name, sent(name, bytes)])),
  );
  for (const [name, [bytes, why]] of Object.entries(files)) {
    await pane.open(name);
    expect(pane.words()).toContain(why);
    await pane.press(new RegExp(`^Save ${name.replace(".", "\\.")}$`));
    expect(pane.saved.at(-1)).toEqual({ name, data: bytes });
    await pane.press(/^Back/);
  }
  // Bytes that are no zip are never given to a worker.
  expect(workers).toHaveLength(3);
  await pane.close();
});

it("#6502: a refused, missing or too large Office file, and any other kind, say what they said and start no reader", async () => {
  const facts = { name: "big.docx", path: "big.docx", size: 9e6, updatedAt: 1, mimeType: null };
  const past = new Uint8Array(MAX_CHAT_FILE_BYTES + 1);
  past.set(word("Past the limit"));
  const pane = await workspace({
    "locked.docx": { status: "failed", message: "Not allowed here.", retryable: false },
    "gone.pptx": { status: "missing", facts: null },
    "big.docx": {
      ...{ status: "cannot-show", facts },
      limit: { code: "text-too-large", size: 9e6, limit: 5_242_880 },
    },
    "past.docx": sent("past.docx", past),
    "archive.bin": sent("archive.bin", ZIP_ONLY),
    "bundle.zip": sent("bundle.zip", ZIP_ONLY),
  });
  for (const [name, why] of [
    ["locked.docx", "Not allowed here."],
    ["gone.pptx", "This file no longer exists."],
    ["big.docx", "Files up to 5 MB are shown here."],
    ["past.docx", "There's no preview for this kind of file."],
    ["archive.bin", "There's no preview for this kind of file."],
    ["bundle.zip", "There's no preview for this kind of file."],
  ] as const) {
    await pane.open(name);
    expect(pane.words()).toContain(why);
    await pane.press(/^Back/);
  }
  expect(workers).toEqual([]);
  await pane.close();
});

it("#6742: a file too large to show has Save, which asks for the whole file by where it is, and else says where the whole file is", async () => {
  const facts = { name: "counts.csv", path: "counts.csv", size: 2e7, updatedAt: 1, mimeType: null };
  const large = (savable: boolean): FileRead => ({
    status: "cannot-show",
    facts,
    limit: {
      code: "text-too-large",
      size: 2e7,
      limit: 5_242_880,
      ...(savable && { savable: true as const }),
    },
  });
  const asked: unknown[] = [];
  const saveWorkFile: NonNullable<ClawtrateBridge["saveWorkFile"]> = async (file) => {
    asked.push(file);
    return { status: "saved", name: "counts.csv" };
  };
  const pane = await workspace({ "counts.csv": large(true) }, { saveWorkFile });
  await pane.open("counts.csv");
  expect(pane.words()).toContain("Files up to 5 MB are shown here.");
  await pane.press(/^Save counts\.csv$/);
  expect(asked).toEqual([
    {
      file: { kind: "workspace", botId: "parcel", path: "counts.csv" },
      name: "counts.csv",
      stamp: { gatewayId: "engine-a", target: 1 },
    },
  ]);
  expect(pane.saved).toEqual([]);
  await pane.close();
  // Past what the engine reads, or where the app can't save one: where to find it.
  for (const [savable, host] of [
    [false, { saveWorkFile }],
    [true, {}],
  ] as const) {
    const without = await workspace({ "counts.csv": large(savable) }, host);
    await without.open("counts.csv");
    expect(without.words()).not.toContain("Save counts.csv");
    expect(without.words()).toContain("The whole file is in Parcel's workspace on your computer.");
    await without.close();
  }
});

it("#6742: a file that grew past what is shown since it was opened saves as it is now, never the bytes shown before", async () => {
  const facts = { name: "log.txt", path: "log.txt", size: 2e7, updatedAt: 2, mimeType: null };
  const files: Record<string, FileRead> = {
    "log.txt": sent("log.txt", new TextEncoder().encode("first lines")),
  };
  const asked: unknown[] = [];
  const pane = await workspace(files, {
    saveWorkFile: async ({ file }) => {
      asked.push(file);
      return { status: "saved", name: "log.txt" };
    },
  });
  await pane.open("log.txt");
  await pane.press(/^Save log\.txt$/);
  expect(pane.saved.map(({ data }) => new TextDecoder().decode(data))).toEqual(["first lines"]);
  files["log.txt"] = {
    status: "cannot-show",
    facts,
    limit: { code: "text-too-large", size: 2e7, limit: 5_242_880, savable: true },
  };
  // The tab left and come back to: the file is read again.
  await pane.show(false);
  await pane.show(true);
  expect(pane.words()).toContain("Files up to 5 MB are shown here.");
  await pane.press(/^Save log\.txt$/);
  expect(asked).toEqual([{ kind: "workspace", botId: "parcel", path: "log.txt" }]);
  expect(pane.saved).toHaveLength(1);
  await pane.close();
});

it("#6502: a file left while it is read never paints the one open now, and opened again it is read afresh", async () => {
  const pane = await workspace({
    "amber.docx": sent("amber.docx", word("Amber words")),
    "cedar.docx": sent("cedar.docx", word("Cedar words")),
  });
  held = true;
  await pane.open("amber.docx");
  await pane.press(/^Back/);
  await pane.open("cedar.docx");
  const [amber, cedar] = workers;
  await act(() => amber!.answer());
  await pane.settle();
  expect(pane.words()).toContain("Opening cedar.docx");
  expect(pane.words()).not.toContain("Amber words");
  await act(() => cedar!.answer());
  await pane.settle();
  expect(pane.words()).toContain("Cedar words");
  expect(pane.words()).not.toContain("Amber words");
  await pane.press(/^Back/);
  await pane.open("amber.docx");
  expect(pane.words()).toContain("Opening amber.docx");
  expect(pane.words()).not.toMatch(/Amber words|Cedar words/);
  await act(() => workers[2]!.answer());
  await pane.settle();
  expect(pane.words()).toContain("Amber words");
  // One left for good is ended, though it never answered.
  await pane.press(/^Back/);
  await pane.open("cedar.docx");
  expect(workers[3]!.ended).toBe(false);
  await pane.press(/^Back/);
  await vi.waitFor(() => expect(workers[3]!.ended).toBe(true));
  await pane.close();
});

it("#6502: back at the Library, an unchanged document stays drawn without another read of it, and a changed one replaces it whole", async () => {
  const files = { "log.docx": sent("log.docx", word("First entry")) };
  const pane = await workspace(files);
  await pane.open("log.docx");
  await pane.show(false);
  // Only its time moved.
  files["log.docx"] = sent("log.docx", word("First entry"), 2);
  held = true;
  await pane.show(true);
  expect(pane.asked).toHaveLength(2);
  expect(workers).toHaveLength(1);
  expect(pane.words()).toContain("First entry");
  await pane.show(false);
  files["log.docx"] = sent("log.docx", word("Second entry"), 3);
  await pane.show(true);
  expect(workers).toHaveLength(2);
  expect(pane.words()).not.toContain("First entry");
  await act(() => workers[1]!.answer());
  await pane.settle();
  expect(pane.words()).toContain("Second entry");
  await pane.close();
});

it("#6502: an Office file handed over in the chat still opens, and one left meanwhile gives nothing", async () => {
  const shown = { gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const live = { status: "connected" as const, ...shown };
  const bridge = {
    getState: () => ({ ...initialState, connection: { ...initialState.connection, ...live } }),
    invoke: async ({ artifactId }: { artifactId: keyof typeof bytes }) => ({
      ...{ status: "content", mimeType: null, bytes: bytes[artifactId].length },
      transfer: { id: null, chunks: 1, data: Buffer.from(bytes[artifactId]).toString("base64") },
    }),
  } as unknown as ClawtrateBridge;
  const bytes = { docx: word("Night transfer"), pptx: talkPptx(), xlsx: budgetXlsx() };
  const request = (kind: string): ArtifactRequest => ({
    ...{ taskKey: "main", sentAt: null, shown, openedOn: shown, rowId: "row-1", nonce: 1 },
    file: { artifactId: kind, name: `handed.${kind}`, mimeType: null, sizeBytes: 9 },
  });
  for (const kind of ["docx", "pptx", "xlsx"] as const) {
    const phase = await readArtifact(bridge, request(kind));
    expect(phase).toMatchObject({ status: "content", body: kind });
    expect(phase && kind in phase).toBe(true);
    expect(await readArtifact(bridge, request(kind), () => false)).toBeNull();
  }
});

it.each<[string, string, boolean]>([
  ["an empty file", "", false],
  ["a byte order mark alone", "\uFEFF", false],
  ["one character", "a", true],
])("#7138: Save stays and Copy needs text with %s", async (_, text, copy) => {
  const path = "notes.txt";
  const bytes = Buffer.from(text);
  const mimeType = "text/plain";
  const pane = await workspace({
    [path]: {
      status: "content",
      facts: { name: path, path, size: bytes.length, updatedAt: 1, mimeType },
      reader: "agents.workspace.get",
      kind: "text",
      mimeType,
      bytes: bytes.length,
      hash: "notes",
      transfer: { id: null, chunks: 1, data: bytes.toString("base64") },
    },
  });
  try {
    await pane.open(path);
    expect(pane.words()).toContain("Save notes.txt");
    expect(pane.words().includes("Copy the text of notes.txt")).toBe(copy);
    await pane.press(/^Save notes/);
    expect(pane.saved).toEqual([{ name: path, data: new Uint8Array(bytes) }]);
  } finally {
    await pane.close();
  }
});
