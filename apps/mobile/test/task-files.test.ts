import {
  PREVIEW_MAX_BYTES,
  toBase64,
  type BridgeCommand,
  type BridgeResultFor,
  type FileRead,
  type TaskFileList,
  type WorkMachine,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { deferred } from "./fixtures/waits.ts";
import {
  isHtmlSource,
  outsideSentence,
  previewBody,
  previewVersion,
  readPreview,
  taskDocumentBytes,
  type FileSelection,
  type Preview,
  type PreviewBody,
} from "../src/task-files.ts";

const file: FileSelection = {
  source: "workspace",
  name: "map.png",
  path: "notes/map.png",
  size: 4,
  updatedAt: 42,
};
const otto = { id: "otto", name: "Otto" };
const bytes = Uint8Array.of(137, 80, 78, 71);
const image: Extract<FileRead, { status: "content" }> = {
  status: "content",
  reader: "agents.workspace.get",
  kind: "image",
  mimeType: "image/png",
  facts: { ...file, mimeType: "image/png" },
  bytes: bytes.length,
  hash: "hash",
  transfer: { id: "file", chunks: 2, data: toBase64(bytes.subarray(0, 2)) },
};
const show = (read: typeof image, reduce = false) =>
  previewBody({ ...read, data: bytes }, file.name, "Otto", reduce, false);

it("F-449: draws a supported picture, gives other formats details, and holds GIFs with Reduce Motion", () => {
  expect(show(image)).toEqual({ kind: "image", uri: `data:image/png;base64,${toBase64(bytes)}` });
  expect(show({ ...image, mimeType: "image/gif" }, true)).toEqual({
    kind: "note",
    text: "GIFs play only when Reduce Motion is off.",
  });
  expect(show({ ...image, mimeType: "image/gif" })).toMatchObject({ kind: "image" });
  expect(show({ ...image, kind: "audio", mimeType: "audio/mp4" })).toEqual({
    kind: "note",
    text: "This iPhone can't preview this type of file.",
  });
});

it("F-449: explains why a file cannot be shown on the engine or gateway", () => {
  const preview: Preview = {
    status: "cannot-show",
    facts: { ...image.facts, name: "lease.pdf", mimeType: "application/pdf" },
    limit: { code: "not-text-or-media", mimeType: null },
  };
  expect(previewBody(preview, "lease.pdf", "Otto", false, true)).toEqual({
    kind: "note",
    text: "lease.pdf isn't text or a picture, so it can't be shown here.",
  });
  expect(previewBody(preview, "lease.pdf", "Otto", false, false)).toEqual({
    kind: "note",
    text: "lease.pdf isn't text or media. None of the gateway's file readers sends files like this, so it can't be shown or saved here.",
  });
});

it("F-319: collects every byte from the workspace reader the open task allows", async () => {
  const commands: BridgeCommand[] = [];
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>(command: C) => {
    commands.push(command);
    return (
      command.type === "readWorkspaceFile" ? image : { data: toBase64(bytes.subarray(2)) }
    ) as BridgeResultFor<C>;
  };
  const result = await readPreview(send, file, "task", otto, undefined, () => true);
  expect(result).toMatchObject({ status: "content", data: bytes });
  expect(commands).toEqual([
    { type: "readWorkspaceFile", botId: "otto", key: "task", path: file.path, size: file.size },
    { type: "readFileChunk", id: "file", index: 1 },
  ]);
});

it("#2531: never reads a file the task changed outside the bot's folder, whatever has its path here", async () => {
  const commands: BridgeCommand[] = [];
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>(command: C) => {
    commands.push(command);
    return image as BridgeResultFor<C>;
  };
  const notes: FileSelection = { ...file, source: "task", name: "notes.md", path: "notes.md" };
  expect(
    await readPreview(send, { ...notes, outside: true }, "task", otto, undefined, () => true),
  ).toEqual({
    status: "failed",
    message: outsideSentence("notes.md"),
  });
  expect(commands).toEqual([]);
});

describe("a file the task changed on another computer", () => {
  const studio = { id: "m1", name: "Studio", connected: true, lastSeenAt: 1 };
  const report: FileSelection = {
    ...file,
    source: "task",
    name: "report.md",
    path: "report.md",
    outside: true,
    worksOn: "m1",
  };
  const opened = async (
    machines: WorkMachine[] | undefined,
    worksOn: string | undefined,
  ): Promise<string> => {
    const send: Parameters<typeof readPreview>[0] = async () => {
      throw new Error("read");
    };
    const read = await readPreview(
      send,
      report,
      "task",
      { ...otto, worksOn },
      machines,
      () => true,
    );
    return read?.status === "failed" ? read.message : "";
  };

  it("#2531: one on a computer the app doesn't know is on another computer", async () => {
    for (const machines of [undefined, [], [{ ...studio, id: "m2" }]])
      expect(await opened(machines, "m1")).toBe(
        "report.md is on another computer, so it can't be opened here.",
      );
  });

  it("#2531: once the bot works at home or on a third computer, it is on that one", async () => {
    for (const now of [undefined, "m2"])
      expect(await opened([{ ...studio, sendsFiles: false }], now)).toBe(
        "report.md is on Studio, so it can't be opened here.",
      );
  });

  it("#2531: where Clawtrate there is too old to send files, to update it", async () => {
    expect(await opened([{ ...studio, sendsFiles: false }], "m1")).toBe(
      "Update Clawtrate on Studio to get files from there.",
    );
  });

  it("#2531: to ask the bot to send it", async () => {
    for (const machine of [studio, { ...studio, sendsFiles: true }])
      expect(await opened([machine], "m1")).toBe("report.md is on Studio. Ask Otto to send it.");
  });

  it("#2531: of two files called report.md, each reloads for its own change", () => {
    const row = { path: "report.md", name: "report.md", kind: "modified", missing: false };
    const list = {
      files: [
        { ...row, workspacePath: null, size: null, updatedAt: 2, worksOn: "m1" },
        { ...row, workspacePath: "report.md", size: 5, updatedAt: 1 },
      ],
    } as unknown as TaskFileList;
    const here: FileSelection = { ...file, source: "task", name: "report.md", path: "report.md" };
    expect(previewVersion(undefined, list, report)).toBe(JSON.stringify([2, []]));
    expect(previewVersion(undefined, list, here)).toBe(JSON.stringify([1, []]));
  });
});

it("#8698: a file only another app opens comes whole from the bot's folder, to preview, share and save", async () => {
  const commands: BridgeCommand[] = [];
  const report = { ...file, name: "report.docx", path: "report.docx" };
  const read: FileRead = {
    status: "cannot-show",
    facts: { ...report, mimeType: "application/octet-stream" },
    limit: { code: "not-text-or-media", mimeType: null },
    file: { bytes: image.bytes, transfer: image.transfer },
  };
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>(command: C) => {
    commands.push(command);
    return (
      command.type === "readWorkspaceFile" ? read : { data: toBase64(bytes.subarray(2)) }
    ) as BridgeResultFor<C>;
  };
  const result = await readPreview(send, report, "task", otto, undefined, () => true);
  expect(result).toMatchObject({ status: "content", facts: read.facts, data: bytes });
  expect(commands.slice(1)).toEqual([{ type: "readFileChunk", id: "file", index: 1 }]);
  const body = previewBody(result!, report.name, "Otto", false, true);
  expect(taskDocumentBytes(result, body, report.name)).toEqual(bytes);
});

it("#8698: a long text in the bot's folder isn't laid out whole in the reader, as one handed over isn't", async () => {
  const log = { ...file, name: "server.log", path: "server.log" };
  const data = new Uint8Array(PREVIEW_MAX_BYTES + 1).fill(97);
  const read: FileRead = {
    ...image,
    kind: "text",
    mimeType: "text/plain",
    facts: { ...log, size: data.length, mimeType: "text/plain" },
    bytes: data.length,
    transfer: { id: null, chunks: 1, data: toBase64(data) },
  };
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>() =>
    read as BridgeResultFor<C>;
  const result = await readPreview(send, log, "task", otto, undefined, () => true);
  const body = previewBody(result!, log.name, "Otto", false, true);
  expect(body.kind).toBe("note");
  expect(taskDocumentBytes(result, body, log.name)).toEqual(data);
});

it("releases a late file transfer and reads no further chunks once the reader leaves", async () => {
  const commands: BridgeCommand[] = [];
  const first = deferred<FileRead>();
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>(command: C) => {
    commands.push(command);
    return (
      command.type === "readWorkspaceFile" ? await first.promise : undefined
    ) as BridgeResultFor<C>;
  };
  let current = true;
  const result = readPreview(send, file, "task", otto, undefined, () => current);
  current = false;
  first.resolve(image);
  await expect(result).resolves.toBeNull();
  expect(commands).toEqual([
    { type: "readWorkspaceFile", botId: "otto", key: "task", path: file.path, size: file.size },
    { type: "releaseFile", id: "file" },
  ]);
});

it("F-450: uses Quick Look only for bytes the existing reader cannot draw", () => {
  const rejected: Preview = {
    status: "cannot-show",
    facts: image.facts,
    limit: { code: "not-text-or-media", mimeType: "application/pdf" },
  };
  const note: PreviewBody = { kind: "note", text: "File could not be drawn." };
  expect(taskDocumentBytes(rejected, note, "one.pdf")).toBeNull();
  const content: Preview = { ...image, data: bytes };
  expect(taskDocumentBytes(content, show(image), "map.png")).toBeNull();
  expect(taskDocumentBytes(content, show(image), "map.png", true)).toBe(bytes);
  expect(taskDocumentBytes(content, note, "map.png")).toBe(bytes);
  expect(taskDocumentBytes({ ...content, mimeType: "image/gif" }, note, "map.gif")).toBeNull();
  expect(taskDocumentBytes(content, note, "readme.HTML")).toBeNull();
});

it("reads an HTML document as its plain source", () => {
  const html = "<h1>One</h1><script>doNotRun()</script>";
  const data = Uint8Array.from(html, (char) => char.charCodeAt(0));
  const content: Preview = { ...image, data, kind: "text", mimeType: "text/html" };
  expect(isHtmlSource("readme.HTML")).toBe(true);
  expect(previewBody(content, "readme.HTML", "Otto", false, false)).toEqual({
    kind: "text",
    text: html,
    markdown: false,
  });
});

it("F-242: a workspace file from the bot profile needs no task", async () => {
  const commands: BridgeCommand[] = [];
  const send: Parameters<typeof readPreview>[0] = async <C extends BridgeCommand>(command: C) => {
    commands.push(command);
    return { status: "missing", facts: null } satisfies FileRead as BridgeResultFor<C>;
  };
  await readPreview(send, file, null, otto, undefined, () => true);
  expect(commands).toEqual([
    { type: "readWorkspaceFile", botId: "otto", key: null, path: file.path, size: file.size },
  ]);
});

it("#8858: an open file is read again once a run that ran a command is over, as it may have changed it", () => {
  const command = { kind: "tool", toolName: "exec", status: "done" };
  const during = (state: string, steps: unknown[]) =>
    previewVersion({ items: [], runs: [{ state, steps }] } as never, null, file);
  expect(during("done", [command])).not.toBe(during("running", [command]));
  expect(during("done", [])).toBe(during("running", []));
});
