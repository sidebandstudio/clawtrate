import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
} from "../src/index.ts";
import { testRecord } from "./helpers.ts";
import { manualClock, serve } from "./socket.ts";

/** One scripted turn through the tool server, with a bot and a file store of its own. */
async function engine() {
  const record = testRecord();
  const home = tempDir("tool-paths-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const clock = manualClock();
  clock.advance(10_000);
  const tools = createToolEndpoint({ record, botsRoot, home, clock });
  onTestFinished(() => tools.close());
  const steps: ScriptStep[] = [];
  const agent = new ScriptedAgent({ turns: [steps] });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot, rules: "" }),
    live: new Live(),
    clock,
    tools,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, botsRoot), ...runner.handlers },
    now: clock.now,
  });
  await serve(record, { tools, clock });
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  await worker.drain();
  const folder = join(botsRoot, "ada");
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const run = async (calls: { tool: string; input: Record<string, string> }[]) => {
    for (const call of calls) steps.push({ type: "tool", id: String(steps.length), ...call });
    steps.push({ type: "say", pieces: ["Done."] });
    commit("message.send", { taskId, text: "Prepare the files." });
    await worker.drain();
    return record.snapshot(taskId);
  };
  const read = (fileId: string) => tools.readers()["task.file"]!({ taskId, fileId });
  return { folder, taskId, commit, run, read };
}

it("#2112: sends a file, publishes a page and sets a picture from native paths in nested folders", async () => {
  const { folder, taskId, commit, run, read } = await engine();
  const out = join(folder, "out", "drafts");
  mkdirSync(out, { recursive: true });
  const pdf = Buffer.from("%PDF-1.7 résumé");
  const html = Buffer.from("<html><body>Résumé</body></html>");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1]);
  writeFileSync(join(out, "résumé 2.pdf"), pdf);
  writeFileSync(join(out, "index.html"), html);
  writeFileSync(join(out, "me.png"), png);
  const { items, messages } = await run([
    { tool: "send_file", input: { path: join("out", "drafts", "résumé 2.pdf") } },
    { tool: "render_page", input: { title: "Study", path: "out/drafts" + sep + "index.html" } },
    { tool: "set_bot_picture", input: { file: join("out", "drafts", "me.png") } },
  ]);
  expect(items.map(({ status, detail }) => detail ?? status)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
  const files = messages.flatMap((message) => message.file ?? []);
  expect(files.map((file) => file.name)).toEqual(["résumé 2.pdf", "Study.html"]);
  expect(read(files[0]!.id)).toMatchObject({
    value: { bytes: pdf.toString("base64"), done: true },
  });
  expect(read(files[1]!.id)).toMatchObject({
    value: { bytes: html.toString("base64"), done: true },
  });
  expect(readFileSync(join(folder, "picture.png"))).toEqual(png);

  // Linking the slash spelling is a no-op only if the delivery recorded that path.
  const link = commit("file.link", {
    taskId,
    fileId: files[0]!.id,
    path: "out/drafts/résumé 2.pdf",
  });
  expect(link).toMatchObject({ receipt: { status: "accepted" }, events: [] });
});

it("#2112: rejects unsafe tool paths before resolving them and refuses linked folders and files", async () => {
  const { folder, run } = await engine();
  const out = join(folder, "out");
  mkdirSync(out);
  const outside = tempDir("outside-");
  writeFileSync(join(out, "index.html"), "<html>Inside</html>");
  writeFileSync(join(outside, "index.html"), "<html>Outside</html>");
  symlinkSync(outside, join(out, "linked"), "junction");
  linkSync(join(outside, "index.html"), join(out, "hard.html"));

  const invalid = [
    join(out, "index.html"),
    "/out/index.html",
    "\\out\\index.html",
    "\\\\host.invalid\\share\\index.html",
    "Q:out\\index.html",
    "out\\index.html:stream",
    "out\\..\\out/index.html",
    "out/../out/index.html",
    "out\\\\index.html",
    "out\\NUL.html",
    "out\\COM1\\index.html",
    ...(sep === "/" ? ["out\\index.html"] : []),
  ];
  const { items, messages } = await run([
    ...invalid.map((path) => ({ tool: "send_file", input: { path } })),
    { tool: "render_page", input: { title: "Study", path: join("out", "linked", "index.html") } },
    { tool: "set_bot_picture", input: { file: join("out", "hard.html") } },
  ]);
  expect(items.map((item) => item.status)).toEqual(items.map(() => "failed"));
  expect(items.map((item) => item.detail)).toEqual([
    ...invalid.map(() => "Not a path inside the bot's folder."),
    "A folder in the way is not a folder.",
    "Not a plain file.",
  ]);
  expect(messages.some((message) => message.file)).toBe(false);
});
