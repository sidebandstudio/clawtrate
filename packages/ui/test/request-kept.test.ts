// A new bot's first request is kept for its bot, by the bot's id and when its engine made it, from
// the moment the bot is made until its engine has the request (#6638). Each start reads a fresh copy
// of the modules, on the storage the one before left. Every name is made up.
import { initialState, randomId, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement } from "react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { useWithRequest } from "../src/bots/request-shown.ts";
import type { Became } from "../src/kept-sends.ts";
import { act, create as draw } from "./rail-harness.ts";

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  key: (at: number) => [...storage.keys()][at] ?? null,
  get length() {
    return storage.size;
  },
});
/** What the window that runs now holds: it ends with that window. */
const held = new Set<string>();
vi.stubGlobal("navigator", {
  locks: {
    async request(name: string, ...rest: unknown[]) {
      const work = rest.at(-1) as (lock: object | null) => unknown;
      if (held.has(name)) return work(null);
      held.add(name);
      await work({ name });
      held.delete(name);
    },
  },
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => storage.clear());

const start = async () => {
  vi.resetModules();
  held.clear();
  const [request, first, sends, forms] = await Promise.all([
    import("../src/bots/request-kept.ts"),
    import("../src/bots/first-request-window.ts"),
    import("../src/kept-sends.ts"),
    import("../src/bots/bot-forms.ts"),
  ]);
  return { ...request, ...first, ...sends, ...forms };
};
type Start = Awaited<ReturnType<typeof start>>;

const ASKED = "Count the seed trays.";
const MOSS = { on: "e1", botId: "moss", made: 5 };
const CHAT = "engine:e1|agent:moss:main";
const stamp = { gatewayId: "e1", target: 1 };
const saved = () => [...storage.values()].filter((each) => each.includes(ASKED));

/** What the bot's chat gets of it at that start, with what its engine says of each id. */
async function recovered(app: Start, found: "sent" | "not-sent" | "unsure", chat = CHAT) {
  const [asked, back]: [string[], string[]] = [[], []];
  const stop = app.recoverSends(
    [chat],
    true,
    async ({ id }) => {
      asked.push(id);
      return { found } as Became;
    },
    ({ text }, became) => {
      if (became.found !== "sent") back.push(text);
      return null;
    },
    () => {},
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  stop();
  return { asked, back };
}

it("#6638: a request its engine never had is back in its own bot's chat at the next start, once", async () => {
  const createId = randomId();
  const at = await start();
  const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: createId })!;
  at.keepRequest(MOSS, ask);
  // This start sends it itself.
  expect(await recovered(at, "not-sent")).toEqual({ asked: [], back: [] });

  const next = await start();
  expect(await recovered(next, "not-sent", "engine:e1|agent:fern:main")).toEqual({
    ...{ asked: [], back: [] },
  });
  const id = `message-send:${createId.replaceAll("-", "")}`;
  expect(await recovered(next, "not-sent")).toEqual({ asked: [id], back: [ASKED] });
  expect(await recovered(await start(), "not-sent")).toEqual({ asked: [], back: [] });
  expect(saved()).toEqual([]);
});

it("#6638: a request its engine had, its answer lost with the app, isn't given back", async () => {
  const at = await start();
  at.keepRequest(MOSS, at.firstRequestAsk("moss", ASKED, stamp, { id: randomId() }));
  expect(await recovered(await start(), "sent")).toMatchObject({ back: [] });
  expect(saved()).toEqual([]);
});

it("#6638: a request sent, taken away or put in the message field is kept no more", async () => {
  const at = await start();
  const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: randomId() })!;
  at.keepRequest(MOSS, ask);
  expect(saved()).toHaveLength(1);
  // Pressed again after a refusal, it is another send to the engine, and is kept once.
  const again = at.requestAgain({ ...ask, state: "unasked" });
  expect(again.id).toMatch(/^message-send:[0-9a-f]{32}$/);
  expect(again.id).not.toBe(ask.id);
  expect(saved()).toHaveLength(1);
  at.requestOver(again.id);
  expect(storage.size).toBe(0);
});

