// A person's no to what an ACP agent asks to do: its card is the one every other program's approval
// has, OpenCode hears the no with its reason, so its run goes on, and nothing refused ever runs.
// Scripted only: a made-up agent, and a made-up OpenCode with a port of its own.

import { spawn } from "node:child_process";
import { chmodSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RequestEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OpenAsks, permissionAsk } from "../../src/acp/asks.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const ONCE = { optionId: "once", name: "Allow once", kind: "allow_once" };
const REJECT = { optionId: "reject", name: "Reject", kind: "reject_once" };
const asks = (callId: string, options: readonly object[] = [ONCE, REJECT]) => ({
  sessionId: SESSION,
  toolCall: {
    ...{ toolCallId: callId, title: "bash", kind: "execute", status: "pending" },
    rawInput: { command: "ls beds" },
  },
  options,
});
const listed = (callID: string, more: object = {}) => ({
  ...{ id: `per_${callID}`, sessionID: SESSION, permission: "bash", patterns: ["ls beds"] },
  ...{ tool: { messageID: "m", callID }, ...more },
});
const LIST = "/permission?directory=%2Fwork";
const REPLY = "/permission/per_c1/reply?directory=%2Fwork";
const WORDS = {
  reply: "reject",
  message:
    "The person didn't allow this, so it wasn't done. Don't do the same thing another way. Go on without it, or tell the person what you need it for.",
};
const APPROVAL = [
  { id: "allow_once", label: "Allow once" },
  { id: "decline", label: "Don't allow" },
];
const NO = { requestId: "acp:1", answer: { optionId: "decline" } };
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
const CANCELLED = { outcome: { outcome: "cancelled" } };

/** A running turn of `agent`, and all its port was asked, which `port` answers. */
async function turn(
  port: (path: string, body?: object) => unknown = () => [listed("c1")],
  agent: AcpAgent = OPENCODE,
) {
  const acp = new ScriptedAcp();
  const asked: [string, object?][] = [];
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    start: () => acp.process,
    clock: new ManualClock(),
    askLocal: async (_, path, body) => {
      if (!path.startsWith("/permission")) return undefined;
      asked.push(body ? [path, body] : [path]);
      return port(path, body);
    },
  });
  const session = await adapter.openSession({
    ...{ cwd: "/work", instructions: "", env: {}, model: "local/small" },
  });
  onTestFinished(() => session.close());
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text: "go", files: [] });
  const prompt = await acp.next("session/prompt");
  return { acp, asked, session, heard, prompt };
}

it.each([
  ["OpenCode", OPENCODE, ["once", "always", "reject"]],
  ["Kiro", KIRO, ["accept", "always-accept", "reject"]],
  ["GitHub Copilot", COPILOT, ["allow_once", "allow_always", "reject_once"]],
  ["one with ids nobody knows", KIRO, ["7f", "80", "81"]],
] as const)(
  "#6832: %s's approval has the options every other program's has, and gets its own back",
  async (_, agent, [yes, always, no]) => {
    const options = [
      { optionId: yes, name: "Yes", kind: "allow_once" },
      { optionId: always, name: "Always", kind: "allow_always" },
      { optionId: no, name: "Nope", kind: "reject_once" },
    ];
    const { acp, session, heard } = await turn(() => [], agent);
    const allowed = acp.ask("session/request_permission", asks("c1", options), 1);
    const refused = acp.ask("session/request_permission", asks("c2", options), 2);
    await flush();
    expect(heard.of("request")).toMatchObject([
      { kind: "approval", options: APPROVAL },
      { kind: "approval", options: APPROVAL },
    ]);
    await session.respond({ requestId: "acp:1", answer: { optionId: "allow_once" } });
    expect((await allowed).result).toEqual(selected(yes));
    await session.respond({ requestId: "acp:2", answer: { optionId: "decline" } });
    expect((await refused).result).toEqual(selected(no));
  },
);

it("#6832: options that aren't one yes and one no stay the agent's own, and no other id answers", async () => {
  const { acp, asked, session, heard } = await turn();
  // Named as a no is here, and still a yes: only its kind says what it is.
  const here = { optionId: "decline", name: "Allow here", kind: "allow_once" };
  void acp.ask("session/request_permission", asks("c1", [ONCE, here, REJECT]), 1);
  await flush();
  expect(
    heard
      .of("request")
      .at(-1)!
      .options.map(({ id }) => id),
  ).toEqual(["once", "decline:choice", "reject"]);
  void acp.ask("session/request_permission", asks("c2"), 2);
  await flush();
  for (const optionId of ["once", "reject", "always", "constructor", "allow_always"])
    await expect(session.respond({ requestId: "acp:2", answer: { optionId } })).rejects.toThrow(
      "does not take that answer",
    );
  expect([1, 2].some((id) => acp.answered(id))).toBe(false);
  await session.respond({ requestId: "acp:1", answer: { optionId: "reject" } });
  expect(acp.sent.at(-1)).toMatchObject({ id: 1, result: selected("reject") });
  expect(asked.at(-1)).toEqual([REPLY, WORDS]);
});

