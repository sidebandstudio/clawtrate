// What the service is told of a run that ends with no answer in its place (#4187): why, in one of a
// few words of the engine's own, so the person reads there what they can do. Stand-ins only.
import { FolderSettingsError, type ScriptStep } from "@clawtrate/agents";
import type { ChatFailed, ChatSend } from "@clawtrate/core/chat-service";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { CANT_ONLY_ANSWER, CANT_USE_SIGN_IN, ONLY_ANSWERS_HERE } from "../src/chat/work.ts";
import { noSubscriptionLine } from "../src/turns/commands.ts";
import {
  chatEngine,
  chatService,
  CHANNEL,
  DIRECT,
  soon,
  steppedClock,
} from "./chat-service-stand-in.ts";

type Failure = Extract<ScriptStep, { type: "end"; outcome: "failed" }>["failure"];
/** What a program may say as it fails. None of it is for the service. */
const PRIVATE = `canary ${["", "Users", "someone"].join("/")} someone@example.com`;
const fails = (failure: Failure): ScriptStep[] => [{ type: "end", outcome: "failed", failure }];
const HOUR = 60 * 60_000;
/** On a whole second, as a program gives it. */
const RESETS = Math.ceil((Date.now() + 2 * HOUR) / 1000) * 1000;

const endings = (sends: readonly ChatSend[]) =>
  sends.flatMap(({ what }) => (what.as === "status" ? [what] : []));
const failed = (why: ChatFailed["why"], until?: number) => ({
  as: "status",
  status: "failed",
  why,
  ...(until !== undefined && { until }),
});

/** One message whose run ends as `steps` say, and what the service then was asked to show. */
async function asked(steps: readonly ScriptStep[], placeId = DIRECT.placeId, over: object = {}) {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => steps });
  const linkId = await engine.link(placeId);
  service.deliver(linkId, { threadId: "100.1", ...over });
  await soon(() => expect(endings(service.sends)).toHaveLength(1));
  return { engine, linkId, service, said: () => endings(service.sends) };
}

it.each<[string, Failure, object]>([
  [
    "a usage limit whose end is known",
    { kind: "usage_limit", resetsAt: new Date(RESETS).toISOString(), message: PRIVATE },
    failed("limit", RESETS),
  ],
  ["a usage limit with no time", { kind: "usage_limit", message: PRIVATE }, failed("limit")],
  [
    "a usage limit that is over by now",
    { kind: "usage_limit", resetsAt: new Date(RESETS - 3 * HOUR).toISOString() },
    failed("again"),
  ],
  ["a sign-out", { kind: "not_signed_in", message: PRIVATE }, failed("signed-out")],
  ["a model that isn't there", { kind: "model_refused", message: PRIVATE }, failed("model")],
  ["a program that isn't there", { kind: "not_found", message: PRIVATE }, failed("look")],
  [
    "a rule its program can't keep",
    { kind: "other", rulesNotHeld: true, message: PRIVATE },
    failed("look"),
  ],
  ["anything else", { kind: "other", message: PRIVATE }, failed("again")],
])("#4187: a run that fails is told of once, with what to do: %s", async (_, failure, told) => {
  const { said, service } = await asked(fails(failure));
  expect(said()).toEqual([told]);
  expect(JSON.stringify(service.calls)).not.toContain("canary");
  expect(service.texts()).toEqual([]);
});

it("#4187: a program that doesn't start as one that only answers is said to need a look in Clawtrate, where its task says what to change", async () => {
  const { engine, said } = await asked(fails({ kind: "other", notLimited: true }));
  expect(said()).toEqual([failed("look")]);
  const { turns } = await engine.snapshot(engine.tasks()[0]!.id);
  expect(turns).toMatchObject([{ status: "failed", failureMessage: CANT_ONLY_ANSWER }]);
});

it.each([
  {
    what: "a key from apiKeyHelper",
    by: { byKeyHelper: true },
    why: "look",
    kind: "other",
    line: CANT_USE_SIGN_IN,
    then: "ready",
  },
  // The program goes on calling one that ended signed in.
  {
    what: "a claude.ai sign-in that ended",
    by: { plan: "max" },
    why: "signed-out",
    kind: "not-signed-in",
    line: "canary ",
    then: "not-signed-in",
  },
] as const)(
  "#9306: a run refused for its sign-in, with the person's settings left out, where its program has $what",
  async ({ by, why, kind, line, then }) => {
    const service = await chatService();
    const engine = await chatEngine(service, {
      look: async () => ({ found: true, signedIn: true, ...by }),
      answer: () => fails({ kind: "not_signed_in", withoutSettings: true, message: PRIVATE }),
    });
    const linkId = await engine.link();
    /** What the app shows of it, from a look of its own, which comes some seconds after the last. */
    const state = async () => {
      engine.clock.advance(6_000);
      const { value } = await engine.ask("call", "agents.look");
      const { agents } = value as { agents: { agent: string; state: string }[] };
      return agents.find(({ agent }) => agent === "codex")?.state;
    };
    expect(await state()).toBe("ready");
    // Refused again after a look, a sign-in counts as ended.
    for (const [threadId, after] of [
      ["100.1", "ready"],
      ["100.2", then],
    ] as const) {
      const told = endings(service.sends).length;
      service.deliver(linkId, { threadId });
      await soon(() => expect(endings(service.sends)).toHaveLength(told + 1));
      expect(await state()).toBe(after);
    }
    expect(endings(service.sends)).toEqual([failed(why), failed(why)]);
    expect(JSON.stringify(service.calls)).not.toContain("canary");
    const turns = [];
    for (const { id } of engine.tasks()) turns.push(...(await engine.snapshot(id)).turns);
    expect(turns).toHaveLength(2);
    for (const turn of turns)
      expect(turn).toMatchObject({
        failureKind: kind,
        failureMessage: expect.stringContaining(line),
      });
  },
);