it("#6638: a bot made again under the same id never gets the request of the one before", async () => {
  const at = await start();
  at.keepRequest(MOSS, at.firstRequestAsk("moss", ASKED, stamp, { id: randomId() }));
  const next = await start();
  next.endRequests("e2", [{ id: "moss", createdAt: 9 }]);
  next.endRequests("e1", [{ id: "moss", createdAt: 5 }]);
  expect(saved()).toHaveLength(1);
  next.endRequests("e1", [{ id: "moss", createdAt: 9 }]);
  expect(await recovered(next, "not-sent")).toEqual({ asked: [], back: [] });
});

it("#6638: a request nobody can say of stays apart from the field until its engine can, under the id it had", async () => {
  const at = await start();
  const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: randomId() })!;
  at.keepRequest(MOSS, ask);
  // Its answer was that it may have arrived: pressed again, it is the same message.
  expect(at.requestLeft(ask.id)).toBe(true);
  expect(at.requestAgain({ ...ask, state: "unasked", unsure: true }).id).toBe(ask.id);
  const rows = (app: Start) =>
    app.waitingSends([CHAT]).map(({ send, unsure }) => [send.id, send.said.title, unsure]);
  const row = [ask.id, "We couldn't confirm this was sent.", true];
  expect(rows(at)).toEqual([row]);
  // Two starts of an engine that can't say.
  for (const app of [await start(), await start()]) {
    expect(await recovered(app, "unsure")).toEqual({ asked: [ask.id], back: [] });
    expect(rows(app)).toEqual([row]);
  }
  // Sent again, and nobody can say of that either; then its engine has it.
  const last = await start();
  const [{ name, send }] = last.waitingSends([CHAT]) as [ReturnType<Start["waitingSends"]>[0]];
  await last.sendUnsure(name, send, async () => false);
  expect(rows(last)).toEqual([row]);
  await last.sendUnsure(name, send, async () => true);
  expect(storage.size).toBe(0);
});

it("#6638: a request nobody could say of goes to the field once its engine never had it, and nowhere once it had", async () => {
  for (const [found, back] of [
    ["not-sent", [ASKED]],
    ["sent", []],
  ] as const) {
    const at = await start();
    const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: randomId() })!;
    at.keepRequest(MOSS, ask);
    at.requestLeft(ask.id);
    expect(await recovered(await start(), found)).toEqual({ asked: [ask.id], back });
    expect(storage.size).toBe(0);
  }
});

const FORM = {
  ...{ id: "0f0e0d0c-0b0a-4908-8706-050403020100", name: "Moss", job: "Waters the beds" },
  ...{ request: ASKED, permissions: "ask", account: "opencode:opencode" },
  ...{ model: "opencode/fern-free", effort: "low" },
};
const CREATE = { id: "c1", provider: "opencode", request: ASKED };
const IDS = `message-send:${FORM.id.replaceAll("-", "")}`;

it("#6638: a request keeps the id of its form from the form through Create, its bot and another start", async () => {
  const at = await start();
  at.pressForm("e1", FORM, CREATE);
  const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: CREATE.id, form: FORM.id })!;
  expect(ask).toMatchObject({ id: IDS, form: FORM.id });
  at.formMade("e1", FORM.id, MOSS, ask);
  // Kept for its bot, and its form gone.
  expect(saved()).toHaveLength(1);
  expect((await start()).pressedForms("e1")).toEqual([]);
  // The app ended between the two: found by the same id, it is kept once.
  const next = await start();
  next.pressForm("e1", FORM, CREATE);
  const third = await start();
  expect(third.requestFound(MOSS, IDS, ASKED)).toBe(true);
  expect([...storage.keys()].filter((key) => key.includes("draft-sending"))).toHaveLength(1);
  expect(await recovered(third, "sent")).toEqual({ asked: [IDS], back: [] });
});

it("#6638: words Create alone left unsent have their form's id too, and an edit beside a sent request one of its own", async () => {
  const at = await start();
  expect(at.unsentDraft("moss", "", ASKED, FORM.id)).toMatchObject({ id: IDS, form: FORM.id });
  const edit = at.unsentDraft("moss", ASKED, "Count them twice.", FORM.id);
  expect(edit?.id).toMatch(/^message-send:[0-9a-f]{32}$/);
  expect(edit?.id).not.toBe(IDS);
});

