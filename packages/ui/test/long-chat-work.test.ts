// What one update of a long chat costs while its bot answers (#7205): how many rows are looked at to
// place every finished run's ending, counted, never timed; and that each still stands where it did.
// From the engine client's fold of a task's events. Every name and text is invented.
import {
  initialState,
  userMessageAfter,
  type Bot,
  type ClawtrateBridge,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot, type TaskRecord } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { buildLive } from "../src/Conversation.tsx";
import type { SkillNoteItem } from "../src/SkillNotes.tsx";

type StoredEvent = Parameters<typeof applyEvents>[1][number];
const TASK = "t1";
const otto = { id: "otto", name: "Otto" } as Bot;

let sequence = 0;
const event = (kind: string, payload: object) => {
  sequence += 1;
  const id = { eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: TASK };
  return { ...id, kind, payload, sequence, occurredAt: sequence * 1000 } as StoredEvent;
};
const answer = (n: number, text: string, status: "streaming" | "whole") =>
  event("bot.message", {
    ...{ messageId: `b${n}`, turnId: `u${n}`, text, status, ordinal: n * 2 + 1 },
  });
const asked = (n: number) => [
  event("message.sent", {
    ...{ messageId: `m${n}`, role: "person", text: "Go", ordinal: n * 2, startsTurn: `u${n}` },
  }),
  event("turn.began", { turnId: `u${n}`, canSteer: true }),
];
const ended = (n: number) => event("turn.ended", { turnId: `u${n}`, status: "finished" });

/** This many questions, each answered, then one more the bot is answering. */
function chat(pairs: number): TaskRecord {
  const events = Array.from({ length: pairs }, (_, n) => [
    ...[...asked(n), answer(n, "Done.", "whole"), ended(n)],
  ]).flat();
  const empty = { messages: [], turns: [], items: [], requests: [], earlier: false };
  return applyEvents(
    fromSnapshot({ t: "task.snapshot", taskId: TASK, sequence: 0, task: null, ...empty } as never),
    [...events, ...asked(pairs), answer(pairs, "Hel", "streaming")],
  );
}
const shown = (record: TaskRecord, before?: Transcript) =>
  transcriptOf(TASK, record, 0, undefined, [otto], undefined, before);

const built = (transcript: Transcript) =>
  buildLive(otto, { key: TASK, botId: "otto" } as Task, transcript, {
    ...{ connected: true, current: true, interactive: true, engine: true, leaving: null },
    ...{ may: { canApprove: true, canAnswer: true } },
    ...{ onShowAction: () => false, onReview: () => {} },
  });

/** The transcript, counting each row and each run looked at. */
function watched(transcript: Transcript) {
  const looks = { rows: 0, runs: 0 };
  const watch = <T extends object>(list: T[], of: keyof typeof looks) =>
    new Proxy(list, {
      get(target, key, self) {
        if (typeof key === "string" && /^\d+$/.test(key)) looks[of] += 1;
        return Reflect.get(target, key, self) as unknown;
      },
    });
  const items = watch(transcript.items, "rows");
  return { looks, transcript: { ...transcript, items, runs: watch(transcript.runs, "runs") } };
}

const bridge = {
  ...{ getState: () => initialState, subscribe: () => () => {} },
} as unknown as ClawtrateBridge;
/** Draws every ending, as each update does. */
const drawEndings = (live: ReturnType<typeof built>) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: [...live.endingsBefore.values()].flat().filter((node) => keyOf(node).match(/^end/)),
    }),
  );
const keyOf = (node: ReactNode) => (isValidElement(node) ? String(node.key) : "");

/** Each row by its id, and before it and at the end each run's line, with the notes it holds. */
function places(transcript: Transcript): string[] {
  const { endingsBefore, foot } = built(transcript);
  const lines = (nodes: readonly ReactNode[] = []) =>
    nodes.flatMap((node) => {
      if (!isValidElement<{ notes?: SkillNoteItem[] }>(node) || !keyOf(node).startsWith("line-"))
        return [];
      return [[keyOf(node), ...(node.props.notes ?? []).map(({ id }) => id)].join("+")];
    });
  return [
    ...transcript.items.flatMap((item) => [...lines(endingsBefore.get(item.id)), item.id]),
    ...lines(endingsBefore.get(null)),
    ...lines(foot as ReactNode[]),
  ];
}

