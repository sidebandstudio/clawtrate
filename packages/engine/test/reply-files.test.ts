// A bot's whole reply that links files by their path in its own folder: the engine hands each file
// once, the link points at it in the task, a file the bot already handed is that one, and a path
// it can't hand stays as written. Every name and text is invented.
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeFileSync, ftruncateSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  Live,
  TOOLS_RULES,
} from "../src/index.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createReplyFiles, insideBot, MAX_LINKED_FILES } from "../src/tools/reply-files.ts";
import { MAX_SENT_FILE_BYTES } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const PDF = Buffer.from("%PDF-1.7 the essay, before and after");
const DOCX = Buffer.from("PK the essay in Word");

/** Ada's engine: her folder, the file store, and a runner whose turn says `reply`. */
async function engine(reply: (folder: string) => string) {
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
    pieces[0] = reply(folder);
    commit("message.send", { taskId, text: "Show me the before and after" });
    await worker.drain();
    return record.snapshot(taskId);
  };
  return { record, folder, taskId, handPdf, run };
}

const link = (engineId: string, taskId: string, fileId: string | undefined) =>
  `clawtrate://file/${engineId}/${taskId}/${fileId}`;

describe("files a bot's reply links in its own folder", () => {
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

  it("#2111: hands the exact file named by a file URL and follows a local path with native separators", async () => {
    const name = "résumé final#2.pdf";
    const e = await engine((folder) => {
      const file = join(folder, "drafts", name);
      writeFileSync(file, PDF);
      writeFileSync(join(folder, "drafts", "résumé final"), "a different file");
      return `[PDF](${pathToFileURL(file).href}?download=1#page=2) [Word](.${sep}drafts/essay.docx)`;
    });
    const { messages } = await e.run();
    const files = messages.flatMap((message) => message.file ?? []);
    expect(files.map((file) => file.name)).toEqual([name, "essay.docx"]);
    expect(messages[1]?.text).toBe(
      `[PDF](${link(e.record.engineId, e.taskId, files[0]?.id)}) ` +
        `[Word](${link(e.record.engineId, e.taskId, files[1]?.id)})`,
    );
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
  const folder = resolve("/bots/ada");
  it.runIf(process.platform === "win32")(
    "#2111: Windows reply links accept mixed separators and drive case only within the bot's folder",
    () => {
      const root = "C:\\Bot Files\\Équipe\\ada";
      const local = (href: string) => insideBot(href, root, root);
      expect(local(".\\drafts/essay.pdf")).toBe("drafts/essay.pdf");
      expect(local("c:/Bot Files\\équipe/ADA\\drafts/Résumé final.pdf")).toBe(
        "drafts/Résumé final.pdf",
      );
      expect(local("file:///C:/Bot%20Files/%C3%89quipe/ada/drafts/essay.pdf")).toBe(
        "drafts/essay.pdf",
      );
      for (const href of [
        "C:\\Bot Files\\Équipe\\adam\\drafts\\essay.pdf",
        "D:/Bot Files/Équipe/ada/drafts/essay.pdf",
        "C:drafts\\essay.pdf",
        ".\\D:\\outside\\essay.pdf",
        ".\\D:drafts\\essay.pdf",
        ".\\//elsewhere/share/essay.pdf",
        ".\\..\\bo/drafts/essay.pdf",
        "file:///C:/Bot%20Files/%C3%89quipe/ada/%2e%2e/bo/drafts/essay.pdf",
        "file:///C:/Bot%20Files/%C3%89quipe/ada/drafts%5Cessay.pdf",
        "file://elsewhere/share/ada/drafts/essay.pdf",
        "file:///bots/ada/drafts/essay.pdf",
      ])
        expect(local(href), href).toBeUndefined();
    },
  );

  it("takes the folder's own paths, plain, absolute or as a file address, and nothing else", () => {
    expect(insideBot("drafts/essay.pdf", folder, folder)).toBe("drafts/essay.pdf");
    expect(insideBot("./drafts/essay.pdf", folder, folder)).toBe("drafts/essay.pdf");
    expect(insideBot("/bots/ada/drafts/the%20essay.pdf", folder, folder)).toBe(
      "drafts/the essay.pdf",
    );
    const address = pathToFileURL(join(folder, "drafts", "essay.pdf"));
    expect(insideBot(address.href, folder, folder)).toBe("drafts/essay.pdf");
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