it("#6638: with no room to keep a request for its bot its form stands, and says under which id it goes after a refusal", async () => {
  const at = await start();
  at.pressForm("e1", FORM, CREATE);
  const { setItem } = localStorage;
  localStorage.setItem = (key, value) => {
    if (key.includes("draft-sending")) throw new Error("no room");
    setItem(key, value);
  };
  const ask = at.firstRequestAsk("moss", ASKED, stamp, { id: CREATE.id, form: FORM.id })!;
  at.formMade("e1", FORM.id, MOSS, ask);
  const again = at.requestAgain({ ...ask, state: "unasked" });
  expect(again.id).not.toBe(ask.id);
  localStorage.setItem = setItem;
  const [form] = (await start()).pressedForms("e1");
  expect(form).toMatchObject({ id: FORM.id, create: CREATE, send: again.id });
});

it("#6638: clearing Moss after its lookup leaves Fern, with the same job and question", async () => {
  const at = await start();
  at.pressForm("e1", FORM, CREATE);
  const next = await start();
  next.saveForm("e1", { ...FORM, id: "b", name: "Fern", permissions: "full" });
  next.endForm("e1", FORM.id);
  const third = await start();
  expect(third.takeForm("e1")).toMatchObject({
    ...{ name: "Fern", request: ASKED, permissions: "full" },
  });
});

it("#6638: an OpenCode Create that made no bot has all its choices at every start", async () => {
  (await start()).pressForm("e1", FORM, CREATE);
  (await start()).freeForm("e1", FORM.id);
  for (let each = 0; each < 3; each += 1) {
    const app = await start();
    const form = app.takeForm("e1");
    expect(form).toMatchObject(FORM);
    app.saveForm("e1", form!);
  }
  expect([...storage.values()].join()).not.toContain("freeModelChoice");
});

