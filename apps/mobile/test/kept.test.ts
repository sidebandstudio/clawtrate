// What a long chat on iPhone keeps between draws (#55), apart from how it is drawn: values kept
// under the objects they were made from, emptied by a new generation of the credentials this
// device holds, rows as last drawn, and each transcript item's rows. long-chat.test.ts draws the
// real chat. Every name and text is invented.

import { emptyActivity, type Run, type TaskActivity, type Transcript } from "@clawtrate/core";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import { createSecrets, generationOf } from "../src/host/secrets.ts";
import {
  createCurrent,
  createDrawn,
  createKept,
  createKeyedDrawn,
  useCurrent,
} from "../src/presentation/kept.ts";
import { chatRows } from "../src/transcript.ts";
import { run as newRun, said, stepText, task, toolStep } from "./fixtures/run-model.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** Whether what `ref` points to is let go once nothing else holds it. */
async function letGo(ref: WeakRef<object>): Promise<boolean> {
  for (let tries = 0; tries < 10 && ref.deref() !== undefined; tries += 1) {
    // A WeakRef holds its target until the job that read it ends.
    await new Promise((done) => setTimeout(done, 0));
    gc();
  }
  return ref.deref() === undefined;
}

describe("#55: values kept under the objects they were made from", () => {
  it("makes a value once for an object while its generation and deps are the same", () => {
    const kept = createKept<object, { made: number }>();
    let made = 0;
    const make = () => ({ made: (made += 1) });
    const item = { text: "Is the disk full?" };
    const first = kept(item, 1, ["a"], make);
    expect(kept(item, 1, ["a"], make)).toBe(first);
    expect(made).toBe(1);
    // Another object with the same words is another item: made again.
    expect(kept({ ...item }, 1, ["a"], make)).not.toBe(first);
    expect(made).toBe(2);
    // Something else it was made from changed.
    expect(kept(item, 1, ["b"], make)).not.toBe(first);
    expect(made).toBe(3);
  });

  it("is emptied by a new generation: nothing made for an earlier one comes back", () => {
    const kept = createKept<object, { made: number }>();
    let made = 0;
    const make = () => ({ made: (made += 1) });
    const [one, two] = [{ id: "u1" }, { id: "b1" }];
    const first = kept(one, 1, [], make);
    kept(two, 1, [], make);
    expect(kept(one, 2, [], make)).not.toBe(first);
    expect(made).toBe(3);
    // Back to the first generation, the second item is made again too: everything went.
    kept(two, 1, [], make);
    expect(made).toBe(4);
  });

  it("keeps nothing alive: neither the objects it is keyed by, nor what an earlier generation made", async () => {
    const kept = createKept<object, object>();
    // Made out of the test's own frame, which an await keeps.
    const item = (() => {
      const made = { id: "u1" };
      kept(made, 1, [], () => ({ scrubbed: "Is the disk full?" }));
      return new WeakRef(made);
    })();
    expect(await letGo(item)).toBe(true);

    const alive = { id: "b1" };
    const old = (() => new WeakRef(kept(alive, 1, [], () => ({ scrubbed: "first" }))))();
    kept(alive, 2, [], () => ({ scrubbed: "second" }));
    expect(await letGo(old)).toBe(true);
  });
});

describe("#55: rows as the last draw drew them", () => {
  it("draws a row again only when it or its deps changed; a row of the same kind with the same fields is the same row", () => {
    const drawn = createDrawn<{ drew: string }>();
    let draws = 0;
    const draw = (text: string) => () => ({ drew: `${text} ${(draws += 1)}` });
    const stamp = { kind: "stamp", id: "stamp:u1", text: "Today 09:12" };
    let frame = drawn();
    const first = frame("stamp:u1", stamp, [false], draw("first"));
    frame = drawn();
    // A new object with the same fields, as a stamp made again for the same time.
    expect(frame("stamp:u1", { ...stamp }, [false], draw("again"))).toBe(first);
    frame = drawn();
    expect(frame("stamp:u1", { ...stamp, text: "Today 09:13" }, [false], draw("text"))).not.toBe(
      first,
    );
    frame = drawn();
    expect(frame("stamp:u1", { ...stamp, text: "Today 09:13" }, [true], draw("deps"))).toEqual({
      drew: "deps 3",
    });
    expect(draws).toBe(3);
  });

  it("keeps only what the last draw drew: a row gone from the chat is let go", async () => {
    const drawn = createDrawn<object>();
    // One draw of the chat with these rows, out of the test's own frame, which an await keeps.
    const draw = (...rows: { kind: string; id: string; text: string }[]) => {
      const frame = drawn();
      for (const row of rows) frame(`${row.kind}:${row.id}`, row, [], () => ({}));
    };
    const live = (() => {
      const row = { kind: "bot", id: "live:run-1", text: "Writing" };
      draw(row);
      return new WeakRef(row);
    })();
    draw({ kind: "bot", id: "b1", text: "Done." });
    expect(await letGo(live)).toBe(true);
  });
});

