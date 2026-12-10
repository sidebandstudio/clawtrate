import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { Recording } from "../../src/index.ts";
import { notificationEffect } from "../../src/codex/notifications.ts";
import { ownSettingsRefusal } from "../../src/codex/requests.ts";
import { newTurn } from "../../src/codex/turn.ts";
import { OWN_SETTINGS_REFUSAL, OwnSettings } from "../../src/settings-files.ts";
import { loadRecording } from "../recordings.ts";
import { closed, ended, playCodex, recordedText } from "./replay.ts";

const turn = (text: string) => ({ turnId: "turn-1", text, files: [] });

/** A bot's folder with its `bot.json`. */
function botFolder(): string {
  const folder = join(tempDir("codex-own-settings-"), "bot");
  mkdirSync(folder);
  writeFileSync(join(folder, "bot.json"), "{}");
  return folder;
}

/**
 * A recording played in `folder`: each text of `swaps` changed in every frame, the recorded
 * folder to `folder` last, and the answer to Codex's request for approval `decision`.
 */
function retargeted(
  name: string,
  folder: string,
  swaps: readonly (readonly [string, string])[],
  decision: string,
): Recording {
  const recording = loadRecording(`${name}/codex_transcript.ndjson`);
  const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
  const entries = recording.entries.map((entry) => {
    if (entry.type === "runtime_exit") return entry;
    let text = JSON.stringify(entry.frame);
    for (const [from, to] of [...swaps, ["<workspace>", folder] as const]) {
      text = text.replaceAll(inJson(from), inJson(to));
    }
    const frame = JSON.parse(text) as { method?: string; result?: unknown };
    const answer = entry.type === "expect_outbound" && entry.label?.endsWith("/requestApproval");
    return { ...entry, frame: answer ? { ...frame, result: { decision } } : frame };
  });
  return { ...recording, entries };
}

describe("in ask, the Codex adapter", () => {
  it("declines a file change to the bot's own settings file without a request", async () => {
    const folder = botFolder();
    const recording = retargeted(
      "file_change_declined",
      folder,
      [["<workspace>/notes.txt", "<workspace>/bot.json"]],
      "decline",
    );
    const play = playCodex(recording);
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
    expect(readFileSync(join(folder, "bot.json"), "utf8")).toBe("{}");
  });

  it("declines a command that names one without a request", async () => {
    const folder = botFolder();
    const recording = retargeted(
      "tool_call_read_only_on_request",
      folder,
      [[".codex-probe-write-action.txt", ".mcp.json"]],
      "decline",
    );
    const play = playCodex(recording);
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
  });

  it("still asks for a change to another file of the folder", async () => {
    const folder = botFolder();
    const play = playCodex(retargeted("file_change_declined", folder, [], "decline"));
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const request = await play.events.until((event) => event.type === "request");
    await session.respond({
      requestId: (request as { id: string }).id,
      answer: { optionId: "decline" },
    });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    await play.events.until(closed);
    play.player.finish();
  });

  it("tells the older requests why", () => {
    const folder = botFolder();
    const none = () => undefined;
    const own = new OwnSettings(folder);
    const denied = { decision: { denied: { rejection: OWN_SETTINGS_REFUSAL } } };
    const patch = (fileChanges: Record<string, unknown>) =>
      ownSettingsRefusal("applyPatchApproval", { fileChanges }, own, folder, none);
    const moved = { type: "update", unified_diff: "", move_path: join(folder, ".mcp.json") };
    expect(patch({ [join(folder, "draft.json")]: moved })).toEqual(denied);
    expect(patch({ [join(folder, "bot.json")]: { type: "delete", content: "" } })).toEqual(denied);
    expect(patch({ [join(folder, "notes.txt")]: { type: "add", content: "" } })).toBeUndefined();
    const exec = (command: string[]) =>
      ownSettingsRefusal("execCommandApproval", { command, cwd: folder }, own, folder, none);
    expect(exec(["bash", "-lc", "rm -rf ./.claude"])).toEqual(denied);
    expect(exec(["bash", "-lc", "ls"])).toBeUndefined();
  });

  it("keeps a change's paths when its item is seen before the turn's id is known", () => {
    const folder = botFolder();
    const turnState = newTurn("turn-1");
    const item = {
      type: "fileChange",
      id: "patch-1",
      changes: [{ path: join(folder, "bot.json"), kind: { type: "add" }, diff: "{}" }],
      status: "inProgress",
    };
    notificationEffect(
      "item/started",
      { threadId: "thread-1", turnId: "codex-turn", item },
      { threadId: "thread-1", turn: turnState, endedTurns: new Set(), hide: (text) => text },
    );
    expect(turnState.codexId).toBeNull();
    expect(turnState.changes.get("patch-1")).toEqual([join(folder, "bot.json")]);
    const refused = ownSettingsRefusal(
      "item/fileChange/requestApproval",
      { itemId: "patch-1" },
      new OwnSettings(folder),
      folder,
      (id) => turnState.changes.get(id),
    );
    expect(refused).toEqual({ decision: "decline" });
  });
});
