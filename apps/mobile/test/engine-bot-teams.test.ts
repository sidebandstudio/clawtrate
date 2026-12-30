import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
} from "../../../packages/agents/src/index.ts";
import { randomUUID } from "node:crypto";
import { AttachmentStore, openChat } from "@clawtrate/core";
import {
  createEngineClient,
  type EngineSocket,
  type DeviceCode,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  bot,
  connected,
  engine,
  peer,
  stamp,
  until,
} from "../../../packages/engine-client/test/engine.ts";
import { fillTeamHistory } from "../../../packages/engine-client/test/team.ts";
import { engineClient } from "../src/engine.ts";
import { searchView } from "../src/presentation/search.ts";
import { homeTeams } from "../src/presentation/bot-teams.ts";
import { chatRows } from "../src/transcript.ts";
import { createDrafts, draftKey, returnedDraft } from "../src/drafts.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { homeWork } from "../src/lists.ts";
import { tappedRoute } from "../src/navigation.ts";

const question: ScriptStep = { type: "ask", id: "color", kind: "question", prompt: "Which color?" };
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
async function phoneAt(address: string, code: string) {
  const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
  const paired = Promise.withResolvers<PairedDevice>();
  const joining = createEngineClient({
    open,
    pair: { code, name: "Phone" },
    onPaired: paired.resolve,
  });
  onTestFinished(() => joining.stop());
  await joining.connect({ url: address });
  const device = await paired.promise;
  joining.stop();
  const phone = engineClient(
    open,
    address,
    { device },
    new AttachmentStore({ newId: randomUUID, maxTotalBytes: 1024 }),
  );
  onTestFinished(() => phone.engine.stop());
  await phone.engine.connect({ url: address });
  await connected(phone.engine);
  return phone;
}
async function paired(
  route: "open" | "lead" = "open",
  steps: ScriptStep[] = [question, say("Done.")],
) {
  const agent: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession(input) {
      mkdirSync(input.cwd, { recursive: true });
      writeFileSync(join(input.cwd, "colors.csv"), "name,hue");
      const lead: ScriptStep[] = [
        {
          type: "tool",
          id: "paint",
          tool: "message_bot",
          input: { bot: "June", message: "Check the colors" },
        },
        say("I asked June."),
      ];
      return new ScriptedAgent({
        turns: [basename(input.cwd) === "pip" ? lead : steps, [say("More.")]],
      }).openSession(input);
    },
  };
  const { address, pauseRuns } = await engine([], { agents: new Map([["codex", agent]]) });
  const mac = await peer(address);
  const lead = await bot(mac, "Pip", undefined, "full");
  const helper = await bot(mac, "June", undefined, "full");
  const { teamId } = await mac.apply({
    type: "createBotTeam",
    stamp: stamp(mac.client),
    team: {
      name: "Studio",
      goal: "",
      example: "",
      leadBotId: lead,
      route,
      members: [lead, helper].map((botId) => ({ botId, role: "" })),
    },
  });
  const { key } = await mac.apply({ type: "openBotTeamChat", teamId, stamp: stamp(mac.client) });
  const { code } = (await mac.client.call("device.code.create", {})) as DeviceCode;
  const phone = await phoneAt(address, code);
  await until(phone.engine, (s) => s.botTeams?.find((t) => t.chatKey === key));
  const { engine: client, session } = phone;
  await session.apply({ type: "openSession", key });
  await until(client, (s) => s.transcripts[key]?.status === "ready");
  const task = () => client.state.tasksByBot[lead]!.find((t) => t.key === key)!;
  const send = (direct = false) =>
    session.apply({
      type: "sendMessage",
      key,
      mode: "auto",
      text: "Paint the chairs",
      attachmentIds: [],
      ...(direct && { handTo: helper }),
    });
  const rows = async (withoutEntries = false) => {
    const at = { key, stamp: stamp(client) };
    const page = await session.apply({ type: "readTeamEntries", ...at });
    const list = await session.apply({ type: "readTeamAsked", ...at });
    if (page.status !== "page" || list.status !== "read") throw new Error("Expected team history");
    const { bots, transcripts } = client.state;
    const read = { entries: withoutEntries ? [] : page.entries, asked: list.asked };
    return chatRows(
      task(),
      transcripts[key]!,
      "Pip",
      0,
      { connected: true, closed: false, engine: true },
      undefined,
      { bots, team: openChat(transcripts[key]!, lead, read) },
    );
  };
  return { client, session, key, helper, lead, task, rows, send, pauseRuns };
}

