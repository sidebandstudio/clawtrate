// The files added to a message in the app's window (`waiting-files.ts`): held with no time limit,
// sent to a real engine as they were added, and gone with the page that added them.
import { ScriptedAgent } from "@clawtrate/agents";
import type { AttachmentStore } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { answerWaitingFiles } from "../src/host/waiting-files.ts";
import { windowRecovery } from "../src/host/window-recovery.ts";

afterEach(() => vi.restoreAllMocks());

/** The files the desktop app's own runtime holds for its window. */
async function windowFiles(): Promise<AttachmentStore> {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: {
      home: join(tempDir("waiting-files-"), "home"),
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
    },
  });
  onTestFinished(() => runtime.stop());
  return runtime.policy.attachments!;
}
const add = (files: AttachmentStore, name: string, type: string, bytes: Buffer, page = 1) =>
  files.add(
    { fileName: name, mimeType: type },
    bytes.byteLength,
    () => bytes.toString("base64"),
    "this-mac",
    page,
  ).id;
/** The clock of the app, `ms` from now. */
function later(ms: number) {
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => now() + ms);
}
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const NOTES = Buffer.from("Water the roses on Tuesday.\n");

describe("the files a message waits with in the app's window", () => {
  it.each([
    ["16 minutes", 16 * 60_000],
    ["a day and more", 26 * 60 * 60_000],
  ])("#6052: %s after they were added, Send takes them as they were", async (_, ms) => {
    const files = await windowFiles();
    const { address } = await engine([[{ type: "say", pieces: ["Got it."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const session = createEngineSession(me.client, { attachments: files });
    onTestFinished(() => session.dispose());
    const { key } = await session.apply({ type: "newTask", botId, label: null });
    await session.apply({ type: "openSession", key });
    const attachmentIds = [
      add(files, "image.png", "image/png", PNG),
      add(files, "notes.txt", "text/plain", NOTES),
    ];
    later(ms);
    const send = { type: "sendMessage", key, text: "Both", mode: "auto", attachmentIds } as const;
    const { messageId } = await session.apply(send);
    await until(me.client, ({ transcripts }) =>
      transcripts[key]?.items.find((item) => item.attachments),
    );
    const sent = me.client.record(key)!.messages.find((each) => each.id === messageId)!.files;
    const bytes = await Promise.all(
      sent.map(async ({ id }) => {
        const read = await me.client.read("task.file", { taskId: key, fileId: id, offset: 0 });
        return Buffer.from((read as { bytes: string }).bytes, "base64");
      }),
    );
    expect(bytes).toEqual([PNG, NOTES]);
    // Sent, they wait no more.
    expect(files.missing(attachmentIds)).toEqual(attachmentIds);
  });

  it.each(["did-navigate", "render-process-gone", "destroyed"])(
    "#6052: they go with their page (%s), and those of the page after it stay",
    async (event) => {
      const files = await windowFiles();
      const contents = new EventEmitter();
      // As the window's session is made, once for each page.
      windowRecovery(contents, () => files.releasePage(1));
      const [mine, other] = [
        add(files, "notes.txt", "text/plain", NOTES),
        add(files, "notes.txt", "text/plain", NOTES, 2),
      ];
      contents.emit("did-navigate-in-page");
      expect(files.missing([mine, other])).toEqual([]);
      contents.emit(event);
      expect(files.missing([mine, other])).toEqual([mine]);
      const next = add(files, "notes.txt", "text/plain", NOTES);
      contents.emit("destroyed");
      expect(files.missing([next])).toEqual([]);
    },
  );

  it("#6052: are kept and let go whichever computer is in use, and nothing else is answered so", async () => {
    const files = await windowFiles();
    const id = add(files, "notes.txt", "text/plain", NOTES);
    const elsewhere = (ids: readonly string[]) => !files.belongTo(ids, "another-computer");
    const here = (ids: readonly string[]) => !files.belongTo(ids, "this-mac");
    const kept = { type: "keepAttachments", attachmentIds: [id, "lost"] } as const;
    expect(answerWaitingFiles(kept, files, elsewhere)).toEqual({ answer: ["lost"] });
    // Of the computer in use, the session lets them go, with what its engine has of them.
    const release = { type: "releaseAttachments", attachmentIds: [id] } as const;
    expect(answerWaitingFiles(release, files, here)).toBeUndefined();
    expect(files.missing([id])).toEqual([]);
    expect(answerWaitingFiles(release, files, elsewhere)).toEqual({ answer: undefined });
    expect(files.missing([id])).toEqual([id]);
    expect(answerWaitingFiles({ type: "retry" }, files, elsewhere)).toBeUndefined();
  });
});
