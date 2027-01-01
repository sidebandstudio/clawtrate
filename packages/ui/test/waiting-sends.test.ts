// A message that came back and waits for its box to be free stands in its chat (#5864), with why, and
// can be copied or deleted there. The real rows; the bridge is a stand-in.
import { randomUUID } from "node:crypto";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BACK } from "../../engine-client/src/client.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CAME_BACK } from "../src/Composer.tsx";
import { recoverSends, type KeptSend } from "../src/kept-sends.ts";
import { OpenSettings } from "../src/settings-close.ts";
import { useWaitingSends, WaitingSends } from "../src/WaitingSends.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
/** Whether the storage has room for this. */
let room = (_value: string) => true;
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if (!room(value)) throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
  room = () => true;
});

const SENDING = "clawtrate.draft-sending.";
const sendings = () =>
  [...kept].flatMap(([name, value]) =>
    name.startsWith(SENDING) ? [JSON.parse(value) as KeptSend] : [],
  );
/** An engine of the test's own, by the id a linked chat's address takes. */
const engineId = () => randomUUID();
const JUNIPER = { botId: "juniper", name: "Juniper", insert: "@Juniper" };
const WHY = {
  title: "Couldn't send this message.",
  reason: "The connection was lost. Your message is back here.",
};
/** What the row says of it: where the message goes, it says itself. */
const REASON = "The connection was lost.";
/** One that is back in the chat `t1` of `engine` and waits there. */
const waits = (engine: string, more: Partial<KeptSend> = {}) => {
  const send = { id: "send-1", at: 1, emptied: true, text: "Water the beds", handTo: null };
  const all = {
    ...send,
    ...(!more.unsure && { said: WHY }),
    chips: [],
    tasks: [],
    files: [],
    quotes: [],
    ...more,
  };
  kept.set(`${SENDING}engine:${engine}|t1|${all.id}`, JSON.stringify(all));
};
const file = (id: string, name: string) => {
  const mimeType = "application/pdf";
  return { name, mimeType, bytes: 9, info: { id, fileName: name, mimeType, sizeBytes: 9 } };
};

/** The rows of the chat `t1`, on a bridge that answers with `take`. */
async function rows(
  engine: string,
  take: (command: BridgeCommand) => unknown = () => ({ found: "not-sent" }),
  {
    box = true,
    connected = true,
    inChat = [] as readonly string[],
    retryTargets = true,
    sendsAsRun = false,
    openSettings = null as ((section?: string) => void) | null,
    hidden = false,
  } = {},
) {
  const sent: BridgeCommand[] = [];
  const announced: string[] = [];
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "linkTasks")
      return command.keys.map((key) => ({ link: { gateway: engine, key }, title: "Beds" }));
    sent.push(command);
    return take(command);
  };
  const connection = {
    ...initialState.connection,
    gatewayId: engine,
    engine: true,
    retryTargets,
    sendsAsRun,
  };
  const bindings = [{ botId: "ada", provider: "codex", account: "codex:my-plan" }];
  const state = {
    ...initialState,
    connection,
    ...(!hidden && { workMachines: [] }),
    accounts: { ...initialState.accounts, bindings },
  } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const keys = [`engine:${engine}|t1`];
  const Rows = () =>
    createElement(WaitingSends, {
      waiting: useWaitingSends(keys, (id) => inChat.includes(id)),
      ...{
        taskKey: "t1",
        keys,
        box,
        connected,
        bot: { id: "ada", ...(!hidden && { worksOn: "office" }) },
      },
      onAnnounce: (words: string) => void announced.push(words),
    });
  let tree!: ReturnType<typeof create>;
  await act(
    async () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(OpenSettings.Provider, {
            value: openSettings,
            children: createElement(Rows),
          }),
        }),
      )),
  );
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  await settled();
  const all = () => tree.root.findAllByProps({ "data-testid": "waiting-send" });
  const buttons = () =>
    tree.root
      .findAllByProps({ type: "button", className: "link-button" })
      .map((each) => ({ each, name: textOf(each) }));
  const named = (name: string) => buttons().find((each) => each.name === name)?.each;
  return {
    sent,
    announced,
    count: () => all().length,
    fileNotes: () => tree.root.findAllByProps({ className: "sent-file-note" }).map(textOf),
    has: (words: string) =>
      JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()).includes(words),
    offers: () => buttons().map(({ name }) => name),
    disabled: (name: string) => named(name)!.props.disabled === true,
    /**
     * Presses the button, as often as `times` says before it is drawn again. `detail`: which click of
     * a double one each is.
     */
    async press(name: string, times = 1, detail = 1) {
      const { onClick } = named(name)!.props as { onClick(event: object): void };
      await act(async () => {
        for (let at = 0; at < times; at += 1) onClick({ detail });
      });
      await settled();
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#7860: an unsure request has no run to retry and opens Updates on an older engine", async () => {
  waits("one", { request: true, unsure: true });
  const openSettings = vi.fn();
  const old = await rows("one", undefined, { retryTargets: false, sendsAsRun: true, openSettings });
  const update = "Update the engine to try this again.";
  expect(old.offers()).not.toContain("Send again. It may arrive twice.");
  expect(old.offers()).toContain(update);
  await old.press(update);
  expect(openSettings).toHaveBeenCalledWith("updates");
  expect(old.sent).toEqual([]);
  await old.close();
  const member = await rows("one", undefined, {
    retryTargets: false,
    sendsAsRun: true,
    hidden: true,
  });
  expect(member.has(update)).toBe(false);
  await member.close();
});