describe("one update of a long chat while its bot answers", () => {
  /** Each message quotes one before it, so its row says which message it was sent as. */
  const quoting = ({ items, ...rest }: Transcript): Transcript => ({
    ...rest,
    items: items.map((item) =>
      item.role === "user" ? { ...item, idempotencyKey: `sent-${item.id}` } : item,
    ),
  });
  for (const [name, as] of [
    ["", (transcript: Transcript) => transcript],
    [", each quoting another", quoting],
  ] as const)
    it.each([200, 400])(
      `#7205: %i messages${name} are each looked at a few times, not once for every run`,
      (messages) => {
        const { looks, transcript } = watched(as(shown(chat(messages / 2))));
        const live = built(transcript);
        expect([...live.endingsBefore.keys()]).toHaveLength(messages / 2);
        expect(looks.rows).toBeLessThan(20 * messages);
        expect(looks.runs).toBeLessThan(20 * messages);
        const before = looks.rows;
        drawEndings(live);
        expect(looks.rows - before).toBeLessThan(5 * messages);
      },
    );

  it("#7205: more words of the answer read no place again", () => {
    const record = chat(200);
    const first = shown(record);
    const next = shown(applyEvents(record, [answer(200, "Hello", "streaming")]), first);
    expect(next.runs.at(-1)!.text).toBe("Hello");
    expect(next.items).toBe(first.items);
  });
});

describe("where each run's line stands in a long chat", () => {
  const note = (id: string) =>
    ({
      ...{ id, role: "system", blocks: [], timestamp: 1, skillNote: { skills: ["sums"] } },
    }) as unknown as TranscriptItem;
  const whole = shown(chat(3));

  it("#7205: after its own turn, with the notes that followed it, and none of the next one's", () => {
    const [m0, b0, m1, b1, m2, b2, m3] = whole.items as [TranscriptItem, ...TranscriptItem[]];
    const items = [m0, b0!, note("n0"), m1!, b1!, m2!, b2!, note("n2"), note("n3"), m3!];
    expect(places({ ...whole, items })).toEqual([
      ...["m0", "b0", "n0", "line-u0+n0", "m1", "b1", "line-u1"],
      ...["m2", "b2", "n2", "n3", "line-u2+n2+n3", "m3"],
    ]);
  });

  it("#7205: the same after older messages are read, one is changed and one is deleted", () => {
    const all = ["m0", "b0", "line-u0", "m1", "b1", "line-u1", "m2", "b2", "line-u2", "m3"];
    // The newest page, then the page before it in front of it.
    const page = { ...whole, items: whole.items.slice(4), runs: whole.runs.slice(2) };
    expect(places(page)).toEqual(all.slice(6));
    expect(places(whole)).toEqual(all);
    const changed = whole.items.map((item) =>
      item.id === "m1" ? { ...item, timestamp: 2 } : item,
    );
    expect(places({ ...whole, items: changed })).toEqual(all);
    const gone = whole.items.filter(({ id }) => id !== "b0" && id !== "b1");
    expect(places({ ...whole, items: gone })).toEqual(all.filter((id) => !/^b[01]$/.test(id)));
  });

  it("#7205: the person's next message is found as reading the rows one by one finds it", () => {
    const rows = ["u1", "a1", "a1", "u2", "u1", "a2", "u3", "a3"].map((id) => ({
      ...{ id, role: id.startsWith("u") ? "user" : "assistant" },
    }));
    for (const id of ["u1", "a1", "u2", "a2", "u3", "a3", "gone"]) {
      const at = rows.findIndex((row) => row.id === id);
      const next = rows.find((row, i) => i > at && row.role === "user");
      expect(userMessageAfter(rows, id), id).toBe(next?.id ?? null);
    }
    expect(userMessageAfter([], "u1")).toBeNull();
  });
});
