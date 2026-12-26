import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { Recording, RecordingEntry } from "../../src/index.ts";
import { notificationEffect } from "../../src/codex/notifications.ts";
import { describeAsk, ownSettingsRefusal } from "../../src/codex/requests.ts";
import { newTurn } from "../../src/codex/turn.ts";
import {
  COMMAND_MAX_CHARS,
  OWN_SETTINGS_REFUSAL,
  WORK_SETTINGS_REFUSAL,
  OwnSettings,
} from "../../src/settings-files.ts";
import { CODEX, codexFolder, twoSpellings } from "../codex-folder.ts";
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
 * folder to `folder` last, and the answer to Codex's request for approval `result` (a decision, or
 * a whole result). `request`, when given, is the request Codex sends in place of the recorded one.
 */
function retargeted(
  name: string,
  folder: string,
  swaps: readonly (readonly [string, string])[],
  result: unknown,
  request?: { readonly method: string; readonly params: Record<string, unknown> },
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
    const asking = entry.label?.endsWith("/requestApproval") === true;
    if (asking && entry.type === "expect_outbound") {
      const answer = typeof result === "string" ? { decision: result } : result;
      return { ...entry, frame: { ...frame, result: answer } };
    }
    if (asking && request !== undefined) return { ...entry, frame: { ...frame, ...request } };
    return { ...entry, frame };
  });
  return { ...recording, entries };
}

/** What the agent says once its command was declined, in place of the recording's reply. */
const NOT_WRITTEN = "The command was declined, so nothing was written.";

/**
 * A recording of a command that was allowed, as it goes on when it is declined: the command ends
 * declined, and the reply after it is `NOT_WRITTEN`.
 */
function afterDecline(recording: Recording): Recording {
  type Item = { id?: string; type?: string; phase?: string; text?: string };
  type Params = { item?: Item; itemId?: string; turn?: { items?: Item[] } };
  const frames = recording.entries.map((entry) =>
    entry.type === "runtime_exit" ? {} : (entry.frame as { method?: string; params?: Params }),
  );
  const reply = frames.find(({ params }) => params?.item?.phase === "final_answer")?.params?.item
    ?.id;
  const declined = (item: Item): Item => {
    if (item.id === reply && item.text) return { ...item, text: NOT_WRITTEN };
    return item.type === "commandExecution"
      ? { ...item, ...{ status: "declined", exitCode: null } }
      : item;
  };
  const entries = recording.entries.flatMap<RecordingEntry>((entry) => {
    if (entry.type !== "emit_inbound") return [entry];
    const frame = entry.frame as { method?: string; params?: Params };
    const { item, itemId, turn: whole } = frame.params ?? {};
    if (frame.method === "item/agentMessage/delta" && itemId === reply) return [];
    const params = {
      ...frame.params,
      ...(frame.method === "item/completed" && item ? { item: declined(item) } : {}),
      ...(whole?.items ? { turn: { ...whole, items: whole.items.map(declined) } } : {}),
    };
    return [frame.params ? { ...entry, frame: { ...frame, params } } : entry];
  });
  return { ...recording, entries };
}

