// A bot's whole reply that links files by their path in its own folder: the engine hands each file
// once, the link points at it in the task, a file the bot already handed is that one, and a path
// it can't hand stays as written. Every name and text is invented.
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync, ftruncateSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  ERROR_RETRY_MS,
  Live,
  TOOLS_RULES,
  type Command,
} from "../src/index.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createReplyFiles, insideBot, MAX_LINKED_FILES } from "../src/tools/reply-files.ts";
import { MAX_SENT_FILE_BYTES } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const PDF = Buffer.from("%PDF-1.7 the essay, before and after");
const DOCX = Buffer.from("PK the essay in Word");

/** Ada's engine: her folder, the file store, and a runner whose turn says `reply`, in its pieces. */
async function engine(reply: (folder: string) => string | string[]) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const files = createFileStore(tempDir("engine-home-"));
  const clock = manualClock();
  clock.advance(10_000);
  const folder = join(root, "ada");
  // The reply's words, set once the folder holds what it links.
  const pieces: string[] = [];
  const say = [{ type: "say", pieces }] as const;
  const agent = new ScriptedAgent({ turns: [say, say] });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: "" }),
    live: new Live(),
    clock,
    replyFiles: createReplyFiles({
      record,
      botsRoot: root,
      files,
      sweep: () => sweepUnused(record, files),
    }),
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  await worker.drain();
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  mkdirSync(join(folder, "drafts"));
  writeFileSync(join(folder, "drafts", "essay.pdf"), PDF);
  writeFileSync(join(folder, "drafts", "essay.docx"), DOCX);
  /** The PDF handed earlier in the task, as `send_file` hands it: its file's id. */
  const handPdf = () => {
    const hash = files.hold(PDF);
    const sent = commit("file.send", {
      taskId,
      name: "essay.pdf",
      path: "drafts/essay.pdf",
      type: "application/pdf",
      size: PDF.byteLength,
      hash,
    });
    files.release(hash);
    return String((sent.events[0]?.payload.file as { id: string }).id);
  };
  const run = async () => {
    pieces.splice(0, pieces.length, ...[reply(folder)].flat());
    commit("message.send", { taskId, text: "Show me the before and after" });
    await worker.drain();
    return record.snapshot(taskId);
  };
  return { record, clock, files, folder, taskId, handPdf, run };
}

const link = (engineId: string, taskId: string, fileId: string | undefined) =>
  `clawtrate://file/${engineId}/${taskId}/${fileId}`;

type Task = ReturnType<ReturnType<typeof testRecord>["snapshot"]>;
/** What the chat shows after the person's message, a file by its name. */
const shown = ({ messages }: Task) =>
  messages.slice(1).map(({ role, text, file }) => [role, file?.name ?? text]);

/** Refuses the writes `refuses` names until there is room. `written`: a reply's own, in order. */
function fullDisk(
  { record, clock }: Awaited<ReturnType<typeof engine>>,
  refuses: (command: Command) => boolean,
) {
  const written: Command[] = [];
  let full = true;
  let refused = 0;
  const commit = record.commit.bind(record);
  record.commit = (command) => {
    if (full && refuses(command)) {
      refused++;
      throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    }
    const result = commit(command);
    if (["turn.message", "file.send"].includes(command.kind)) written.push(command);
    return result;
  };
  return {
    written,
    refusedOnce: () => vi.waitFor(() => expect(refused).toBeGreaterThan(0)),
    makeRoom: () => {
      full = false;
      clock.advance(ERROR_RETRY_MS);
    },
  };
}
/** A reply's place, its file, then its words, each under the id after the one before. */
function inOrder(written: readonly Command[]) {
  expect(written.map(({ kind, payload }) => [kind, payload.whole])).toEqual([
    ["turn.message", false],
    ["file.send", undefined],
    ["turn.message", true],
  ]);
  const nth = written.map(({ id }) => Number(id.split(":").at(-1)));
  expect(nth).toEqual([nth[0], nth[0]! + 1, nth[0]! + 2]);
}