it("#8155: Home, Needs you and a helper question notification reach the team even while its lead is idle", async () => {
  const { client, session, key, helper, lead, task, rows, send } = await paired();
  await send(true);
  const child = await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.waitingFor === "question"),
  );
  const state = client.state;
  expect(homeTeams(state, {}, new Map())).toMatchObject([
    {
      team: { name: "Studio" },
      bots: [{ id: lead }, { id: helper }],
      task: { key },
      preview: "You: Paint the chairs",
    },
  ]);
  expect(homeTeams({ ...state, botTeams: [] }, {}, new Map())).toEqual([]);
  expect(homeWork(state, {}, new Map()).needs).toMatchObject([
    { bot: { id: helper }, key: child.key, chat: { key }, title: "Studio" },
  ]);
  expect(
    tappedRoute({ engineId: state.connection.gatewayId!, taskId: child.key, botId: helper }, state),
  ).toMatchObject({ key, botId: lead });
  expect(task().teamChat?.atWork).toBe(true);
  expect(await rows()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "note", text: "Sent to June" }),
      expect.objectContaining({
        kind: "team-request",
        part: expect.objectContaining({
          kind: "needs",
          ask: expect.objectContaining({ botId: helper }),
        }),
      }),
    ]),
  );
  await session.apply({ type: "stopBotTeam", key });
  const stopped = await until(
    client,
    (s) => s.transcripts[key]?.items.find((item) => item.teamStopped)?.teamStopped,
  );
  expect(stopped).toMatchObject([{ botId: helper, was: "waiting" }]);
  await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.key === child.key && t.asking && !t.asking.live),
  );
  expect(task().teamChat?.atWork).toBe(false);
  expect(
    (await rows()).some((row) => row.kind === "note" && row.text.includes("June stopped.")),
  ).toBe(true);
  expect((await rows()).find((row) => row.kind === "team-request")).toMatchObject({
    part: { kind: "needs", ask: { botId: helper, stand: { state: "stopped" } } },
  });
});

it("#8155: what the lead asked, the helper’s reply and its file appear together in the team", async () => {
  const { client, session, key, helper, send, rows } = await paired("lead", [
    { type: "tool", id: "file", tool: "send_file", input: { path: "colors.csv" } },
    say("Blue."),
  ]);
  await send();
  await until(client, (s) => s.tasksByBot[helper]?.some((t) => t.status === "done"));
  const shown = await rows();
  expect(shown).toContainEqual(
    expect.objectContaining({ kind: "note", text: "Pip asked June\nCheck the colors" }),
  );
  expect(shown.filter((row) => row.kind === "bot" && row.speaker === "June")).toMatchObject([
    { text: "Blue." },
  ]);
  const row = shown.find((row) => row.kind === "files");
  expect(row).toMatchObject({ speaker: "June", files: [{ name: "colors.csv" }] });
  expect(
    (
      await session.apply({
        type: "readChatFile",
        key,
        stamp: stamp(client),
        artifactId: row!.files[0]!.artifactId!,
      })
    ).status,
  ).toBe("content");
});

it("#8155: a direct message keeps its recipient and its words across another chat and a relaunch", async () => {
  const { client, key, helper, lead } = await paired();
  const { connection } = client.state;
  const place = draftKey(connection, key);
  const storage = memoryStorage();
  const drafts = createDrafts(storage);
  await drafts.ready;
  drafts.set(place, "Make it blue", {
    kind: "bot",
    name: "June",
    insert: "@June",
    description: null,
    botId: helper,
  });
  drafts.set(draftKey(connection, lead), "A different draft");
  const next = createDrafts(storage);
  await next.ready;
  expect(next.chip(place)?.botId).toBe(helper);
  expect(next.get(place)).toBe("Make it blue");
  expect(
    returnedDraft({ text: "For Pip", chip: null }, [
      { words: next.get(place), chip: next.chip(place) },
    ]),
  ).toMatchObject({ text: "@June Make it blue\nFor Pip", chip: { kind: "bot", insert: "@" } });
  expect(homeTeams(client.state, {}, next.list(connection.gatewayId))[0]).toMatchObject({
    task: { key },
    preview: "Draft @June Make it blue",
  });
});