describe("in ask, the Codex adapter", () => {
  it("#4484: only the working computer declines a command too long to check locally", () => {
    const folder = botFolder();
    const work = new OwnSettings(folder, undefined, [join(folder, "..", "work.json")]);
    const command = "x".repeat(COMMAND_MAX_CHARS + 1);
    const refusal = (own: OwnSettings) =>
      ownSettingsRefusal(
        "item/commandExecution/requestApproval",
        { command, cwd: join(folder, "..") },
        own,
        folder,
        () => undefined,
      );
    expect(refusal(work)).toEqual({ decision: "decline" });
    expect(refusal(new OwnSettings(folder))).toBeUndefined();
  });

  it("#4484: declines a change to the working computer's settings before sending any request", async () => {
    const folder = botFolder();
    const file = join(folder, "..", "work.json");
    const play = playCodex(
      retargeted("file_change_declined", folder, [["<workspace>/notes.txt", file]], "decline"),
    );
    const session = await play.open({
      cwd: folder,
      permissionMode: "ask",
      workSettings: new OwnSettings(folder, undefined, [file]),
    });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
  });

  it("#4484: rechecks the original destination when the home approves a move", async () => {
    const folder = botFolder();
    const file = join(folder, "..", "work.json");
    const destination = join(folder, "copy.json");
    writeFileSync(file, "{}");
    const play = playCodex(
      retargeted(
        "file_change_declined",
        folder,
        [],
        { decision: { denied: { rejection: WORK_SETTINGS_REFUSAL } } },
        {
          method: "applyPatchApproval",
          params: {
            conversationId: "t",
            callId: "move",
            fileChanges: {
              "source.json": { type: "update", unified_diff: "", move_path: destination },
            },
          },
        },
      ),
    );
    const session = await play.open({
      cwd: folder,
      permissionMode: "ask",
      workSettings: new OwnSettings(folder, undefined, [file]),
    });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const request = await play.events.until((event) => event.type === "request");
    if (request.type !== "request") throw new Error("Expected a move request.");
    symlinkSync(file, destination);
    await session.respond({ requestId: request.id, answer: { optionId: "approved" } });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    await play.events.until(closed);
    play.player.finish();
  });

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

  it.each([
    ["", ".mcp.json"],
    [" from the user's home", "$HOME/bot/.mcp.json"],
  ])("declines a command that names one%s without a request", async (_, path) => {
    const folder = botFolder();
    const recording = afterDecline(
      retargeted(
        "tool_call_read_only_on_request",
        folder,
        [[".codex-probe-write-action.txt", path]],
        "decline",
      ),
    );
    const play = playCodex(recording);
    const env = { HOME: dirname(folder), USERPROFILE: dirname(folder) };
    const session = await play.open({ cwd: folder, permissionMode: "ask", env });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    const last = play.events.of("message").at(-1);
    expect(last).toMatchObject({ text: NOT_WRITTEN, streaming: false });
    expect(JSON.stringify(play.events.list)).not.toContain("Created or overwrote");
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

  /** A request for more access to write `write`, in the recorded turn. */
  const permissions = (folder: string, write: readonly string[]) => ({
    method: "item/permissions/requestApproval",
    params: {
      threadId: "019a0000-0000-7000-8000-000000000001",
      turnId: "019a0000-0000-7000-8000-0000000000a1",
      itemId: "perm-1",
      environmentId: null,
      startedAtMs: 1790300000200,
      cwd: folder,
      reason: "Save the notes.",
      permissions: { network: null, fileSystem: { read: null, write } },
    },
  });

  it("grants no access that would reach the bot's settings, and shows no request for it", async () => {
    for (const reach of [(folder: string) => folder, (folder: string) => join(folder, "..")]) {
      const folder = botFolder();
      const play = playCodex(
        retargeted(
          "file_change_declined",
          folder,
          [],
          { permissions: {}, scope: "turn" },
          permissions(folder, [reach(folder)]),
        ),
      );
      const session = await play.open({ cwd: folder, permissionMode: "ask" });
      await session.startTurn(turn(recordedText(play.recording, "turn/start")));
      expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
      expect(play.events.of("request")).toEqual([]);
      await play.events.until(closed);
      play.player.finish();
    }
  });

  it("asks as before for access elsewhere, naming the paths on the request", async () => {
    const folder = botFolder();
    const elsewhere = join(folder, "..", "..", "reports");
    const asked = permissions(folder, [elsewhere]);
    const play = playCodex(
      retargeted(
        "file_change_declined",
        folder,
        [],
        { permissions: asked.params.permissions, scope: "session" },
        asked,
      ),
    );
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const request = await play.events.until((event) => event.type === "request");
    expect(request).toMatchObject({
      prompt: `Save the notes.\nWrite: ${elsewhere}`,
      options: [{ id: "accept" }, { id: "acceptForSession" }, { id: "decline" }],
    });
    await session.respond({
      requestId: (request as { id: string }).id,
      answer: { optionId: "acceptForSession" },
    });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    await play.events.until(closed);
    play.player.finish();
  });

  it("allows a change carrying a root that reaches the bot's settings only once", () => {
    const folder = botFolder();
    const own = new OwnSettings(folder);
    const change = (grantRoot: string | null) =>
      describeAsk(
        "item/fileChange/requestApproval",
        { threadId: "t", turnId: "u", itemId: "patch-1", startedAtMs: 0, reason: null, grantRoot },
        own,
      )!.parts[0]!.options.map((option) => option.id);
    expect(change(folder)).toEqual(["accept", "decline", "cancel"]);
    expect(change(join(folder, ".claude"))).toEqual(["accept", "decline", "cancel"]);
    expect(change(join(folder, "notes"))).toEqual([
      "accept",
      "acceptForSession",
      "decline",
      "cancel",
    ]);
    expect(change(null)).toEqual(["accept", "acceptForSession", "decline", "cancel"]);
    const legacy = describeAsk(
      "applyPatchApproval",
      { conversationId: "t", callId: "c", fileChanges: {}, reason: null, grantRoot: folder },
      own,
    )!.parts[0]!.options.map((option) => option.id);
    expect(legacy).toEqual(["approved", "denied", "abort"]);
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

describe("a bot that asks first can't change its own settings files, whichever agent it runs on", () => {
  const declined = { decision: "decline" };
  const denied = { decision: { denied: { rejection: OWN_SETTINGS_REFUSAL } } };

  it("on Codex, a file change in .codex or to the folder itself is declined without a request; the rest is not", () => {
    const at = codexFolder();
    const own = new OwnSettings(at.folder);
    const change = (path: string) =>
      ownSettingsRefusal(
        "item/fileChange/requestApproval",
        { itemId: "patch-1" },
        own,
        at.folder,
        () => [path],
      );
    for (const path of at.refusedPaths) expect(change(path), path).toEqual(declined);
    for (const path of at.allowedPaths) expect(change(path), path).toBeUndefined();
    // The older request, a file moved into it, with the reason.
    const moved = {
      type: "update",
      unified_diff: "",
      move_path: join(at.folder, ".codex", "config.toml"),
    };
    const patch = { fileChanges: { [join(at.folder, "draft.toml")]: moved } };
    expect(ownSettingsRefusal("applyPatchApproval", patch, own, at.folder, () => [])).toEqual(
      denied,
    );
    // A root in it is allowed once only.
    const root = describeAsk(
      "item/fileChange/requestApproval",
      {
        threadId: "t",
        turnId: "u",
        itemId: "patch-1",
        startedAtMs: 0,
        reason: null,
        grantRoot: join(at.folder, ".codex", "rules"),
      },
      own,
    )!.parts[0]!.options.map((option) => option.id);
    expect(root).toEqual(["accept", "decline", "cancel"]);
    // Access to write in it is not granted; access to read it is asked as before.
    const access = (fileSystem: { read: string[] | null; write: string[] | null }) =>
      ownSettingsRefusal(
        "item/permissions/requestApproval",
        { cwd: at.folder, permissions: { network: null, fileSystem } },
        own,
        at.folder,
        () => undefined,
      );
    const codex = join(at.folder, ".codex");
    expect(access({ read: null, write: [join(codex, "rules")] })).toEqual({
      permissions: {},
      scope: "turn",
    });
    expect(access({ read: [codex], write: null })).toBeUndefined();
  });

  it("on Codex, a command naming .codex or anything in it is declined without a request; the rest is not", () => {
    const at = codexFolder();
    const own = new OwnSettings(at.folder);
    const run = (command: string, cwd: string) =>
      ownSettingsRefusal(
        "item/commandExecution/requestApproval",
        { command, cwd },
        own,
        at.folder,
        () => undefined,
      );
    for (const [command, cwd] of at.refusedCommands) {
      expect(run(command, cwd), `${command} (in ${cwd})`).toEqual(declined);
    }
    for (const [command, cwd] of at.allowedCommands) {
      expect(run(command, cwd), `${command} (in ${cwd})`).toBeUndefined();
    }
    const older = ownSettingsRefusal(
      "execCommandApproval",
      { command: ["bash", "-lc", "mv elsewhere .codex"], cwd: at.folder },
      own,
      at.folder,
      () => undefined,
    );
    expect(older).toEqual(denied);
  });

  it("on Codex, a change, a patch, a command and a grant go by the file system's id of the folder as well as by its name", () => {
    const at = codexFolder();
    const root = dirname(at.folder);
    const second = join(parse(root).root, "second-name");
    const own = new OwnSettings(at.folder, twoSpellings(root, second));
    const refusal = (method: string, params: unknown, changed: string[] = []) =>
      ownSettingsRefusal(method, params, own, at.folder, () => changed);
    const answers = (path: string) => [
      refusal("item/fileChange/requestApproval", { itemId: "patch-1" }, [path]),
      refusal("applyPatchApproval", { fileChanges: { [path]: { type: "add", content: "" } } }),
      refusal("item/commandExecution/requestApproval", {
        command: `echo x > ${path}`,
        cwd: at.folder,
      }),
      refusal("item/permissions/requestApproval", {
        cwd: at.folder,
        permissions: { network: null, fileSystem: { read: null, write: [path] } },
      }),
    ];
    for (const parts of [[], ["config.toml"], ["a", "b", "c", "x.rules"]]) {
      const path = join(second, "bot", CODEX, ...parts);
      const refused = [declined, denied, declined, { permissions: {}, scope: "turn" }];
      expect(answers(path), path).toEqual(refused);
    }
    for (const path of [
      join(second, "bot", "notes", ".codex.md"),
      join(second, "other", CODEX, "config.toml"),
    ]) {
      expect(answers(path), path).toEqual([undefined, undefined, undefined, undefined]);
    }
  });

  it("on Codex, a session declines a file change in a folder of .codex not made yet, with no request", async () => {
    const folder = botFolder();
    const recording = retargeted(
      "file_change_declined",
      folder,
      [["<workspace>/notes.txt", `<workspace>/${CODEX}/rules/default.rules`]],
      "decline",
    );
    const play = playCodex(recording);
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
    expect(existsSync(join(folder, ".codex"))).toBe(false);
  });

  it("on Codex, a session declines a command that writes in .codex, with no request", async () => {
    const folder = botFolder();
    const recording = afterDecline(
      retargeted(
        "tool_call_read_only_on_request",
        folder,
        [[".codex-probe-write-action.txt", ".codex/config.toml"]],
        "decline",
      ),
    );
    const play = playCodex(recording);
    const session = await play.open({ cwd: folder, permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("request")).toEqual([]);
    const last = play.events.of("message").at(-1);
    expect(last).toMatchObject({ text: NOT_WRITTEN, streaming: false });
    expect(JSON.stringify(play.events.list)).not.toContain("Created or overwrote");
    await play.events.until(closed);
    play.player.finish();
  });
});