it("#7395: Send again for an uncertain first request needs the computer and plan shown", async () => {
  const name = "Send again. It may arrive twice.";
  waits("one", { request: true, unsure: true });
  const old = await rows("one", undefined, { retryTargets: false });
  expect(old.offers()).not.toContain(name);
  await old.close();
  const member = await rows("one", undefined, { hidden: true });
  expect(member.offers()).not.toContain(name);
  await member.close();
  const now = await rows("one", () => {
    throw new Error("The setup changed.");
  });
  await now.press(name);
  expect(now.has("The setup changed.")).toBe(true);
  expect(now.has("The bot works on the other computer.")).toBe(true);
  expect(now.has("Try again on")).toBe(false);
  expect(now.offers()).toContain(name);
  expect(now.sent).toMatchObject([
    {
      type: "sendSetupMessage",
      again: true,
      retryOn: { subscription: "my-plan", worksOn: "office" },
    },
  ]);
  await now.close();
});

it("#5864: a message that waits for its box stands in its chat with its bot, its files and why, also after a restart", async () => {
  const engine = engineId();
  const lost = { ...file("a2", "beds.png"), info: null };
  waits(engine, { handTo: JUNIPER, files: [file("a1", "plan.pdf"), lost] });
  for (const _start of ["first", "second"]) {
    const at = await rows(engine);
    expect(at.count()).toBe(1);
    const shown = ["Water the beds", "Goes to Juniper", "plan.pdf", "beds.png", WHY.title, REASON];
    for (const words of [...shown, "Wasn't kept. Add it again."]) expect(at.has(words)).toBe(true);
    // Nothing goes, and nothing is asked, by itself.
    expect(at.sent).toEqual([]);
    await at.close();
  }
  expect(sendings()).toHaveLength(1);
});

it("#5864: several that wait stand in the order they were pressed", async () => {
  const engine = engineId();
  waits(engine, { id: "send-2", at: 2, text: "Then rake them" });
  waits(engine);
  // One still on its way has its own row.
  waits(engine, { id: "send-3", at: 3, text: "Mist the ferns", said: undefined as never });
  const at = await rows(engine);
  expect(at.count()).toBe(2);
  expect(at.has("Mist the ferns")).toBe(false);
  await at.press("Delete");
  expect(
    sendings()
      .map(({ id }) => id)
      .sort(),
  ).toEqual(["send-2", "send-3"]);
  await at.close();
});

it("#5864: Copy copies the words of one that waits, and it stays", async () => {
  const engine = engineId();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  waits(engine);
  const at = await rows(engine);
  await at.press("Copy");
  expect(writeText).toHaveBeenCalledWith("Water the beds");
  expect(at.announced).toEqual(["Copied message"]);
  expect(at.count()).toBe(1);
  await at.close();
});