it("#9542: a run refused for a sign-in it can't use is marked as said in the engine's own words", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    look: async () => ({ found: true, signedIn: true, byKeyHelper: true }),
    answer: () => fails({ kind: "not_signed_in", withoutSettings: true, message: PRIVATE }),
  });
  await engine.ask("call", "agents.look");
  service.deliver(await engine.link(), { threadId: "100.1" });
  await soon(() => expect(endings(service.sends)).toEqual([failed("look")]));
  const { turns } = await engine.snapshot(engine.tasks()[0]!.id);
  const own = { failureMessage: CANT_USE_SIGN_IN, failureDetail: CANT_USE_SIGN_IN };
  expect(turns).toMatchObject([{ failureKind: "other", ...own }]);
});

const ELSEWHERE = "takes its settings from another computer";
it.each([
  { where: "a direct message", place: DIRECT, own: true },
  { where: "a channel", place: CHANNEL, own: true },
  { where: "a direct message", place: DIRECT, own: false },
  { where: "a channel", place: CHANNEL, own: false },
])(
  "#9542: in $where, one that fails the same way again is said to need a look in Clawtrate, any other to be asked again, and why stays in Clawtrate (own words: $own)",
  async ({ place, own }) => {
    const service = await chatService();
    const error = own
      ? new FolderSettingsError("elsewhere")
      : new Error(`Its folder ${ELSEWHERE}. ${PRIVATE}`);
    const engine = await chatEngine(service, {
      can: () => ({ asksEveryTime: true, ownFolderOnly: true }),
      program: { openSession: () => Promise.reject(error) },
    });
    const linkId = await engine.link(place.placeId);
    if (place === DIRECT) {
      await engine.call("use", { linkId, on: true });
      await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
    }
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(endings(service.sends)).toEqual([failed(own ? "look" : "again")]));
    const { turns } = await engine.snapshot(engine.tasks()[0]!.id);
    expect(turns).toMatchObject([{ failureMessage: expect.stringContaining(ELSEWHERE) }]);
    for (const words of [ELSEWHERE, "canary"])
      expect(JSON.stringify(service.calls)).not.toContain(words);
    expect(service.texts()).toEqual([]);
    expect(service.cards()).toEqual([]);
  },
);

it("#4187: a run that fails in a channel is told of the same way", async () => {
  const { said, service } = await asked(
    fails({ kind: "not_signed_in", message: PRIVATE }),
    CHANNEL.placeId,
  );
  expect(said()).toEqual([failed("signed-out")]);
  expect(service.cards()).toEqual([]);
});

it.each([
  { what: "only answer", work: false, can: { answersOnly: undefined } },
  // Its program went back to an older one.
  { what: "do real work", work: true, can: { asksEveryTime: "needs-update" } },
])(
  "#4187: a bot whose agent can't $what there any more says to look in Clawtrate, not to ask again",
  async ({ work, can }) => {
    const service = await chatService();
    let now: object = {};
    const engine = await chatEngine(service, { can: () => now });
    const linkId = await engine.link();
    if (work) {
      await engine.call("use", { linkId, on: true });
      await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
    }
    now = can;
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(endings(service.sends)).toEqual([failed("look")]));
    expect(service.texts()).toEqual([]);
  },
);

it.each([
  {
    what: "works on another computer now",
    now: `INSERT INTO devices (id, name, scopes_json, token_hash, created_at, last_seen_at, claimed)
        VALUES ('mac-2', 'Mac', '["work"]', 'hash', 0, ${Date.now()}, 1);
      UPDATE bots SET works_on = 'mac-2', subscription_chosen = 0`,
    line: ONLY_ANSWERS_HERE,
  },
  // The computer it worked on was removed.
  {
    what: "has no subscription chosen",
    now: "UPDATE bots SET subscription_chosen = 0",
    line: noSubscriptionLine("Maple"),
  },
])(
  "#4187: a bot linked before that $what says to look in Clawtrate, not to ask again",
  async ({ now, line }) => {
    const service = await chatService();
    const first = await chatEngine(service);
    const linkId = await first.link();
    await first.close();
    const db = new DatabaseSync(join(first.home, "record.sqlite"));
    db.exec(now);
    db.close();
    const engine = await chatEngine(service, { home: first.home });
    await soon(() => expect(engine.links()?.reachable).toBe(true));
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(endings(service.sends)).toEqual([failed("look")]));
    const { turns } = await engine.snapshot(engine.tasks()[0]!.id);
    expect(turns).toMatchObject([{ status: "failed", failureMessage: line }]);
    expect(engine.opened).toEqual([]);
  },
);

