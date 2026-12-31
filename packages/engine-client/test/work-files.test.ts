// The Files tab on the engine: the files a bot changed in a task and its own folder, listed and
// read through the session, against a real engine in this process.
import {
  chmodSync,
  mkdirSync,
  renameSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ChangedFile, ScriptStep } from "@clawtrate/agents";
import { CHANGED_WHILE_CHOOSING, type ClawtrateState, type FileRead } from "@clawtrate/core";
import {
  FILE_GONE,
  FILE_NOT_ALLOWED,
  FILE_UNREADABLE,
  MAX_SENT_FILE_BYTES,
} from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { EngineRefusal } from "../src/requests.ts";
import { createEngineSession, workFileForSave } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const SAY: ScriptStep = { type: "say", pieces: ["Done."] };

/** A completed work item that changed these files, as an agent reports it. */
const changed = (id: string, changes: ChangedFile[]): ScriptStep => ({
  type: "work",
  id,
  kind: "file_change",
  title: changes[0]!.path,
  status: "completed",
  changes,
});

/** A bot whose task's turns play `turns`, and its folder, which the test writes as its agent would. */
async function botWith(turns: ScriptStep[][]) {
  const started = await engine(turns);
  const me = await peer(started.address);
  const botId = await bot(me);
  const folder = join(started.home, "bots", botId);
  const write = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  return { ...started, me, botId, write };
}

const rowOf = (state: ClawtrateState, botId: string, key: string) =>
  state.tasksByBot[botId]?.find((task) => task.key === key);

/** The task's row once its turn ended with its list of changed files at `rev`. */
const atRev = (me: Peer, botId: string, key: string, rev: number) =>
  until(me.client, (state) => {
    const row = rowOf(state, botId, key);
    const ended = row?.status !== "running" && row?.status !== "queued";
    return row?.filesRev === rev && ended && row.preview === "Done." && row;
  });

const text = (read: FileRead) => {
  if (read.status !== "content") throw new Error(`not read: ${read.status}`);
  return Buffer.from(read.transfer.data, "base64").toString();
};

const workspaceReads = (me: Peer) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "bot.workspace");

