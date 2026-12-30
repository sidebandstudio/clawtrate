// What a chat says of a routine its bot scheduled (#6711): the card that asks and the line it leaves
// both say when it runs in plain words, and the line opens to what was saved and to that very
// routine. A real engine with a scripted agent, the app's client of it, and the lines as they draw.
import {
  fieldsOf,
  MAX_ROUTINE_MADE_TEXT_CHARS,
  type Routine,
  type RoutineFields,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import {
  bot,
  engine,
  peer,
  SECRET,
  stamp,
  until,
  type Peer,
} from "../../engine-client/test/engine.ts";
import { ActionEnvContext, ChangeLines, type ActionEnv } from "../src/actions/ActionCards.tsx";
import { BriefShellContext } from "../src/brief/BriefReply.tsx";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RoutineMadeLine } from "../src/routines/RoutineMade.tsx";
import { WholeReadsProvider, WholeTextReads } from "../src/whole-text.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

type ScriptStep = Parameters<typeof engine>[0][number][number];
const DAILY = { cron: "15 8 * * *", time_zone: "America/New_York" };
const LAST = "Leave out what was returned.";
const TEXT = `Count the boxes.\n${"Check each label twice. ".repeat(20)}\n${LAST}`;
const schedule = (id: string, input: Record<string, unknown>): ScriptStep => ({
  ...{ type: "tool", id, tool: "schedule_check_in" },
  input: { name: "Report", text: TEXT, ...DAILY, ...input },
});

/** Ada, after a run that made these calls, each allowed on its card; and the cards' words. */
async function scheduled(...calls: Record<string, unknown>[]) {
  const server = await engine([calls.map((input, at) => schedule(`call-${at}`, input))]);
  const me = await peer(server.address);
  const botId = await bot(me);
  const made = await me.apply({ type: "createTask", botId, text: "Every day", label: null });
  const { key } = made;
  await me.apply({ type: "openSession", key });
  const asked: string[] = [];
  for (let at = 0; at < calls.length; at++) {
    const card = await until(me.client, (state) =>
      state.transcripts[key]?.approvals.find((each) => each.status === "pending"),
    );
    asked.push(card.plugin!.title!);
    await me.apply({
      ...{ type: "resolveApproval", key, approvalId: card.id, decision: "allow-once" },
      ...{ expiresInDays: null, shownDigest: null },
    });
    await until(me.client, (state) =>
      state.transcripts[key]?.approvals.every((each) => each.id !== card.id || !pending(each)),
    );
  }
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  await until(me.client, (state) => state.routines.routines.length === calls.length);
  return { server, me, key, botId, asked };
}
const pending = ({ status }: { status: string }) => status === "pending";

const lines = (transcript: Transcript) =>
  transcript.items.filter((item) => item.role === "system" && item.blocks.length > 0);
const words = (item: TranscriptItem) =>
  item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join("");

/** What a node shows, its components' own words too. */
type Drawn = { children: (Drawn | string)[] };
const shownIn = (node: Drawn | string): string =>
  typeof node === "string" ? node : node.children.map(shownIn).join("");

/** The chat's lines of what its bot scheduled, and those of its run's changes, as they draw. */
async function drawn(me: Peer, key: string, fails = () => false) {
  const opened: { id: string; botId: string }[] = [];
  const reads = new WholeTextReads(
    async (itemId) => {
      if (fails()) throw new Error("It took too long.");
      return me.apply({ type: "readHistoryItem", key, itemId });
    },
    key,
    () => {},
    true,
  );
  const Here = () => {
    const state = useClawtrateState();
    const transcript = state.transcripts[key]!;
    const card = { transcript, taskKey: key, connection: state.connection } as unknown as CardEnv;
    const action = {
      ...{ taskKey: key, sessionKey: key, ctx: { quiet: true }, stepOf: () => undefined },
      ...{ lost: false, readOnly: false, effort: null, arriving: () => "first", drew: () => {} },
      on: "this Mac",
    } as unknown as ActionEnv;
    return createElement(
      CardEnvContext.Provider,
      { value: card },
      createElement(
        ActionEnvContext.Provider,
        { value: action },
        ...transcript.items.flatMap((item) =>
          item.routineMade
            ? [
                createElement(RoutineMadeLine, {
                  ...{ key: item.id, itemId: item.id, line: item.routineMade },
                }),
              ]
            : [],
        ),
        ...transcript.runs.map((run) => createElement(ChangeLines, { key: run.id, run })),
      ),
    );
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(me),
        children: createElement(
          BriefShellContext.Provider,
          { value: { openRoutine: (each) => void opened.push(each), closeTask: () => {} } },
          createElement(WholeReadsProvider, { reads, children: createElement(Here) }),
        ),
      }),
    );
  });
  const rows = () => tree.root.findAll((node) => node.type === "details");
  const buttons = (row: Instance) => row.findAll((node) => node.type === "button");
  return {
    rows,
    names: () =>
      rows().map((row) => row.findAll((node) => node.type === "summary")[0]!.props["aria-label"]),
    /** What a row opens to, without its own words. */
    body: async (at: number) => {
      await act(async () =>
        (rows()[at]!.props.onToggle as (event: unknown) => void)({ currentTarget: { open: true } }),
      );
      const [notes] = rows()[at]!.findAllByProps({ className: "skill-notes" });
      return shownIn(notes as unknown as Drawn);
    },
    links: (at: number) => buttons(rows()[at]!).map(textOf),
    press: (at: number) =>
      act(async () => (buttons(rows()[at]!)[0]!.props.onClick as () => void)()),
    opened,
  };
}