describe("#55: what a kept row acts in", () => {
  it("is one object whose fields read the value it was last given, and holds nothing of an earlier one", async () => {
    const current = createCurrent<{ transcript: object; reply: () => string }>();
    const env = current({ transcript: { items: ["first"] }, reply: () => "first" });
    const old = new WeakRef(env.transcript);
    expect(env.reply()).toBe("first");
    // The next draw's: the same object reads it, its functions too, and a copy of it does.
    const next = { transcript: { items: ["next"] }, reply: () => "next" };
    expect(current(next)).toBe(env);
    expect(env.transcript).toBe(next.transcript);
    expect(env.reply()).toBe("next");
    expect({ ...env }.transcript).toBe(next.transcript);
    expect(await letGo(old)).toBe(true);
  });

  it("lets go of the last value once there is nothing to read; the next reads as before", async () => {
    const current = createCurrent<{ transcript: object; reply: () => string }>();
    const env = (() => current({ transcript: { items: ["last"] }, reply: () => "last" }))();
    const last = new WeakRef(env.transcript);
    // The transcript went: nothing of it is held, and what was handed out reads nothing.
    expect(current(null)).toBeNull();
    expect(env.transcript).toBeUndefined();
    expect(await letGo(last)).toBe(true);
    const next = { transcript: { items: ["back"] }, reply: () => "back" };
    expect(current(next)).toBe(env);
    expect(env.reply()).toBe("back");
  });

  it("in the chat, lets it go once the transcript is gone, after the rows handed it have cleaned up", async () => {
    type Env = { transcript: object };
    const cleaned: unknown[] = [];
    let handed: Env | null = null;
    function Row({ env }: { env: Env }) {
      handed = env;
      useEffect(() => () => void cleaned.push(env.transcript), [env]);
      return null;
    }
    function Rows({ value }: { value: Env | null }) {
      const env = useCurrent(value);
      return env && createElement(Row, { env });
    }
    const transcript = { items: ["last"] };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(Rows, { value: { transcript } }));
    });
    await act(async () => renderer.update(createElement(Rows, { value: null })));
    // The rows' clean-up read the chat's last value; after it, what they were handed reads nothing.
    expect(cleaned).toEqual([transcript]);
    expect(handed!.transcript).toBeUndefined();
    act(() => renderer.unmount());
  });
});

describe("#55: the credentials' generation", () => {
  it("changes each time a credential is learned, not when a known one is read again", () => {
    const secrets = createSecrets();
    const at = generationOf(secrets.redact);
    secrets.learn("connection", JSON.stringify({ token: "bootstrap-token-51c0" }));
    expect(generationOf(secrets.redact)).toBe(at + 1);
    secrets.learn("connection", JSON.stringify({ token: "bootstrap-token-51c0" }));
    secrets.learn("settings", JSON.stringify({ token: "not-a-credential" }));
    expect(generationOf(secrets.redact)).toBe(at + 1);
    secrets.learn("deviceToken:wss://gateway.example", JSON.stringify({ token: "device-9e2d" }));
    expect(generationOf(secrets.redact)).toBe(at + 2);
    // A function no host made is always the same generation.
    expect(generationOf((text) => text)).toBe(0);
  });
});

const KEY = "agent:otto:disk-space";
const TASK = task({ key: KEY, botId: "otto", title: "Disk space", status: "running" });
const LINK = { connected: true, closed: false };
const RUN = "run-1";

