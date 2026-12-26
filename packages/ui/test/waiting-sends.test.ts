// A message that came back and waits for its box to be free stands in its chat (#5864), with why, and
// can be copied, sent again or deleted there. The real rows; the bridge is a stand-in.
import { randomUUID } from "node:crypto";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type { Notice } from "../src/Composer.tsx";
import { forgetWords } from "../src/kept-drafts.ts";
import type { KeptSend } from "../src/kept-sends.ts";
import { useWaitingSends, WaitingSends } from "../src/WaitingSends.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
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
/** One that is back in the chat `t1` of `engine` and waits there. */
const waits = (engine: string, more: Partial<KeptSend> = {}) => {
  const send = { id: "send-1", at: 1, emptied: true, text: "Water the beds", handTo: null };
  const all = { ...send, said: WHY, chips: [], tasks: [], files: [], quotes: [], ...more };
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
  { box = true, connected = true } = {},
) {
  const sent: BridgeCommand[] = [];
  const said: Omit<Notice, "id">[] = [];
  const announced: string[] = [];
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "linkTasks")
      return command.keys.map((key) => ({ link: { gateway: engine, key }, title: "Beds" }));
    sent.push(command);
    return take(command);
  };
  const connection = { ...initialState.connection, gatewayId: engine, engine: true };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const keys = [`engine:${engine}|t1`];
  const Rows = () =>
    createElement(WaitingSends, {
      ...{ waiting: useWaitingSends(keys), taskKey: "t1", bot: { id: "ada", name: "Ada" } },
      ...{ keys, box, connected },
      onAnnounce: (words: string) => void announced.push(words),
      onNotice: (notice: Omit<Notice, "id">) => void said.push(notice),
    });
  let tree!: ReturnType<typeof create>;
  await act(
    async () =>
      void (tree = create(
        createElement(BridgeProvider, { bridge, children: createElement(Rows) }),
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
    said,
    announced,
    settled,
    count: () => all().length,
    has: (words: string) =>
      JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()).includes(words),
    offers: () => ["Copy", "Resend", "Delete"].filter((name) => named(name) !== undefined),
    disabled: (name: string) => named(name)!.props.disabled === true,
    /** Presses the button, as often as `times` says before it is drawn again. */
    async press(name: string, times = 1) {
      const { onClick } = named(name)!.props as { onClick(): void };
      await act(async () => {
        for (let at = 0; at < times; at += 1) onClick();
      });
      await settled();
    },
    close: () => act(() => tree.unmount()),
  };
}
const messages = (sent: BridgeCommand[]) =>
  sent.flatMap((command) => (command.type === "sendMessage" ? [command] : []));