it("#8302: a bot named with @ that only sends a file reads as finished, one the lead asked as without an answer", async () => {
  const file: ScriptStep = {
    ...{ type: "tool", id: "file", tool: "send_file", input: { path: "colors.csv" } },
  };
  for (const [direct, words] of [
    [true, "June finished."],
    [false, "June finished without an answer."],
  ] as const) {
    const { client, helper, send, rows } = await paired("open", direct ? [file] : []);
    await send(direct);
    await until(client, (s) => s.tasksByBot[helper]?.some((t) => t.status === "done"));
    await vi.waitFor(async () =>
      expect(await rows()).toContainEqual(expect.objectContaining({ kind: "note", text: words })),
    );
  }
});

it("#8155: a member opens their own chat with the team and cannot send into the owner’s", async () => {
  const { address } = await engine([], { people: true });
  const mac = await peer(address, { people: true });
  const lead = await bot(mac, "Pip");
  const helper = await bot(mac, "June");
  const { teamId } = await mac.apply({
    type: "createBotTeam",
    team: {
      name: "Studio",
      route: "open",
      goal: "",
      example: "",
      leadBotId: lead,
      members: [lead, helper].map((botId) => ({ botId, role: "" })),
    },
    stamp: stamp(mac.client),
  });
  const { key } = await mac.apply({ type: "openBotTeamChat", teamId, stamp: stamp(mac.client) });
  const { code } = (await mac.client.call("person.invite", {
    name: "Sam",
    role: "member",
  })) as DeviceCode;
  const { engine: client, session } = await phoneAt(address, code);
  await until(client, (s) => s.tasksByBot[lead]?.find((t) => t.key === key)?.cantWrite);
  const home = () => homeTeams(client.state, {}, new Map())[0]!;
  expect(home().task).toBeUndefined();
  expect(home().start).toBe(true);
  const own = await session.apply({ type: "openBotTeamChat", teamId, stamp: stamp(client) });
  await until(client, () => home().task?.key === own.key);
  expect(own.key).not.toBe(key);
  expect(home().task?.cantWrite).not.toBe(true);
  await session.apply({ type: "openSession", key });
  await expect(
    session.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Hello" }),
  ).rejects.toThrow();
});

it("#8155: a helper preview, unread mark, search result and notification all identify the same chat", async () => {
  const { client, session, key, helper, lead, send, task } = await paired("open", [say("Blue.")]);
  await send(true);
  await until(client, () => task().preview?.includes("Blue."));
  await session.apply({ type: "closeSession", key });
  await session.apply({ type: "markTask", key, unread: true, opened: false, stamp: stamp(client) });
  await until(client, () => task().unread);
  const state = client.state;
  expect(homeTeams(state, {}, new Map())[0]).toMatchObject({
    task: { key },
    preview: "June: Blue.",
    unread: true,
  });
  const result = searchView({
    query: "Studio",
    scope: "all",
    state,
    on: state.connection,
    kept: null,
    seen: {},
    local: null,
    shown: new Set(),
    opening: null,
    now: 0,
    messages: { status: "idle" },
    redact: (s) => s,
    redactExcerpt: (s) => s,
  });
  expect(
    result.groups
      .flatMap((group) => group.sections.flatMap((section) => section.rows))
      .find((row) => row.kind === "task")?.open,
  ).toEqual({ kind: "task", key, botId: lead });
  const child = state.tasksByBot[helper]!.find((t) => t.askedFromChat === key)!;
  const tap = { engineId: state.connection.gatewayId!, taskId: child.key, botId: helper };
  expect(tappedRoute(tap, state)).toMatchObject({ key, botId: lead });
  await session.apply({ type: "openSession", key: child.key });
  await session.apply({
    type: "sendMessage",
    key: child.key,
    mode: "auto",
    attachmentIds: [],
    text: "Another task",
  });
  await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.key === child.key && !t.askedFromChat),
  );
  expect(tappedRoute(tap, client.state)).toMatchObject({ key: child.key, botId: helper });
});

it("#8155: the phone keeps a waiting question in the team beyond the newest hundred handoffs", async () => {
  const { pauseRuns, client, key, helper, rows, send } = await paired();
  await send(true);
  await until(client, (s) => s.tasksByBot[helper]?.some((t) => t.waitingFor === "question"));
  pauseRuns!(true, true);
  await fillTeamHistory(client, key, helper);
  expect((await rows()).find((row) => row.kind === "team-request")).toMatchObject({
    part: { kind: "needs", ask: { botId: helper } },
  });
});