describe("files a bot's reply links in its own folder", () => {
  it("#5906: a linked reply is written as its place, its file, then its words, their ids in that order", async () => {
    const e = await engine(() => "[The essay](drafts/essay.pdf) is ready.");
    const { written } = fullDisk(e, () => false);
    expect(shown(await e.run()).map(([, said]) => said)).toEqual([
      expect.stringContaining(" is ready."),
      "essay.pdf",
    ]);
    inOrder(written);
  });

  it("#5906: a reply whose first piece could not be written still stands before its file", async () => {
    const e = await engine(() => ["[The essay](drafts/essay.pdf)", " is ready."]);
    const disk = fullDisk(e, ({ kind }) => kind === "turn.message");
    const done = e.run();
    await disk.refusedOnce();
    disk.makeRoom();
    expect(shown(await done).map(([, said]) => said)).toEqual([
      expect.stringContaining(" is ready."),
      "essay.pdf",
    ]);
    inOrder(disk.written);
  });

  it.each([
    { how: "changed", change: (path: string) => writeFileSync(path, "%PDF-1.7 another essay") },
    { how: "gone", change: (path: string) => rmSync(path) },
  ])(
    "#5906: a reply written later keeps the file it sent, though the bot's own is $how by then",
    async ({ change }) => {
      const e = await engine(() => "[The essay](drafts/essay.pdf) is ready.");
      const disk = fullDisk(e, ({ payload }) => payload.whole === true);
      const done = e.run();
      await disk.refusedOnce();
      change(join(e.folder, "drafts", "essay.pdf"));
      disk.makeRoom();
      const task = await done;
      const files = task.messages.flatMap(({ file }) => file ?? []);
      expect(files).toMatchObject([{ name: "essay.pdf", size: PDF.byteLength }]);
      expect(task.messages[1]).toMatchObject({
        status: "whole",
        text: `[The essay](${link(e.record.engineId, e.taskId, files[0]?.id)}) is ready.`,
      });
      inOrder(disk.written);
    },
  );

  const NO_ROOM = () => Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

  it.each([
    {
      how: "one",
      said: "[The essay](drafts/essay.pdf) is ready, [again](drafts/essay.pdf).",
      line: "essay.pdf couldn't be saved, because there isn't enough space. Free up some space, then ask for it again.",
    },
    {
      how: "several",
      said: "[The essay](drafts/essay.pdf), and [in Word](drafts/essay.docx).",
      line: "2 files couldn't be saved, because there isn't enough space. Free up some space, then ask for them again.",
    },
  ])(
    "#5906: linked files there is no room to copy ($how) are named below the reply, which stays as written",
    async ({ said, line }) => {
      const e = await engine(() => said);
      e.files.hold = () => {
        throw NO_ROOM();
      };
      const task = await e.run();
      expect(shown(task)).toEqual([
        ["bot", said],
        ["system", line],
      ]);
      expect(task.turns).toMatchObject([{ status: "finished", failureMessage: null }]);
    },
  );

  it("#5906: a file that can't be copied for another reason leaves its link as written, with no line", async () => {
    const said = "[The essay](drafts/essay.pdf) is ready.";
    const e = await engine(() => said);
    e.files.hold = () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    };
    const task = await e.run();
    expect(shown(task)).toEqual([["bot", said]]);
    expect(task.turns).toMatchObject([{ status: "finished", failureMessage: null }]);
  });

  it.each([true, false])(
    "#5906: on a disk too full for the reply as well, what is said of its file is what is so once it is written (room then: %s)",
    async (room) => {
      const said = "[The essay](drafts/essay.pdf) is ready.";
      const e = await engine(() => said);
      const hold = e.files.hold.bind(e.files);
      let copies = false;
      e.files.hold = (bytes) => {
        if (!copies) throw NO_ROOM();
        return hold(bytes);
      };
      const disk = fullDisk(e, ({ payload }) => payload.whole === true);
      const done = e.run();
      await disk.refusedOnce();
      const waiting = e.record.snapshot(e.taskId).messages;
      expect(waiting.map(({ role }) => role)).not.toContain("system");
      copies = room;
      disk.makeRoom();
      const task = await done;
      const line =
        "essay.pdf couldn't be saved, because there isn't enough space. " +
        "Free up some space, then ask for it again.";
      const [reply, ...below] = shown(task);
      expect(below).toEqual([room ? ["bot", "essay.pdf"] : ["system", line]]);
      if (room) expect(reply![1]).toContain("](clawtrate://file/");
      else expect(reply![1]).toBe(said);
      expect(task.turns).toHaveLength(1);
    },
  );

  it("hands each once and points the link at it; one already handed is that one, with no second card", async () => {
    const outside = join(tempDir("outside-"), "notes.txt");
    writeFileSync(outside, "not Ada's");
    const e = await engine(
      (folder) =>
        `[The before and after](<${join(folder, "drafts", "essay.pdf")}>) · ` +
        `[The Word file](<${join(folder, "drafts", "essay.docx")}>) · ` +
        `[Again](drafts/essay.docx "the same file") · ` +
        `[Elsewhere](<${outside}>) · [Gone](drafts/missing.pdf) · [Site](https://example.com/a.pdf)`,
    );
    const pdf = e.handPdf();
    const { messages } = await e.run();
    // The PDF card from before, the person's message, the reply, and one new card: the Word file.
    expect(messages.map((message) => [message.role, message.file?.name ?? null])).toEqual([
      ["bot", "essay.pdf"],
      ["person", null],
      ["bot", null],
      ["bot", "essay.docx"],
    ]);
    const docx = messages[3]?.file;
    expect(docx).toMatchObject({ type: "application/octet-stream", size: DOCX.byteLength });
    const { engineId } = e.record;
    expect(messages[2]?.text).toBe(
      `[The before and after](${link(engineId, e.taskId, pdf)}) · ` +
        `[The Word file](${link(engineId, e.taskId, docx?.id)}) · ` +
        `[Again](${link(engineId, e.taskId, docx?.id)} "the same file") · ` +
        `[Elsewhere](<${outside}>) · [Gone](drafts/missing.pdf) · [Site](https://example.com/a.pdf)`,
    );
    expect(messages[2]?.status).toBe("whole");
  });

  it("marks a changed file as an update of the same path and leaves the original intact", async () => {
    const e = await engine((folder) => {
      writeFileSync(join(folder, "drafts", "essay.pdf"), "%PDF-1.7 revised");
      writeFileSync(join(folder, "essay.pdf"), "%PDF-1.7 unrelated");
      return "[Revision](drafts/essay.pdf) · [Another](essay.pdf)";
    });
    const original = e.handPdf();
    const { messages } = await e.run();
    const files = messages.flatMap((message) => message.file ?? []);
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({ id: original, size: PDF.byteLength });
    expect(files[0]).not.toHaveProperty("updates");
    expect(files[1]).toMatchObject({ updates: original });
    expect(files[2]).not.toHaveProperty("updates");
    expect(messages[2]?.text).toContain(link(e.record.engineId, e.taskId, files[1]?.id));
  });

  it("remembers a path whose first link reused another file's delivery", async () => {
    const e = await engine(() => "[Copy](drafts/copy.pdf)");
    const original = e.handPdf();
    const copy = join(e.folder, "drafts", "copy.pdf");
    writeFileSync(copy, PDF);
    const first = await e.run();
    const originalFiles = first.messages.flatMap((message) => message.file ?? []);
    expect(originalFiles).toHaveLength(1);
    expect(originalFiles[0]).not.toHaveProperty("paths");
    expect(first.messages.at(-1)?.text).toContain(link(e.record.engineId, e.taskId, original));
    writeFileSync(copy, "%PDF-1.7 revised copy");
    const second = await e.run();
    const files = second.messages.flatMap((message) => message.file ?? []);
    expect(files).toHaveLength(2);
    expect(files[0]).toEqual(originalFiles[0]);
    expect(files[1]).toMatchObject({ name: "copy.pdf", updates: original });
  });

  it("hands nothing past the hand-off's limit, through a link, or outside the folder", async () => {
    const e = await engine((folder) => {
      const big = openSync(join(folder, "drafts", "big.pdf"), "w");
      ftruncateSync(big, MAX_SENT_FILE_BYTES + 1);
      closeSync(big);
      return "[Big](drafts/big.pdf) · [Up](../bo/SOUL.md) · [Home](~/essay.pdf)";
    });
    const { messages } = await e.run();
    expect(messages.map((message) => message.role)).toEqual(["person", "bot"]);
    expect(messages[1]?.text).toBe(
      "[Big](drafts/big.pdf) · [Up](../bo/SOUL.md) · [Home](~/essay.pdf)",
    );
  });

  it(`hands at most ${MAX_LINKED_FILES} files a reply`, async () => {
    const e = await engine((folder) => {
      const names = Array.from({ length: MAX_LINKED_FILES + 2 }, (_, i) => `note-${i}.txt`);
      for (const name of names) writeFileSync(join(folder, "drafts", name), name);
      return names.map((name) => `[${name}](drafts/${name})`).join(" ");
    });
    const { messages } = await e.run();
    expect(messages.filter((message) => message.file !== null)).toHaveLength(MAX_LINKED_FILES);
  });
});