describe("the files a bot changed in a task, on the engine", () => {
  it("#2111: counts unchecked files across pages independently of files that did not fit", async () => {
    const { me, botId, write } = await botWith([
      [changed("w1", [{ path: "plan.md", kind: "changed" }]), SAY],
    ]);
    write("plan.md", "Plan");
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Write." });
    await atRev(me, botId, key, 1);
    const read = me.client.read.bind(me.client);
    const page = (await read("task.files", { taskId: key })) as {
      files: unknown[];
      next: number | null;
      complete: boolean;
    };
    // An older engine leaves the count out.
    const { files, next, complete } = page;
    me.client.read = async (kind, payload) =>
      kind === "task.files" ? { files, next, complete } : read(kind, payload);
    const original = await me.apply({ type: "listTaskFiles", key });
    expect(original.files).toMatchObject([{ path: "plan.md" }]);
    expect(original).not.toHaveProperty("unchecked");
    const pages = [
      { files: [], next: 2, complete: false, unchecked: 2 },
      { files, next, complete, unchecked: 1 },
    ];
    const cursors: unknown[] = [];
    me.client.read = async (kind, payload) => {
      if (kind === "task.files.file") throw new EngineRefusal(FILE_UNREADABLE);
      if (kind !== "task.files") return read(kind, payload);
      cursors.push(payload.after);
      return pages.shift();
    };
    const list = await me.apply({ type: "listTaskFiles", key });
    expect(cursors).toEqual([null, 2]);
    expect(list).toMatchObject({
      files: original.files,
      unchecked: 3,
      incomplete: true,
      omitted: 0,
    });
    expect(await me.apply({ type: "readTaskFile", key, path: "held.md" })).toEqual({
      status: "failed",
      message: FILE_UNREADABLE,
      retryable: true,
    });
  });

  it("#2111: a temporary read failure from an older engine keeps its message and allows another try", async () => {
    const { me, botId, write } = await botWith([]);
    write("plan.md", "Plan");
    const read = me.client.read.bind(me.client);
    me.client.read = async (kind, payload) => {
      if (kind !== "bot.workspace.file") return read(kind, payload);
      me.client.read = read;
      throw new EngineRefusal(FILE_UNREADABLE);
    };
    const preview = () =>
      me.apply({ type: "readWorkspaceFile", botId, path: "plan.md", size: null, key: null });
    expect(await preview()).toEqual({
      status: "failed",
      message: FILE_UNREADABLE,
      retryable: true,
    });
    expect(text(await preview())).toBe("Plan");
  });

  it("lists each by its name, reads its bytes, and lists again when the list moves", async () => {
    const { me, botId, write } = await botWith([
      [
        changed("w1", [
          { path: "notes.md", kind: "made" },
          { path: "plans/garden.txt", kind: "changed" },
        ]),
        SAY,
      ],
      [changed("w2", [{ path: "later.txt", kind: "made" }]), SAY],
    ]);
    write("notes.md", "# Notes\n");
    write("plans/garden.txt", "Roses on Tuesday.\n");
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Write." });
    const first = await atRev(me, botId, key, 1);

    const list = await me.apply({ type: "listTaskFiles", key });
    expect(
      list.files
        .map(({ name, path }) => ({ name, path }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual([
      { name: "garden.txt", path: "plans/garden.txt" },
      { name: "notes.md", path: "notes.md" },
    ]);
    expect(list.omitted).toBe(0);
    const read = await me.apply({ type: "readTaskFile", key, path: "plans/garden.txt" });
    expect(text(read)).toBe("Roses on Tuesday.\n");
    expect(read.status === "content" && read.facts.name).toBe("garden.txt");

    // A shell that moves no list keeps the task's row, so nothing reads it again.
    const other = await me.apply({ type: "newTask", botId, label: "Other" });
    await until(me.client, (state) => rowOf(state, botId, other.key));
    expect(rowOf(me.client.state, botId, key)).toBe(first);

    write("later.txt", "Later.\n");
    await me.apply({ type: "sendMessage", key, text: "More.", mode: "auto", attachmentIds: [] });
    const second = await atRev(me, botId, key, 2);
    expect(second).not.toBe(first);
    const again = await me.apply({ type: "listTaskFiles", key });
    expect(again.files.map((file) => file.name)).toContain("later.txt");
    expect(again.files).toHaveLength(3);
  });

  it("F-152: cleans an unseen character in the name and reads the exact path", async () => {
    // Windows refuses a bell in a file name. A format character gets the same replacement.
    const odd = process.platform === "win32" ? "bell\u200enotes.txt" : "bell\u0007notes.txt";
    const { me, botId, write } = await botWith([
      [changed("w1", [{ path: odd, kind: "made" }]), SAY],
    ]);
    write(odd, "Ding.\n");
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Write." });
    await atRev(me, botId, key, 1);

    const [file] = (await me.apply({ type: "listTaskFiles", key })).files;
    expect(file).toMatchObject({ name: "bell�notes.txt", path: odd });
    const read = await me.apply({ type: "readTaskFile", key, path: file!.path });
    expect(text(read)).toBe("Ding.\n");
    expect(read.status === "content" && read.facts.name).toBe("bell�notes.txt");
  });
});

describe("a changed file outside the bot's folder, on the engine", () => {
  it("is listed by its name, with no folder, and not as missing", async () => {
    const { me, botId } = await botWith([
      [changed("w1", [{ path: "/elsewhere/notes.txt", kind: "changed" }]), SAY],
    ]);
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Write." });
    await atRev(me, botId, key, 1);

    const { files } = await me.apply({ type: "listTaskFiles", key });
    expect(files).toMatchObject([{ name: "notes.txt", workspacePath: null, missing: false }]);
    // Changed on the engine's own computer.
    expect(files[0]).not.toHaveProperty("worksOn");
  });

  it("#2531: one changed on another computer the bot works on names that computer", async () => {
    const { me, botId } = await botWith([
      [changed("w1", [{ path: "/elsewhere/report.md", kind: "changed" }]), SAY],
    ]);
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Write." });
    await atRev(me, botId, key, 1);
    const read = me.client.read.bind(me.client);
    me.client.read = async (kind, payload) => {
      const page = (await read(kind, payload)) as { files: object[] };
      return { ...page, files: page.files.map((file) => ({ ...file, worksOn: "studio" })) };
    };
    const { files } = await me.apply({ type: "listTaskFiles", key });
    expect(files).toMatchObject([{ name: "report.md", workspacePath: null, worksOn: "studio" }]);
  });
});

describe("the bot's own folder, on the engine", () => {
  it("pages through a folder past one page, one read at a time, and reads a file", async () => {
    const { me, botId, write } = await botWith([]);
    for (let n = 0; n < 201; n += 1)
      write(`many/f-${String(n).padStart(3, "0")}.txt`, `File ${n}.\n`);

    // Two folders asked at once: the engine reads one a connection, so the second waits its turn.
    const [root, many] = await Promise.all([
      me.apply({ type: "listWorkspace", botId, path: "", offset: 0 }),
      me.apply({ type: "listWorkspace", botId, path: "many", offset: 0 }),
    ]);
    expect(root.entries.find((entry) => entry.name === "many")).toMatchObject({
      kind: "directory",
    });
    expect(many.entries).toHaveLength(200);
    expect(many.nextOffset).toBe(200);
    expect(many.totalEntries).toBeGreaterThan(200);

    const rest = await me.apply({ type: "listWorkspace", botId, path: "many", offset: 200 });
    expect(rest.entries.map((entry) => entry.name)).toEqual(["f-200.txt"]);
    expect(rest).toMatchObject({ offset: 200, nextOffset: 201, totalEntries: 201 });
    expect(workspaceReads(me)).toHaveLength(3);

    const read = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: rest.entries[0]!.path,
      size: null,
      key: null,
    });
    expect(text(read)).toBe("File 200.\n");
  });

  it("F-733: a file no view draws comes with its whole bytes, for Save", async () => {
    const { me, botId, write } = await botWith([]);
    write("out/archive.bin", "PK\u0000\u0001archive");
    const read = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: "out/archive.bin",
      size: null,
      key: null,
    });
    expect(read).toMatchObject({
      status: "cannot-show",
      limit: { code: "not-text-or-media" },
      file: { bytes: 11 },
    });
    if (read.status !== "cannot-show" || !read.file) throw new Error("no bytes");
    expect(Buffer.from(read.file.transfer.data, "base64").toString()).toBe("PK\u0000\u0001archive");
  });

  it("F-733: a file that changes between its pieces is not joined into one, for the view or Save", async () => {
    const started = await engine([]);
    let folder = "";
    let pieces = 0;
    const me = await peer(started.address, {
      rewrite(frame) {
        // The second piece is asked after the file was written again, larger.
        if (frame.kind === "bot.workspace.file" && ++pieces === 2)
          writeFileSync(join(folder, "out/big.bin"), Buffer.alloc(700_000, 2));
      },
    });
    const botId = await bot(me);
    folder = join(started.home, "bots", botId);
    mkdirSync(join(folder, "out"), { recursive: true });
    writeFileSync(join(folder, "out/big.bin"), Buffer.alloc(600_000, 1));
    const read = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: "out/big.bin",
      size: null,
      key: null,
    });
    expect(pieces).toBe(2);
    expect(read).toEqual({
      status: "failed",
      message: "The file changed while it was read. Try again.",
    });
  });

  /** A table past what the reader shows, its last line naming this version of it. */
  const table = (version: string) => `${"1,2,3,4\n".repeat(700_000)}last,${version}\n`;
  const all = async (save: Awaited<ReturnType<typeof workFileForSave>>) => {
    const got: Uint8Array[] = [];
    for await (const piece of save.pieces()) got.push(piece);
    return Buffer.concat(got).toString();
  };

  it.each(["preview", "save"])(
    "#7321: %s stops when a replacement has the same size and modification time",
    async (how) => {
      const started = await engine([]);
      let target = "";
      let pieces = 0;
      const me = await peer(started.address, {
        rewrite(frame) {
          if (frame.kind !== "bot.workspace.file") return;
          // Save asks for one byte before streaming the first full piece.
          if (++pieces === (how === "save" ? 3 : 2)) renameSync(target + ".next", target);
        },
      });
      const botId = await bot(me);
      const path = "draft.txt";
      target = join(started.home, "bots", botId, path);
      for (const name of [target, target + ".next"]) {
        writeFileSync(name, Buffer.alloc(600_000, name === target ? 65 : 66));
        utimesSync(name, 1700000000, 1700000000);
      }
      const message = "The file changed while it was read. Try again.";
      if (how === "save") {
        const save = await workFileForSave(me.client, stamp(me.client), {
          kind: "workspace",
          botId,
          path,
        });
        await expect(all(save)).rejects.toThrow(message);
      } else {
        const read = await me.apply({
          type: "readWorkspaceFile",
          botId,
          path,
          size: null,
          key: null,
        });
        expect(read).toMatchObject({ status: "failed", message });
      }
    },
  );

  it("#7321: preview and Save still read every piece from an older engine", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    // A large answer arrives in parts. Omit the version after the client has joined them,
    // both for the one-byte probe before Save and for every full piece.
    const original = me.client.read.bind(me.client);
    me.client.read = async (kind, payload) => {
      const value = await original(kind, payload);
      if (kind === "bot.workspace.file") delete (value as { version?: string }).version;
      return value;
    };
    const botId = await bot(me);
    const path = "draft.txt";
    const contents = "a".repeat(600_000);
    writeFileSync(join(started.home, "bots", botId, path), contents);
    const read = await me.apply({ type: "readWorkspaceFile", botId, path, size: null, key: null });
    expect(read).toMatchObject({ status: "content", bytes: contents.length });
    const save = await workFileForSave(me.client, stamp(me.client), {
      kind: "workspace",
      botId,
      path,
    });
    expect(await all(save)).toBe(contents);
  });

  it("#6742: a file too large to show saves whole, as it is now, from the workspace and from the task", async () => {
    const { me, botId, write } = await botWith([
      [changed("w1", [{ path: "out/counts.csv", kind: "made" }]), SAY],
    ]);
    write("out/counts.csv", table("first"));
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Count." });
    await atRev(me, botId, key, 1);
    const path = "out/counts.csv";
    const size = table("first").length;
    for (const read of [
      await me.apply({ type: "readTaskFile", key, path }),
      await me.apply({ type: "readWorkspaceFile", botId, path, size: null, key: null }),
    ])
      expect(read).toMatchObject({
        status: "cannot-show",
        limit: { code: "text-too-large", size, savable: true },
      });
    const places = [
      { kind: "task", key, path },
      { kind: "workspace", botId, path },
    ] as const;
    for (const version of ["first", "a later one"]) {
      write(path, table(version));
      for (const place of places) {
        const save = await workFileForSave(me.client, stamp(me.client), place);
        expect(save).toMatchObject({ name: "counts.csv", size: table(version).length });
        expect((await all(save)) === table(version), version).toBe(true);
      }
    }
  });

  it("#6742: a file that changes or goes while it is saved ends the save, and never another engine's", async () => {
    const { me, botId, home, write } = await botWith([]);
    write("counts.csv", table("first"));
    const place = { kind: "workspace", botId, path: "counts.csv" } as const;
    const save = () => workFileForSave(me.client, stamp(me.client), place);
    const changing = await save();
    write("counts.csv", table("longer than it was"));
    await expect(all(changing)).rejects.toThrow("The file changed while it was read. Try again.");
    await expect(
      workFileForSave(me.client, { ...stamp(me.client), gatewayId: "another" }, place),
    ).rejects.toThrow();
    await expect(
      workFileForSave(me.client, stamp(me.client), { ...place, path: "../bot.json" }),
    ).rejects.toThrow();
    const gone = await save();
    rmSync(join(home, "bots", botId, "counts.csv"));
    await expect(all(gone)).rejects.toThrow(FILE_GONE);
  });

  it("#6742: a file past what the engine reads says it can't be saved here either", async () => {
    const { me, botId, home, write } = await botWith([]);
    write("huge.csv", "");
    truncateSync(join(home, "bots", botId, "huge.csv"), MAX_SENT_FILE_BYTES + 1);
    const read = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: "huge.csv",
      size: null,
      key: null,
    });
    if (read.status !== "cannot-show") throw new Error(read.status);
    expect(read.limit).not.toHaveProperty("savable");
    await expect(
      workFileForSave(me.client, stamp(me.client), { kind: "workspace", botId, path: "huge.csv" }),
    ).rejects.toThrow("huge.csv is too large. Files can be up to 32 MB.");
  });

  it("never reads a page drawn on an earlier connection on this one", async () => {
    const { me, botId, write, address } = await botWith([]);
    for (let n = 0; n < 201; n += 1) write(`many/f-${String(n).padStart(3, "0")}.txt`, "");
    await me.apply({ type: "listWorkspace", botId, path: "many", offset: 0 });
    const before = me.client.state.connection.target;

    await me.client.connect({ url: address });
    await until(
      me.client,
      ({ connection }) => connection.status === "connected" && connection.target !== before,
    );
    const reads = workspaceReads(me).length;
    await expect(
      me.apply({ type: "listWorkspace", botId, path: "many", offset: 200 }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(workspaceReads(me)).toHaveLength(reads);
  });

  it("sends a read that waited its turn only to the engine it was asked of", async () => {
    const first = await engine([]);
    const second = await engine([]);
    let moved = false;
    const me: Peer = await peer(first.address, {
      rewrite(frame) {
        if (frame.kind !== "bot.workspace" || moved) return;
        moved = true;
        // The first read is on its way, the second waits behind it: the client goes elsewhere.
        queueMicrotask(() => void me.client.connect({ url: second.address }));
      },
    });
    const botId = await bot(me);
    const [slow, waited] = await Promise.allSettled([
      me.apply({ type: "listWorkspace", botId, path: "", offset: 0 }),
      me.apply({ type: "listWorkspace", botId, path: "", offset: 0 }),
    ]);
    expect(slow.status).toBe("rejected");
    expect(waited).toMatchObject({
      status: "rejected",
      reason: { message: CHANGED_WHILE_CHOOSING },
    });
    await until(
      me.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayUrl === second.address,
    );
    expect(me.sockets[1]!.sent.filter((frame) => frame.kind === "bot.workspace")).toEqual([]);
  });

  it("keeps each viewer's page marks its own", async () => {
    const { me, botId, write } = await botWith([]);
    for (let n = 0; n < 201; n += 1) write(`many/f-${String(n).padStart(3, "0")}.txt`, "");
    const other = createEngineSession(me.client);
    await me.apply({ type: "listWorkspace", botId, path: "many", offset: 0 });
    const reads = workspaceReads(me).length;

    await expect(
      other.apply({ type: "listWorkspace", botId, path: "many", offset: 200 }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(workspaceReads(me)).toHaveLength(reads);
    const rest = await me.apply({ type: "listWorkspace", botId, path: "many", offset: 200 });
    expect(rest.entries.map((entry) => entry.name)).toEqual(["f-200.txt"]);
    other.dispose();
  });

  it("F-320: unreadable and missing workspace files return plain failures with retryable false", async () => {
    const { me, botId, home, write } = await botWith([]);
    const missing = await me.apply({
      type: "readWorkspaceFile",
      botId,
      path: "gone.txt",
      size: null,
      key: null,
    });
    expect(missing).toEqual({ status: "failed", message: FILE_GONE, retryable: false });

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      write("locked.txt", "Private.\n");
      const locked = join(home, "bots", botId, "locked.txt");
      chmodSync(locked, 0o000);
      try {
        const denied = await me.apply({
          type: "readWorkspaceFile",
          botId,
          path: "locked.txt",
          size: null,
          key: null,
        });
        expect(denied).toEqual({
          status: "failed",
          message: FILE_NOT_ALLOWED,
          retryable: false,
        });
      } finally {
        chmodSync(locked, 0o644);
      }
    }
  });
});