const ALWAYS = { optionId: "always", name: "Always", kind: "allow_always" };
const NEVER = { optionId: "never", name: "Never", kind: "reject_always" };
it.each<[string, (typeof ONCE)[], unknown]>([
  ["its no for this once", [ONCE, ALWAYS, NEVER, REJECT], selected("reject")],
  ["no answer when its only no is for good", [ONCE, NEVER], CANCELLED],
  ["no answer when a yes has a no's id", [ONCE, { ...ALWAYS, optionId: "decline" }], CANCELLED],
  ["no answer when a no for good has it", [ONCE, { ...NEVER, optionId: "decline" }], CANCELLED],
])("#5890: closing a permission with an agent's own options sends %s", (_, options, sent) => {
  const open = new OpenAsks();
  const ask = permissionAsk(asks("c1", options), "OpenCode");
  const [asked] = open.add(1, ask, "t1");
  expect(asked!.options.map(({ label }) => label)).toEqual(options.map(({ name }) => name));
  const { event, reply } = open.answer("acp:1", { optionId: "decline" });
  expect([event.status, reply]).toEqual(["answered", { id: 1, result: sent }]);
  expect(open.waitsOn("c1")).toBe(false);
});

it("#6832: a yes and a no under one id can't be told apart, so only a no is offered", async () => {
  const { acp, session, heard } = await turn();
  const twice = [ONCE, { ...REJECT, optionId: "once" }];
  const reply = acp.ask("session/request_permission", asks("c1", twice), 1);
  await flush();
  expect(
    heard
      .of("request")
      .at(-1)!
      .options.map(({ id }) => id),
  ).toEqual(["decline"]);
  await session.respond(NO);
  expect((await reply).result).toEqual(CANCELLED);
});

it("#6832: OpenCode hears a no with its reason first, and the bot's answer after it shows", async () => {
  const { acp, asked, session, heard, prompt } = await turn();
  const reply = acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  expect(asked).toEqual([]);
  await session.respond(NO);
  expect(asked).toEqual([[LIST], [REPLY, WORDS]]);
  expect((await reply).result).toEqual(selected("reject"));
  acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
  acp.say("I can't see the beds without it.");
  prompt.answer({ stopReason: "end_turn" });
  expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  expect(heard.of("request").map(({ status }) => status)).toEqual(["open", "answered"]);
  expect(heard.of("message").at(-1)!.text).toBe("I can't see the beds without it.");
});

it("#6832: a yes says nothing over OpenCode's port", async () => {
  const { acp, asked, session } = await turn();
  const reply = acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  await session.respond({ requestId: "acp:1", answer: { optionId: "allow_once" } });
  expect((await reply).result).toEqual(selected("once"));
  expect(asked).toEqual([]);
});

it.each<[string, (path: string) => unknown, number]>([
  ["doesn't answer", () => undefined, 1],
  ["has no such question", () => [listed("c2")], 1],
  ["has one of another chat", () => [listed("c1", { sessionID: "ses_other" })], 1],
  ["answers something else", () => ({ c1: true }), 1],
  ["has two for the call", () => [listed("c1"), listed("c1", { id: "per_other" })], 1],
  ["has one with no id", () => [listed("c1", { id: undefined })], 1],
  ["has one with a blank id", () => [listed("c1", { id: " " })], 1],
  ["has one with an id that can't be sent", () => [listed("c1", { id: "\ud800" })], 1],
  ["fails outright", () => Promise.reject(new Error("closed")), 1],
  ["doesn't take the reason", (path) => (path === LIST ? [listed("c1")] : undefined), 2],
])("#6832: the no still holds when OpenCode's port %s", async (_, port, times) => {
  const { acp, asked, session, heard } = await turn(port);
  const reply = acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  await session.respond(NO);
  expect((await reply).result).toEqual(selected("reject"));
  expect(asked).toHaveLength(times);
  expect(heard.of("request").at(-1)).toMatchObject({ status: "answered" });
});

it("#6832: once a no that couldn't be sent with its reason is over, its call is looked up no more", async () => {
  const { acp, session, heard, prompt } = await turn(() => [listed("c1", { id: "\ud800" })]);
  const reply = acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  await session.respond(NO);
  expect((await reply).result).toEqual(selected("reject"));
  // While it was looked up, this would have ended the run as a question nobody can answer.
  acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
  prompt.answer({ stopReason: "end_turn" });
  expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
});

it.each([
  ["OpenCode", OPENCODE],
  ["Kiro", KIRO],
] as const)(
  "#6832: what a bot on %s writes on after a no is a message of its own, begun after it",
  async (_, agent) => {
    const { acp, session, heard } = await turn(undefined, agent);
    acp.say("Let me look");
    const reply = acp.ask("session/request_permission", asks("c1"), 1);
    await flush();
    acp.say(" at the beds.");
    await session.respond(NO);
    await reply;
    acp.say("I can't see them without it.");
    const last = new Map(heard.of("message").map((each) => [each.id, each]));
    expect([...last.values()]).toMatchObject([
      { text: "Let me look at the beds.", streaming: false },
      { text: "I can't see them without it.", streaming: true },
    ]);
    // The first is whole before the no shows as answered.
    const at = (match: (event: (typeof heard.events)[number]) => boolean) =>
      heard.events.findIndex(match);
    expect(at((event) => event.type === "message" && !event.streaming)).toBeLessThan(
      at((event) => event.type === "request" && event.status === "answered"),
    );
  },
);