it("#5864: one with a file nothing is left of says so, and each says when it goes back to the box", async () => {
  const engine = engineId();
  const line = "A file from this message is missing.";
  const goesBack = "The message goes back to the message box once that's empty.";
  const whole = "It goes back to the message box once that's empty.";
  waits(engine, { files: [file("a1", "plan.pdf"), { ...file("a2", "beds.png"), info: null }] });
  const at = await rows(engine);
  expect([REASON, line, goesBack, whole].map(at.has)).toEqual([true, true, true, false]);
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  await at.close();
  // With no box there, it goes back to none.
  const closed = await rows(engine, undefined, { box: false });
  expect([line, goesBack].map(closed.has)).toEqual([true, false]);
  await closed.close();
  waits(engine);
  const none = await rows(engine);
  expect([line, goesBack, whole].map(none.has)).toEqual([false, false, true]);
  expect(none.offers()).toEqual(["Copy", "Delete"]);
  await none.close();
});

it.each([
  [BACK.lost, REASON],
  [BACK.newer, "The connection was lost, and there's a newer message in this chat."],
  [BACK.old, "The connection was gone for more than 10 minutes."],
  [CAME_BACK["not-sent"].reason, "Clawtrate closed before it went out."],
  [CAME_BACK.unsure.reason, CAME_BACK.unsure.reason],
])("#5864: the row says once where the message goes, after %j", async (reason, shown) => {
  const engine = engineId();
  waits(engine, { said: { title: WHY.title, reason } });
  const at = await rows(engine);
  expect(at.has(`"${shown}"`)).toBe(true);
  expect(at.has("back here")).toBe(false);
  await at.close();
});

/** One that Cancel left beside the box, as nothing was before it in its chat. */
const CANCELED: Partial<KeptSend> = {
  canceled: true,
  alone: true,
  tasks: ["t9"],
  files: [file("a1", "plan.pdf")],
  said: { title: "Message taken back.", reason: null },
};
it("#6500: Send on the row of a canceled message sends it as it was, with its files, once", async () => {
  const engine = engineId();
  waits(engine, CANCELED);
  const answer = Promise.withResolvers<unknown>();
  const at = await rows(engine, () => answer.promise);
  expect([at.offers(), at.sent]).toEqual([["Copy", "Send", "Delete"], []]);
  // The second click of a double click on Cancel may land on it.
  await at.press("Send", 1, 2);
  await at.press("Delete", 1, 2);
  expect([at.offers(), at.sent]).toEqual([["Copy", "Send", "Delete"], []]);
  await at.press("Send", 2);
  expect(at.sent).toMatchObject([
    {
      ...{ type: "sendMessage", key: "t1", mode: "queue", sendId: "send-1", linkKeys: ["t9"] },
      ...{ attachmentIds: ["a1"], text: expect.stringMatching(/^Water the beds\n\n\[Beds\]/) },
    },
  ]);
  // On its way it is kept, and has its own row.
  expect([at.sent.length, at.count(), sendings().length]).toEqual([1, 0, 1]);
  await act(async () => answer.resolve({ messageId: "m3" }));
  expect(sendings()).toEqual([]);
  await at.close();
});

it.each(["Send", "Delete"])(
  "#9273: %s counts once when pressed while the chat looks at the message again",
  async (press) => {
    const engine = engineId();
    waits(engine, CANCELED);
    // The look holds the message until the browser has lent it the lock.
    const lent = Promise.withResolvers<void>();
    const request = async (_name: string, ...rest: unknown[]) => {
      await lent.promise;
      return (rest.at(-1) as (lock: object) => unknown)({});
    };
    vi.stubGlobal("navigator", { locks: { request } });
    const at = await rows(engine);
    const ask = async () => ({ found: "not-sent" as const, reason: "" });
    const stop = recoverSends(
      [`engine:${engine}|t1`],
      ...[true as const, ask, ({ said }: KeptSend) => said ?? null, () => {}],
    );
    await act(async () => {});
    await at.press(press, 2);
    expect([at.count(), at.sent]).toEqual([1, []]);
    await act(async () => lent.resolve());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
    expect(at.count()).toBe(0);
    expect(at.sent.filter(({ type }) => type === "sendMessage")).toHaveLength(
      press === "Send" ? 1 : 0,
    );
    stop();
    await at.close();
  },
);