it("#4187: a run that ends without a word is told of too", async () => {
  const { said } = await asked([{ type: "pause", ms: 1 }]);
  expect(said()).toEqual([failed("again")]);
});

it("#5898: a missing file alone gives no answer to post", async () => {
  const { service, said } = await asked([{ type: "pause", ms: 1 }], DIRECT.placeId, {
    files: [{ id: "F1", name: "notes.txt", type: "", size: 0, unreadable: true }],
  });
  expect(said()).toEqual([failed("again")]);
  expect(service.texts()).toEqual([]);
});

it("#4187: an answer that couldn't be posted is said to be in Clawtrate", async () => {
  const service = await chatService();
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  const engine = await chatEngine(service);
  service.deliver(await engine.link());
  await soon(() => expect(endings(service.sends)).toEqual([failed("kept")]));
});

it.each(["there", "in Clawtrate"])(
  "#4187: a run its person stops says nothing more, also when its program doesn't take that (%s)",
  async (where) => {
    const service = await chatService();
    const engine = await chatEngine(service, {
      stoppable: false,
      answer: () => [{ type: "pause", ms: 60_000 }],
    });
    const linkId = await engine.link();
    service.deliver(linkId, { threadId: "100.1" });

    const turn = async () => (await engine.snapshot(engine.tasks()[0]!.id)).turns[0];
    await soon(async () => expect((await turn())?.status).toBe("running"));
    if (where === "there") service.deliver(linkId, { kind: "stop", threadId: "100.1" } as never);
    else await engine.ask("command", "turn.stop", { turnId: (await turn())!.id });
    await soon(async () => expect((await turn())?.status).toBe("failed"));
    await soon(() => expect(endings(service.sends)).toEqual([{ as: "status", status: "done" }]));
  },
);

/** A run that fails while the service is away, so nothing of it is said yet. */
async function unsaid() {
  const service = await chatService();
  let first = true;
  const engine = await chatEngine(service, {
    answer: () => {
      if (!first) return "The light is on.";
      first = false;
      service.away = true;
      service.cut();
      return [
        { type: "pause", ms: 300 },
        { type: "end", outcome: "failed", failure: { kind: "not_signed_in" } },
      ];
    },
  });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1" });
  await soon(async () => {
    const [task] = engine.tasks();
    expect((await engine.snapshot(task!.id)).turns).toMatchObject([{ status: "failed" }]);
  });
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  service.away = false;
  const said = () => endings(service.sends.filter(({ threadId }) => threadId === "100.1"));
  expect(said()).toEqual([]);
  return { engine, linkId, said, service };
}

it("#4187: a run is not told of once another bot answers there", async () => {
  const { engine, linkId, said } = await unsaid();
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  engine.clock.advance(60_000);
  await soon(() => expect(said()).toEqual([{ as: "status", status: "done" }]));
});

it("#4187: a run that failed while the service was away is told of once, however often the engine starts", async () => {
  const { engine, linkId, said, service } = await unsaid();
  await engine.close();
  for (const starts of [1, 2]) {
    const next = await chatEngine(service, { home: engine.home });
    await soon(() => expect(next.links()?.reachable).toBe(true));
    // Once a new message is answered, whatever was to be said before it has been.
    service.deliver(linkId, { threadId: "200.1" });
    await soon(() => expect(service.texts()).toHaveLength(starts));
    expect(said()).toEqual([failed("signed-out")]);
    await next.close();
  }
});

it("#4187: why there is no answer, said on a line that is cut, is said again as the same one", async () => {
  const { engine, said, service } = await unsaid();
  let lost = false;
  service.sending = () => {
    if (lost) return { outcome: "posted" };
    lost = true;
    return "lost";
  };
  engine.clock.advance(60_000);
  await soon(() => expect(said()).toHaveLength(1));
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(60_000);
  await soon(() => expect(said()).toEqual([failed("signed-out"), failed("signed-out")]));
  // The service takes an id once, so the person reads it once.
  expect(new Set(service.sends.map(({ sendId }) => sendId)).size).toBe(1);
});

it("#4187: the engine after it says that again too, as the same one and of its own time", async () => {
  const { engine, said, service } = await unsaid();
  service.sending = () => "lost";
  engine.clock.advance(60_000);
  await soon(() => expect(said()).toHaveLength(1));
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  await engine.close();
  service.sending = () => ({ outcome: "posted" });
  // The service takes nothing said more than half a day before.
  const clock = steppedClock();
  clock.advance(13 * HOUR);
  service.ahead += 13 * HOUR;
  await chatEngine(service, { home: engine.home, clock });
  await soon(() => expect(said()).toEqual([failed("signed-out"), failed("signed-out")]));
  const [first, again] = service.sends;
  expect(again!.sendId).toBe(first!.sendId);
  expect(again!.at - first!.at).toBeGreaterThan(12 * HOUR);
});