it("#6832: a second answer while the no is on its way is not taken, a yes neither", async () => {
  let go = () => {};
  const wait = new Promise<void>((resolve) => (go = resolve));
  const { acp, asked, session, heard } = await turn(async () => {
    await wait;
    return [listed("c1")];
  });
  const reply = acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  const first = session.respond(NO);
  // It shows as answered at once, not when OpenCode has it.
  expect(heard.of("request").at(-1)).toMatchObject({ status: "answered" });
  for (const optionId of ["allow_once", "decline"])
    await expect(session.respond({ requestId: "acp:1", answer: { optionId } })).rejects.toThrow(
      "no open request",
    );
  go();
  await first;
  expect((await reply).result).toEqual(selected("reject"));
  expect(asked.filter(([, body]) => body)).toHaveLength(1);
  expect(acp.sent.filter((frame) => frame.id === 1 && "result" in frame)).toHaveLength(1);
});

it.each(["is stopped", "ends", "runs it all the same", "is gone"])(
  "#6832: a no on its way never becomes a yes when the run %s",
  async (how) => {
    let go = () => {};
    const wait = new Promise<void>((resolve) => (go = resolve));
    const { acp, session, heard, prompt } = await turn(async () => {
      await wait;
      return [listed("c1")];
    });
    void acp.ask("session/request_permission", asks("c1"), 1);
    await flush();
    const answering = session.respond(NO);
    if (how === "is stopped") void session.interruptTurn();
    if (how === "ends") prompt.answer({ stopReason: "end_turn" });
    if (how === "is gone") acp.exit({ status: "cancelled" });
    if (how === "runs it all the same") {
      acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "failed" });
    }
    go();
    // It was taken: the engine is never told that it wasn't, or it would send it as a message.
    await expect(answering).resolves.toBeUndefined();
    const said = acp.sent.filter((frame) => frame.id === 1 && "result" in frame);
    if (how === "is stopped") expect(said).toMatchObject([{ result: CANCELLED }]);
    if (how === "ends") expect(said).toMatchObject([{ result: selected("reject") }]);
    expect(JSON.stringify(said)).not.toContain("once");
  },
);

it("#6832: the same thing asked another way after a no waits for an answer of its own", async () => {
  const { acp, session, heard } = await turn((path) =>
    path === LIST ? [listed("c1"), listed("c2")] : true,
  );
  void acp.ask("session/request_permission", asks("c1"), 1);
  await flush();
  await session.respond(NO);
  const other = asks("c2");
  void acp.ask(
    "session/request_permission",
    { ...other, toolCall: { ...other.toolCall, title: "list", kind: "other" } },
    2,
  );
  await flush();
  expect(heard.of("request").at(-1)).toMatchObject({ id: "acp:2", status: "open" });
  expect(acp.answered(2)).toBe(false);
});

it("#6832: a bot that asks first goes on after a no over a made-up OpenCode's own port, and runs nothing", async () => {
  const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));
  chmodSync(FAKE, 0o755);
  const ends: Promise<unknown>[] = [];
  onTestFinished(async () => void (await Promise.all(ends)));
  const adapter = new AcpAdapter({
    ...{ agent: OPENCODE, version: "1", programPath: FAKE },
    start: (launch) =>
      spawnCodex(launch, ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        ends.push(new Promise((resolve) => child.once("close", resolve)));
        return child;
      }) as typeof spawn),
  });
  const session = await adapter.openSession({
    ...{ cwd: realpathSync(fileURLToPath(new URL(".", import.meta.url))), instructions: "" },
    ...{ env: { PATH: process.env.PATH ?? "" }, model: "local/small", permissionMode: "ask" },
  });
  onTestFinished(() => session.close());
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text: "wants a command", files: [] });
  await vi.waitFor(() => expect(heard.of("request")).toHaveLength(1));
  const [{ id, options, action }] = heard.of("request") as [RequestEvent];
  expect(options).toEqual(APPROVAL);
  expect(action).toEqual({ kind: "command", command: "ls beds" });
  await session.respond({ requestId: id, answer: { optionId: "decline" } });
  expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  expect(heard.of("work_item").at(-1)).toMatchObject({ kind: "command", status: "failed" });
  expect(heard.of("message").at(-1)!.text).toBe(`Going on without it. Told: ${WORDS.message}`);
  // It can go on in the same chat, and a yes there still runs what it asks.
  await session.startTurn({ turnId: "t2", text: "wants a command", files: [] });
  await vi.waitFor(() => expect(heard.of("request").at(-1)!.status).toBe("open"));
  const last = heard.of("request").at(-1)!;
  await session.respond({ requestId: last.id, answer: { optionId: "allow_once" } });
  expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
  expect(heard.of("message").at(-1)!.text).toBe("It ran.");
});