it.each([
  ["with a question in each", ASKED, "Sort the seed packets."],
  ["with no question", "", ""],
])(
  "#6638: a form whose Create never went is whole at the next start, whatever bot another form made, %s",
  async (_, mossAsks, fernAsks) => {
    const starters = ["sol"];
    const picked = { provider: "opencode", model: FORM.model, effort: "low" };
    const named = { firstOpenCodeModel: FORM.model, firstOpenCodeEffort: "low" };
    const moss = { ...FORM, ...named, starters, picked, request: mossAsks };
    const fern = { ...FORM, id: randomId(), name: "Fern", request: fernAsks, permissions: "full" };
    const at = await start();
    const press = (form: typeof FORM, standing: ReturnType<Start["keptAttempt"]>) => {
      const { name, job, account, model, effort, request } = form;
      const permissions = form.permissions as "full" | "ask";
      const choices = { name, job, account, model, effort, permissions, provider: "opencode" };
      const tried = at.attemptFor(standing, request, [], "e1", choices, false, "", form.id);
      const create = { id: tried.id, provider: "opencode", request };
      at.pressForm("e1", { ...form, freeModelChoice: "chosen" }, create);
      return tried;
    };
    at.attemptAfter(
      press(moss, null),
      new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      ),
    );
    const sent = press(fern, at.keptAttempt("e1"));
    const bot = { on: "e1", botId: "fern", made: 6 };
    at.formMade("e1", fern.id, bot, at.firstRequestAsk("fern", fernAsks, stamp, sent));
    at.attemptDone(sent, false, true);

    // The app ends, and its engine is asked about what is left.
    const next = await start();
    const { useHeldCreates } = await import("../src/bots/held-creates.ts");
    const read = { gatewayId: "e1", target: 1, connectedAt: 9 };
    const state: ClawtrateState = {
      ...initialState,
      connection: {
        ...{ ...initialState.connection, ...read, status: "connected", engine: true },
        ...{ canOperate: true, canManage: true },
      },
      discovery: { ...initialState.discovery, botsRead: read },
    };
    const bridge = {
      ...{ getState: () => state, send: async () => {} },
      invoke: async ({ commandId }: { commandId: string }) => {
        if (commandId !== sent.id) throw new Error("A bot needs a name.");
        return { botId: "fern", missing: [], createdAt: 6 };
      },
    } as unknown as ClawtrateBridge;
    const View = () => (useHeldCreates(bridge, state), null);
    let tree!: ReturnType<typeof draw>;
    await act(async () => {
      tree = draw(createElement(View));
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    await act(async () => tree.unmount());

    const { back } = await recovered(next, "not-sent", "engine:e1|agent:fern:main");
    const form = next.takeForm("e1");
    expect({ back, form }).toMatchObject({ back: fernAsks ? [fernAsks] : [], form: moss });
    next.saveForm("e1", form!);
    expect((await start()).takeForm("e1")).toMatchObject(moss);
    expect([...storage.values()].join()).not.toContain("freeModelChoice");
  },
);

it("#6638: another window still finishing a form's Create isn't asked over", async () => {
  (await start()).pressForm("e1", FORM, CREATE);
  const next = await start();
  let asks = 0;
  const ask = async () => void (asks += 1);
  held.add(`clawtrate.creating.${FORM.id}`);
  await next.askedAlone(FORM.id, ask);
  expect(asks).toBe(0);
  held.clear();
  await next.askedAlone(FORM.id, ask);
  expect(asks).toBe(1);
});

it("#6639: a request shows as being sent until the chat has it, and not once it wasn't sent", async () => {
  type Args = Parameters<typeof useWithRequest>;
  let chat: ReturnType<typeof useWithRequest>;
  const View = ({ args }: { args: Args }) => {
    chat = useWithRequest(...args);
    return null;
  };
  let tree!: ReturnType<typeof draw>;
  const show = async (...args: Args) =>
    act(async () => {
      const view = createElement(View, { args });
      if (tree) tree.update(view);
      else tree = draw(view);
    });
  const main = (key: string) => ({ key, botId: "moss", isMain: true }) as NonNullable<Args[1]>;
  const ask = { state: "send" as const, request: ASKED, id: "m1" };
  const rows = () => (chat?.outbox ?? []).map(({ id, text, status }) => [id, text, status]);
  const pending = [["m1", ASKED, "sending"]];
  // Before the bot's tasks are listed, and before its chat is read.
  await show(undefined, main("agent:moss:main"), ask);
  expect(rows()).toEqual(pending);
  expect(chat?.status).toBe("loading");
  type Chat = ClawtrateState["transcripts"][string];
  const read = { ...chat!, sessionKey: "t1", status: "ready", outbox: [] } as Chat;
  await show(read, main("t1"), ask);
  expect(rows()).toEqual(pending);
  // Answered, and its message not here yet.
  await show(read, main("t1"), null);
  expect(rows()).toEqual(pending);
  // The host's own row, then its record: it is drawn once throughout.
  const going = { ...read, outbox: [{ ...chat!.outbox[0]!, onItsWay: true as const }] };
  await show(going, main("t1"), null);
  expect(chat).toBe(going);
  await show(read, main("t1"), null);
  expect(chat).toBe(read);
  // Another one that isn't sent: its line says so instead.
  await show(read, main("t1"), { ...ask, id: "m2" });
  expect(rows()).toHaveLength(1);
  await show(read, main("t1"), { ...ask, id: "m2", state: "unasked" });
  expect(chat).toBe(read);
  await act(async () => tree.unmount());
});

it("#6639: a request goes from its chat by its ids alone: another message with its words leaves it", async () => {
  const { requestSentAs } = await import("../src/bots/request-kept.ts");
  const { useWithRequest: use } = await import("../src/bots/request-shown.ts");
  let chat: ReturnType<typeof use>;
  type Args = Parameters<typeof use>;
  const View = ({ args }: { args: Args }) => {
    chat = use(...args);
    return null;
  };
  const task = { key: "t1", botId: "moss", isMain: true } as NonNullable<Args[1]>;
  let tree!: ReturnType<typeof draw>;
  const show = async (given: Args[0], ask: Args[2]) =>
    act(async () => {
      const view = createElement(View, { args: [given, task, ask] });
      if (tree) tree.update(view);
      else tree = draw(view);
    });
  await show(undefined, { state: "send", request: ASKED, id: "m7" });
  const said = (messageId: string) =>
    ({ id: messageId, messageId, role: "user", blocks: [{ kind: "text", text: ASKED }] }) as never;
  const read = { ...chat!, status: "ready", outbox: [], items: [said("x1")] } as NonNullable<
    Args[0]
  >;
  await show(read, null);
  expect(chat?.outbox.map(({ id }) => id)).toEqual(["m7"]);
  // The host said which of its messages it is.
  requestSentAs("m7", "x2");
  const both = { ...read, items: [said("x1"), said("x2")] };
  await show(both, null);
  expect(chat).toBe(both);
  await act(async () => tree.unmount());
});