it("#8155: a stopped helper's open question survives both team history limits", async () => {
  const { pauseRuns, client, session, key, helper, rows, send } = await paired();
  await send(true);
  const child = await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.waitingFor === "question"),
  );
  await session.apply({ type: "openSession", key: child.key });
  const card = await until(client, (s) => s.transcripts[child.key]?.questions[0]);
  pauseRuns!(true, true);
  await fillTeamHistory(client, key, helper);
  await session.apply({ type: "stopRun", key: child.key, runId: card.runId! });
  await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.key === child.key && t.asking && !t.asking.live),
  );
  for (const withoutEntries of [false, true]) {
    const needs = (await rows(withoutEntries)).filter((row) => row.kind === "team-request");
    expect
      .soft(needs)
      .toMatchObject([
        { part: { kind: "needs", ask: { taskKey: child.key, stand: { state: "stopped" } } } },
      ]);
  }
  await session.apply({
    type: "answerQuestion",
    key: child.key,
    stamp: stamp(client),
    questionId: card.id,
    answers: { [card.questions[0]!.id]: ["Blue"] },
  });
  expect((await rows(true)).some((row) => row.kind === "team-request")).toBe(false);
});

it("#8155: Search opens the team for a helper answer even after a separate conversation starts", async () => {
  const { client, session, key, helper, lead, send, task } = await paired("open", [say("Blue.")]);
  await send(true);
  await until(client, () => task().preview?.includes("Blue."));
  const child = client.state.tasksByBot[helper]!.find((t) => t.askedFromChat === key)!;
  const find = async (query: string, older = false) => {
    const reply = await session.apply({ type: "searchMessages", query, botId: helper });
    if (older) reply.hits = reply.hits.map(({ teamAnswerIn: _chat, ...hit }) => hit);
    const state = client.state;
    const view = searchView({
      query,
      scope: "all",
      state,
      on: state.connection,
      kept: null,
      seen: {},
      local: null,
      shown: new Set(),
      opening: null,
      now: 0,
      messages: { status: "done", reply, listed: new Set([key, child.key]), each: null },
      redact: (s) => s,
      redactExcerpt: (s) => s,
    });
    return view.groups
      .flatMap((g) => g.sections.flatMap((s) => s.rows))
      .find((row) => row.kind === "message");
  };
  const team = { first: "Studio", open: { kind: "task", key, botId: lead } };
  expect.soft(await find("Blue")).toMatchObject(team);
  expect.soft(await find("Blue", true)).toMatchObject({
    open: { kind: "message", hit: { key: child.key } },
    note: { text: expect.stringContaining("June") },
  });
  await session.apply({ type: "openSession", key: child.key });
  await session.apply({
    type: "sendMessage",
    key: child.key,
    mode: "auto",
    attachmentIds: [],
    text: "Separate",
  });
  await until(client, (s) =>
    s.tasksByBot[helper]?.find((t) => t.key === child.key && t.preview?.includes("More.")),
  );
  expect(await find("More")).toMatchObject({
    open: { kind: "message", hit: { key: child.key, botId: helper } },
  });
  expect(await find("Blue")).toMatchObject(team);
});

it("#8155: relaunch keeps the choice of recipient pending for mixed drafts in either order", async () => {
  const { client, key, helper } = await paired();
  const place = draftKey(client.state.connection, key);
  const june = {
    kind: "bot" as const,
    name: "June",
    botId: helper,
    insert: "@June",
    description: null,
  };
  for (const [first, second] of [
    [june, null],
    [null, june],
  ] as const) {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.hold(place, "First", undefined, 0, first);
    drafts.set(place, "Second", second);
    await drafts.saveBeforePairing();
    const returned = createDrafts(storage);
    await returned.ready;
    await returned.saveBeforePairing();
    const again = createDrafts(storage);
    await again.ready;
    expect(again.get(place)).toBe(first ? "@June First\nSecond" : "First\n@June Second");
    expect(again.chip(place)).toMatchObject({ kind: "bot", insert: "@" });
    expect(again.chip(place)?.botId).toBeUndefined();
  }
});