it("#6500: a canceled message its engine refuses is there with why, and one with no way to go has no Send to press", async () => {
  const engine = engineId();
  waits(engine, CANCELED);
  const away = await rows(engine, undefined, { connected: false });
  expect(away.disabled("Send")).toBe(true);
  await away.close();
  const closed = await rows(engine, undefined, { box: false });
  expect(closed.offers()).toEqual(["Copy", "Delete"]);
  await closed.close();
  const at = await rows(engine, () => Promise.reject(new Error("Not now.")));
  await at.press("Send");
  expect([at.has("Couldn't send this message."), at.has("Not now."), at.has("plan.pdf")]).toEqual([
    true,
    true,
    true,
  ]);
  // The engine keeps to its answer under that id: from here on it goes by way of the box.
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  expect(sendings()).toHaveLength(1);
  await at.close();
});

const CHECKING = "Clawtrate is checking whether it arrived.";
const TIMERS = ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] as const;
it("#5864: one whose engine is slow to say whether it arrived is shown meanwhile, to be copied", async () => {
  vi.useFakeTimers({ toFake: [...TIMERS], shouldAdvanceTime: true });
  try {
    const engine = engineId();
    waits(engine, { said: undefined as never });
    const answer = Promise.withResolvers<unknown>();
    const at = await rows(engine, () => answer.promise, { box: false });
    const checking = ["This message isn't confirmed yet.", CHECKING];
    expect(at.count()).toBe(0);
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(at.count()).toBe(1);
    expect(checking.map(at.has)).toEqual([true, true]);
    expect(at.offers()).toEqual(["Copy"]);
    await act(async () => answer.resolve({ found: "sent" }));
    expect([at.count(), sendings()]).toEqual([0, []]);
    await at.close();
  } finally {
    vi.useRealTimers();
  }
});