const listed = (me: Peer) => me.client.state.routines.routines;
/** The person's own change to a routine, as the Routines page saves it. */
async function edit(me: Peer, routine: Routine, change: Partial<RoutineFields>) {
  const original = fieldsOf(routine);
  const saved = await me.apply({
    ...{ type: "updateRoutine", id: routine.id, original, edit: { ...original, ...change } },
    ...{ expected: { ...original, updatedAt: null }, stamp: stamp(me.client) },
  });
  expect(saved).toMatchObject({ status: "saved" });
}
const RECEIPT = "Every day at 8:15 AM, New York";
const LATER = { kind: "cron", expr: "30 9 * * 1-5", tz: "Europe/London" } as const;
const CHANGED = { ...LATER, everyMs: null, at: null, name: null };

describe("#6711: a routine a bot scheduled, in its chat", () => {
  it("#6711: the card that asks and the chat's line both say every day at 8:15 AM, with its zone, and never cron", async () => {
    const { me, key, asked } = await scheduled({});
    expect(asked[0]).toMatch(/^Schedule a routine "Report", every day at 8:15 AM New York: Count/u);
    const [line] = lines(me.client.state.transcripts[key]!);
    expect(words(line!)).toMatch(
      /^Ada scheduled the routine "Report", every day at 8:15 AM New York: /u,
    );
    expect(words(line!)).not.toMatch(/cron|\* \*/u);
  });

  it("#6711: the line opens to the schedule, the whole instructions and the exact routine, once, also on a device that opens the chat later", async () => {
    const { server, me, key, botId } = await scheduled({});
    const later = await peer(server.address, { credential: SECRET });
    await until(later.client, (state) => state.routines.status === "loaded");
    await later.apply({ type: "openSession", key });
    await until(later.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    for (const app of [me, later]) {
      const chat = await drawn(app, key);
      expect(chat.names()).toEqual([`Scheduled “Report” · ${RECEIPT}`]);
      const body = await chat.body(0);
      expect(body).toContain("First run: Jan 1, 1970 at 8:15 AM");
      expect(body).toContain(LAST);
      expect(body).not.toContain("Now");
      expect(chat.links(0)).toEqual(["Open routine"]);
      await chat.press(0);
      expect(chat.opened).toEqual([{ id: listed(app)[0]!.id, botId }]);
    }
  });

  it("#6711: the chat keeps only the start of long instructions, and opening the row reads them whole, with the end, the same time and zone", async () => {
    const text = `Count the boxes.\n${"Check each label twice. ".repeat(700)}\n${LAST}`;
    const { me, key } = await scheduled({ text });
    const item = me.client.state.transcripts[key]!.items.find((each) => each.routineMade)!;
    const line = item.routineMade!;
    expect(line).toMatchObject({ textCut: true, schedule: { tz: "America/New_York" } });
    expect(JSON.stringify(line.text).length).toBeLessThanOrEqual(MAX_ROUTINE_MADE_TEXT_CHARS);
    expect(text.startsWith(line.text)).toBe(true);
    const chat = await drawn(me, key);
    expect(chat.names()).toEqual([`Scheduled “Report” · ${RECEIPT}`]);
    const body = await chat.body(0);
    expect(body).toContain(text);
    expect(body).toContain("First run: Jan 1, 1970 at 8:15 AM");
    expect(body).not.toContain("Only the start");
    // Read for the open row alone: the chat's own item still holds the start.
    expect(me.client.state.transcripts[key]!.items.find(({ id }) => id === item.id)).toBe(item);
  });

  it("#6711: a read of the rest that fails says so beside the start, keeps the routine's link, and Show all reads it", async () => {
    const text = `${"Check each label twice. ".repeat(60)}${LAST}`;
    const { me, key } = await scheduled({ text: `${text} ${SECRET}` });
    let fails = true;
    const chat = await drawn(me, key, () => fails);
    const body = await chat.body(0);
    expect(body).toContain("Only the start of its instructions is shown.");
    expect(body).toContain("Couldn't read the rest: It took too long.");
    expect(body).not.toContain(LAST);
    expect(chat.links(0)).toEqual(["Show all", "Open routine"]);
    fails = false;
    await chat.press(0);
    const whole = await chat.body(0);
    expect(whole).toContain(text);
    // This device's own credential is hidden in it, as everywhere in the chat.
    expect(whole).not.toContain(SECRET);
    expect(chat.links(0)).toEqual(["Open routine"]);
  });

  it("#6711: a new name and time leave the receipt as it was, say what holds now apart from it, and open the same routine", async () => {
    const { me, key } = await scheduled({});
    const [routine] = listed(me);
    await edit(me, routine!, { name: "Dispatch", schedule: CHANGED });
    await until(me.client, (state) => state.routines.routines[0]?.name === "Dispatch");
    const chat = await drawn(me, key);
    expect(chat.names()).toEqual([`Scheduled “Report” · ${RECEIPT}`]);
    expect(await chat.body(0)).toContain("Now “Dispatch”: Weekdays at 9:30 AM, London");
    await chat.press(0);
    expect(chat.opened).toMatchObject([{ id: routine!.id }]);
  });

  it("#6711: of two routines alike in every way, each line opens its own, and one removed has no link while the other keeps its own", async () => {
    const { me, key } = await scheduled({}, {});
    const ids = me.client.state.transcripts[key]!.items.flatMap(
      ({ routineMade }) => routineMade?.routineId ?? [],
    );
    expect(new Set(ids).size).toBe(2);
    const chat = await drawn(me, key);
    for (const at of [0, 1]) {
      await chat.body(at);
      await chat.press(at);
    }
    expect(chat.opened.map(({ id }) => id)).toEqual(ids);
    await act(async () => {
      await me.apply({
        ...{ type: "removeRoutine", id: ids[0]!, stamp: stamp(me.client) },
        listedOn: me.client.state.routines.listedOn,
      });
      await until(me.client, (state) => state.routines.routines.length === 1);
    });
    expect(chat.links(0)).toEqual([]);
    expect(await chat.body(0)).toContain("It isn't in Routines now.");
    expect(chat.links(1)).toEqual(["Open routine"]);
  });

  it.each([
    [
      { cron: undefined, time_zone: undefined, every_minutes: 120 },
      "Every 2 hours",
      "every 2 hours",
    ],
    [{ cron: "0 9 1 * *" }, "0 9 1 * *, New York", "on the cron schedule 0 9 1 * * (New York)"],
  ])(
    "#6711: %o is said as Routines says it, and as written only where there are no words for it",
    async (input, row, line) => {
      const { me, key } = await scheduled(input);
      const [said] = lines(me.client.state.transcripts[key]!);
      expect(words(said!)).toContain(`, ${line}: `);
      expect((await drawn(me, key)).names()).toEqual([`Scheduled “Report” · ${row}`]);
    },
  );

  it("#6711: a zone unknown to this app keeps the schedule and instructions without guessing a first run", async () => {
    const { server, key } = await scheduled({});
    const later = await peer(server.address, {
      reshape(frame) {
        for (const each of (frame.messages ?? []) as {
          routineMade?: { schedule: { timeZone: string } };
        }[])
          if (each.routineMade) each.routineMade.schedule.timeZone = "Region/New_City";
      },
    });
    await later.apply({ type: "openSession", key });
    await until(later.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const chat = await drawn(later, key);
    expect(chat.names()).toEqual(["Scheduled “Report” · Every day at 8:15 AM, New City"]);
    const body = await chat.body(0);
    expect(body).toContain(LAST);
    expect(body).not.toContain("First run:");
  });

  it("#6711: on an engine from before, the run's row keeps its words, offers no link and doesn't open to nothing", async () => {
    const { server, key } = await scheduled({});
    const old = await peer(server.address, {
      reshape(frame) {
        for (const each of (frame.messages ?? []) as Record<string, unknown>[])
          delete each.routineMade;
      },
    });
    await old.apply({ type: "openSession", key });
    await until(old.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    const chat = await drawn(old, key);
    expect(chat.rows()).toEqual([]);
    expect(lines(old.client.state.transcripts[key]!).map(words)[0]).toContain("8:15 AM New York");
  });
});