describe("#55: each transcript item's rows, kept while what they're read from is the same", () => {
  /** The task's one run, changed by `change`. */
  const withRun = (activity: TaskActivity, change: (run: Run) => Partial<Run>): TaskActivity => ({
    ...activity,
    runs: activity.runs.map((run) => ({ ...run, ...change(run) })),
  });
  const COMMAND = { command: "du -sh /srv/media" };
  /** Your message and the bot's turn that calls `exec`, each read of them new objects. */
  const history = () => [
    said("user", "u1:0", "How big is the media folder?", { messageId: "u1" }),
    said(
      "assistant",
      "a1:1",
      [
        { kind: "text", text: "Checking.", messageId: "a1" },
        {
          kind: "tool-call",
          callId: "c1",
          name: "exec",
          argumentsText: JSON.stringify(COMMAND, null, 2),
          result: null,
        },
      ],
      { runId: RUN, messageId: "a1" },
    ),
  ];
  const items = history();
  // The gateway's map of tool servers, the same while it isn't read again.
  const NO_TOOLS = {};
  const transcriptOf = (activity: TaskActivity, shown = items): Transcript => ({
    ...activity,
    sessionKey: KEY,
    status: "ready",
    items: shown,
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: NO_TOOLS,
    loadedAt: 1,
  });
  // The run started, and its call to `exec` runs.
  const call = toolStep("c1", "exec", {
    argsText: stepText(JSON.stringify(COMMAND, null, 2)),
    args: COMMAND,
    startedAt: 1_002,
  });
  const activity: TaskActivity = {
    ...emptyActivity,
    runs: [newRun(RUN, { startedAt: 5_000, reportedStartAt: 1_001, steps: [call] })],
  };

  it("reads an item again only when it, its call's step or the connection changed", () => {
    const base = transcriptOf(activity);
    const first = chatRows(TASK, base, "Otto", 0, LINK);
    const byId = (all: typeof first, id: string) => all.find((row) => row.id.startsWith(id))!;
    expect(byId(first, "a1").kind).toBe("bot");
    expect(first.find((row) => row.kind === "action")).toBeDefined();

    // The reply streams: the run's text changes, its step doesn't. Every item row is the same.
    const streamed = withRun(activity, () => ({ text: "It is", textSource: "agent" }));
    const again = chatRows(TASK, { ...base, ...streamed }, "Otto", 0, LINK);
    for (const row of first.filter((each) => !["running"].includes(each.kind)))
      expect(again.find((each) => each.id === row.id)).toBe(row);

    // The call's output streams: its step changes, so its turn is read again; your message isn't.
    const output = withRun(streamed, (run) => ({
      steps: run.steps.map((step) => ({ ...step, output: stepText("12G\t/srv/media/films") })),
    }));
    const updated = chatRows(TASK, { ...base, ...output }, "Otto", 0, LINK);
    expect(byId(updated, "u1")).toBe(byId(first, "u1"));
    const action = updated.find((row) => row.kind === "action")!;
    expect(action).not.toBe(first.find((row) => row.kind === "action"));
    expect(action.kind === "action" && action.calls[0]!.partial).toBe("12G\t/srv/media/films");

    // The connection drops: the call is last seen, read again.
    const lost = chatRows(TASK, { ...base, ...output }, "Otto", 0, {
      connected: false,
      closed: false,
    });
    const seen = lost.find((row) => row.kind === "action")!;
    expect(seen.kind === "action" && seen.calls[0]!.lastSeen).toBe(true);

    // History read again gives new items: every row is read again, with the same words.
    const reread = chatRows(TASK, transcriptOf(output, history()), "Otto", 0, LINK);
    expect(byId(reread, "u1")).not.toBe(byId(updated, "u1"));
    expect(byId(reread, "u1")).toEqual(byId(updated, "u1"));
  });

  it("reads a bot's turn again when the reading's context or what a call's run says changes", () => {
    const turn = (transcript: Transcript) =>
      chatRows(TASK, transcript, "Otto", 0, LINK).find((row) => row.kind === "action")!;
    // Each one change from the one before: the gateway's map of tool servers, its tools, the bot's
    // workspace, each read again; then the run stops with its step as it was.
    const base = transcriptOf(activity);
    const tools = { ...base, mcpTools: {} };
    const builtin = { ...tools, builtinTools: ["exec"] };
    const workspace = { ...builtin, workspaceRoot: "/srv/otto" };
    const stopped = {
      ...workspace,
      runs: workspace.runs.map((run) => ({ ...run, state: "stopped" as const })),
    };
    // The run Raw names, with its step as it was: renamed only as the alias of the id history names.
    const renamed = {
      ...stopped,
      runs: stopped.runs.map((run) => ({ ...run, id: "run-2" })),
      queueAliases: { [RUN]: "run-2" },
    };
    [base, tools, builtin, workspace, stopped, renamed].reduce((was, next) => {
      const before = turn(was);
      expect(turn(was)).toBe(before);
      expect(turn(next)).not.toBe(before);
      return next;
    });
    const read = turn(renamed);
    expect(read.kind === "action" && read.calls[0]!.status).toBe("stopped");
  });

  it("draws the reply's row once its run ends, though the item is the same object", () => {
    const answer = "The library is the largest.";
    const shown = [
      said("user", "u9:0", "What is eating the space?", { messageId: "u9" }),
      said("assistant", "a9:1", [{ kind: "text", text: answer, messageId: "a9" }], {
        runId: RUN,
        messageId: "a9",
      }),
    ];
    // The run keyed to your message, as this client's own message is once history holds it.
    const keyed = (each: TaskActivity) => ({
      ...each,
      runs: each.runs.map((run) => ({
        ...run,
        anchorItemId: shown.findLast((item) => item.role === "user")!.id,
        anchorKeyed: true as const,
      })),
    });
    // The run has written its whole reply, and not ended.
    const run: TaskActivity = {
      ...emptyActivity,
      runs: [
        newRun(RUN, {
          text: answer,
          textSource: "agent",
          textItemId: "s:0",
          textAfter: { call: null },
          startedAt: 5_000,
        }),
      ],
    };
    const bubbles = (each: TaskActivity) =>
      chatRows(TASK, transcriptOf(keyed(each), shown), "Otto", 0, LINK)
        .filter((row) => row.kind === "bot")
        .map((row) => row.kind === "bot" && [row.id, row.text]);
    // While it runs, the reply is the live row alone; once it ends, history's row is.
    expect(bubbles(run)).toEqual([[`live:${RUN}`, answer]]);
    const ended = bubbles(
      withRun(run, () => ({ state: "completed", textComplete: true, endedAt: 1_003 })),
    );
    expect(ended).toHaveLength(1);
    expect(ended[0]).toEqual([expect.stringMatching(/^a9/), answer]);
  });
});