it("#5864: with no connection one that isn't confirmed says only that", async () => {
  vi.useFakeTimers({ toFake: [...TIMERS], shouldAdvanceTime: true });
  try {
    const engine = engineId();
    waits(engine, { said: undefined as never });
    const gone = () =>
      Promise.reject(
        new Error(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        ),
      );
    const at = await rows(engine, gone, { box: false, connected: false });
    await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)));
    const shown = ["This message isn't confirmed yet.", CHECKING, "It may have arrived."];
    expect(shown.map(at.has)).toEqual([true, false, false]);
    expect(at.offers()).toEqual(["Copy"]);
    await at.close();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["still in its chat isn't there a second time", ["m2"], 0],
  ["out of its chat can be read and copied", [], 1],
])("#5884: a message whose Edit isn't confirmed that is %s", async (_, inChat, count) => {
  vi.useFakeTimers({ toFake: [...TIMERS], shouldAdvanceTime: true });
  try {
    const engine = engineId();
    waits(engine, { said: undefined as never, edit: "m2" });
    const gone = () =>
      Promise.reject(
        new Error(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        ),
      );
    const at = await rows(engine, gone, { box: false, connected: false, inChat });
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(at.count()).toBe(count);
    expect(at.offers()).toEqual(count === 0 ? [] : ["Copy"]);
    expect(sendings()).toHaveLength(1);
    await at.close();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["still in its chat isn't there a second time", ["m2"], 0],
  ["out of its chat stands there", [], 1],
])(
  "#6428: a message whose Edit nobody confirmed in two minutes that is %s",
  async (_, inChat, count) => {
    vi.useFakeTimers({ toFake: [...TIMERS], shouldAdvanceTime: true });
    try {
      const engine = engineId();
      waits(engine, { said: undefined as never, edit: "m2" });
      const at = await rows(engine, () => new Promise(() => {}), { box: false, inChat });
      await act(async () => void (await vi.advanceTimersByTimeAsync(125_000)));
      expect(sendings()[0]!.said).toBeDefined();
      expect(at.count()).toBe(count);
      await at.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("#5884: in a chat with no box, a message Edit took out as the app closed stands there with Copy and Delete", async () => {
  const engine = engineId();
  waits(engine, { said: undefined as never, edit: "m2" });
  const at = await rows(engine, () => ({ found: "taken-back", reason: "" }), { box: false });
  expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: "send-1", edit: "m2" }]);
  expect(at.has("Message taken back.")).toBe(true);
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  await at.close();
});

it("#5884: with no room to keep why it is back, the message still stands there, and keeps it once there is room", async () => {
  const engine = engineId();
  waits(engine, { said: undefined as never, edit: "m2" });
  room = (value) => !value.includes("Message taken back.");
  const there = async () => {
    const at = await rows(engine, () => ({ found: "taken-back", reason: "" }), { box: false });
    expect(at.has("Water the beds")).toBe(true);
    expect(at.has("Message taken back.")).toBe(true);
    expect(at.offers()).toEqual(["Copy", "Delete"]);
    return at;
  };
  await (await there()).close();
  expect(sendings()[0]!.said).toBeUndefined();
  room = () => true;
  const at = await there();
  expect(sendings()[0]!.said?.title).toBe("Message taken back.");
  await at.press("Delete");
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it("#5884: with no room to keep why it is back, Delete ends it at once also in a chat opened again", async () => {
  const engine = engineId();
  waits(engine, { said: undefined as never, edit: "m2" });
  room = (value) => !value.includes("Message taken back.");
  const first = await rows(engine, () => ({ found: "taken-back", reason: "" }), { box: false });
  await first.close();
  // Its engine would be long in saying it a second time.
  const at = await rows(engine, () => new Promise(() => {}), { box: false });
  expect(at.sent).toEqual([]);
  expect(at.has("Message taken back.")).toBe(true);
  await at.press("Delete");
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it("#5864: Copy includes my comment on a quote that waits, also with no words beside it", async () => {
  const engine = engineId();
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const reply = { at: 0, messageId: "m1", comment: "Start with this one" };
  const quote = { id: "q1", title: "Ada", where: null, text: "Three are dry.", cut: false, reply };
  for (const [text, copied] of [
    ["", "Start with this one"],
    ["Water the beds", "Start with this one\n\nWater the beds"],
  ] as const) {
    waits(engine, { text, quotes: [quote] });
    const at = await rows(engine);
    await at.press("Copy");
    expect(writeText).toHaveBeenLastCalledWith(copied);
    await at.close();
  }
});

it("#5864: Delete ends one that waits, and lets go of its files", async () => {
  const engine = engineId();
  waits(engine, { files: [file("a1", "plan.pdf"), { ...file("a2", "beds.png"), info: null }] });
  const at = await rows(engine);
  await at.press("Delete", 2);
  expect(at.sent).toEqual([{ type: "releaseAttachments", attachmentIds: ["a1"] }]);
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it.each([
  ["MacIntel", "This Mac is full."],
  ["Win32", "This PC is full."],
  ["Linux x86_64", "This computer is full."],
])(
  "#6449 #6134: a file that a restart would lose says so in the waiting message on %s",
  async (platform, warning) => {
    vi.stubGlobal("navigator", { platform });
    const engine = engineId();
    const { info: held, ...plan } = file("a1", "plan.pdf");
    waits(engine, { files: [{ ...plan, info: null, held, unkept: "full" }] });
    const at = await rows(engine);
    expect(at.fileNotes()).toEqual([`Won't be kept if Clawtrate closes. ${warning}`]);
    await at.close();
  },
);

it("#6134: a file this device has isn't said to be lost there, and goes with Delete", async () => {
  const engine = engineId();
  const { info: held, ...plan } = file("a1", "plan.pdf");
  waits(engine, { files: [{ ...plan, info: null, held }] });
  const at = await rows(engine);
  expect(at.has("plan.pdf")).toBe(true);
  expect(at.has("Wasn't kept. Add it again.")).toBe(false);
  expect(at.sent).toEqual([]);
  await at.press("Delete");
  expect(at.sent).toEqual([{ type: "releaseAttachments", attachmentIds: ["a1"] }]);
  await at.close();
});

it("#5864: in a chat with no box, one on its way as the app ended stands there with Copy and Delete", async () => {
  const engine = engineId();
  waits(engine, { said: undefined as never });
  const at = await rows(engine, undefined, { box: false });
  expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: "send-1" }]);
  expect(at.count()).toBe(1);
  expect(at.has("This message wasn't sent.")).toBe(true);
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  await at.close();
});

it("#6484: a returned message keeps the sizes and order of its identical names after restart", async () => {
  const engine = engineId();
  const files = [file("second", "plan.pdf"), file("first", "plan.pdf")];
  waits(engine, { files });
  for (const _start of ["first", "second"]) {
    const at = await rows(engine);
    expect(at.has("1 of 2 · 9 B")).toBe(true);
    expect(at.has("2 of 2 · 9 B")).toBe(true);
    expect(sendings()[0]!.files).toEqual(files);
    await at.close();
  }
});