describe("a bot's instructions", () => {
  it("say to hand a file it made, and never to write its path", () => {
    expect(TOOLS_RULES).toContain("A file you made for the person is handed with send_file");
    expect(TOOLS_RULES).toContain("never write its path in a reply");
  });
});

describe("a link's path inside the bot's folder", () => {
  const folder = "/bots/ada";
  it("takes the folder's own paths, plain, absolute or as a file address, and nothing else", () => {
    expect(insideBot("drafts/essay.pdf", folder, folder)).toBe("drafts/essay.pdf");
    expect(insideBot("./drafts/essay.pdf", folder, folder)).toBe("drafts/essay.pdf");
    expect(insideBot("/bots/ada/drafts/the%20essay.pdf", folder, folder)).toBe(
      "drafts/the essay.pdf",
    );
    expect(insideBot("file:///bots/ada/drafts/essay.pdf", folder, folder)).toBe("drafts/essay.pdf");
    expect(insideBot("/private/bots/ada/a.pdf", folder, "/private/bots/ada")).toBe("a.pdf");
    expect(insideBot("sandbox:/out/report.docx", folder, folder)).toBe("out/report.docx");
    for (const href of [
      "/bots/bo/a.pdf",
      "/bots/ada",
      "sandbox:/../bo/a.pdf",
      "https://example.com/a.pdf",
      "mailto:ada@example.com",
      "#top",
      "~/a.pdf",
    ])
      expect(insideBot(href, folder, folder)).toBeUndefined();
  });
});