it("#5864: a message that waits for its box stands in its chat with its bot, its files and why, also after a restart", async () => {
  const engine = engineId();
  const lost = { ...file("a2", "beds.png"), info: null };
  waits(engine, { handTo: JUNIPER, files: [file("a1", "plan.pdf"), lost] });
  for (const _start of ["first", "second"]) {
    const at = await rows(engine);
    expect(at.count()).toBe(1);
    const shown = [
      "Water the beds",
      "Goes to Juniper",
      "plan.pdf",
      "beds.png",
      WHY.title,
      WHY.reason,
    ];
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

it("#5864: Resend closes the old one first, then sends to the bot it was meant for under a new id", async () => {
  const engine = engineId();
  waits(engine, { handTo: JUNIPER, tasks: ["t9"] });
  const at = await rows(engine);
  await at.press("Resend", 2);
  expect(at.sent.map(({ type }) => type)).toEqual(["findSent", "sendMessage"]);
  expect(at.sent[0]).toMatchObject({ key: "t1", sendId: "send-1" });
  const [message] = messages(at.sent);
  expect(message).toMatchObject({ key: "t1", handTo: "juniper", linkKeys: ["t9"], kept: true });
  expect(message!.text).toMatch(/^Water the beds\n\n\[/);
  expect(message!.sendId).toBeTruthy();
  expect(message!.sendId).not.toBe("send-1");
  expect(at.announced).toEqual(["Sent to Juniper"]);
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it("#5864: one sent again is kept while it is on its way, with its files and quotes, and waits again with why when it is refused", async () => {
  const engine = engineId();
  const answer = Promise.withResolvers<unknown>();
  const reply = { at: 0, messageId: "m1", comment: "This one" };
  const quote = { id: "q1", title: "Ada", where: null, text: "Three are dry.", cut: false, reply };
  const plan = file("a1", "plan.pdf");
  waits(engine, { files: [plan], quotes: [quote] });
  const at = await rows(engine, ({ type }) =>
    type === "findSent" ? { found: "not-sent" } : answer.promise,
  );
  await at.press("Resend");
  const [message] = messages(at.sent);
  expect(message).toMatchObject({
    ...{ mode: "auto", attachmentIds: ["a1"], engineFiles: [plan.info] },
    quotes: [{ at: 0, messageId: "m1", comment: "This one", text: "Three are dry." }],
  });
  expect(message!.sendId).toMatch(/^message-send:/);
  // Its row is the message's own meanwhile.
  expect(at.count()).toBe(0);
  expect(sendings()).toMatchObject([{ id: message!.sendId, text: "Water the beds" }]);
  expect(sendings()[0]!.said).toBeUndefined();
  await act(async () => answer.reject(new Error("Not now.")));
  expect(at.count()).toBe(1);
  expect(at.has("Not now.")).toBe(true);
  expect(sendings()).toMatchObject([
    { id: message!.sendId, files: [{ name: "plan.pdf" }], said: { title: WHY.title } },
  ]);
  await at.close();
});

it("#5864: one with a file nothing is left of says so, and is copied or deleted but not sent", async () => {
  const engine = engineId();
  const files = [file("a1", "plan.pdf"), { ...file("a2", "beds.png"), info: null }];
  const line = "A file from this message is missing.";
  const box = " The message goes back to the message box once that is empty.";
  waits(engine, { files });
  const at = await rows(engine);
  for (const words of [WHY.reason, line + box]) expect(at.has(words)).toBe(true);
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  await at.close();
  // With no box there, it goes back to none.
  const closed = await rows(engine, undefined, { box: false });
  expect([closed.has(line), closed.has(box)]).toEqual([true, false]);
  await closed.close();
});

it("#5864: one refused because a file is gone says it in the row's own words", async () => {
  const engine = engineId();
  waits(engine, { files: [file("a1", "plan.pdf")] });
  const gone = Object.assign(new Error("A file is gone."), {
    files: { kept: [], missing: [{ id: "a1", why: "gone" }] },
  });
  const at = await rows(engine, ({ type }) => {
    if (type === "sendMessage") throw gone;
    return { found: "not-sent" };
  });
  await at.press("Resend");
  expect(at.has("A file from this message is missing.")).toBe(true);
  expect(at.has("or remove it to send without it")).toBe(false);
  expect(at.offers()).toEqual(["Copy", "Delete"]);
  await at.close();
});

it("#5864: one that is in its chat after all isn't sent again", async () => {
  const engine = engineId();
  waits(engine);
  const at = await rows(engine, () => ({ found: "sent" }));
  await at.press("Resend");
  expect(messages(at.sent)).toEqual([]);
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it("#5864: while its engine can't be asked, Resend sends nothing and it waits as it did", async () => {
  const engine = engineId();
  waits(engine);
  const at = await rows(engine, () => Promise.reject(new Error("Not connected.")));
  await at.press("Resend");
  expect(messages(at.sent)).toEqual([]);
  expect(at.said).toEqual([{ title: WHY.title, reason: "Not connected." }]);
  expect(sendings()).toMatchObject([{ id: "send-1", said: WHY }]);
  await at.close();
  const away = await rows(engine, undefined, { connected: false });
  expect(["Resend", "Delete"].map(away.disabled)).toEqual([true, false]);
  await away.close();
});

it("#5864: one whose chat was deleted as Resend asked for it isn't sent", async () => {
  const engine = engineId();
  waits(engine);
  const asked = Promise.withResolvers<unknown>();
  const at = await rows(engine, () => asked.promise);
  await at.press("Resend");
  await act(async () => forgetWords(engine, "t1"));
  await act(async () => asked.resolve({ found: "not-sent" }));
  await at.settled();
  expect(messages(at.sent)).toEqual([]);
  expect([at.count(), sendings()]).toEqual([0, []]);
  await at.close();
});

it("#5864: one that was to make a new chat makes one as it is sent again", async () => {
  const engine = engineId();
  waits(engine, { newTask: true });
  const at = await rows(engine, () => ({ key: "t2" }));
  await at.press("Resend");
  expect(at.sent).toMatchObject([
    { type: "createTask", botId: "ada", text: "Water the beds" },
    { type: "closeSession", key: "t2" },
  ]);
  expect(at.announced).toEqual(["Started as a new task"]);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: Delete ends one that waits, and lets go of its files", async () => {
  const engine = engineId();
  waits(engine, { files: [file("a1", "plan.pdf"), { ...file("a2", "beds.png"), info: null }] });
  const at = await rows(engine);
  await at.press("Delete");
  expect(at.sent).toEqual([{ type: "releaseAttachments", attachmentIds: ["a1"] }]);
  expect([at.count(), sendings()]).toEqual([0, []]);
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