describe("#5524: createKeyedDrawn for lazy virtualized lists", () => {
  it("#5524: keeps cached entries across partial draws and releases pruned or cleared keys", async () => {
    const cache = createKeyedDrawn<{ id: string }>();
    let draws = 0;
    const rowA = { id: "a", text: "one" };
    const rowB = { id: "b", text: "two" };
    const madeA = cache.draw("a", rowA, [1], () => ({ id: `a:${++draws}` }));
    const madeB = cache.draw("b", rowB, [1], () => ({ id: `b:${++draws}` }));
    // Unchanged row returns the same element even when other keys are not drawn in the same pass.
    expect(cache.draw("a", rowA, [1], () => ({ id: `a:${++draws}` }))).toBe(madeA);
    expect(draws).toBe(2);

    // Pruning drops removed keys while preserving active ones.
    const refB = new WeakRef(madeB);
    cache.keep(new Set(["a"]));
    expect(cache.draw("a", rowA, [1], () => ({ id: `a:${++draws}` }))).toBe(madeA);
    expect(draws).toBe(2);
    expect(cache.draw("b", rowB, [1], () => ({ id: `b:${++draws}` }))).not.toBe(refB.deref());
    expect(draws).toBe(3);

    cache.clear();
    expect(cache.draw("a", rowA, [1], () => ({ id: `a:${++draws}` }))).not.toBe(madeA);
  });
});
