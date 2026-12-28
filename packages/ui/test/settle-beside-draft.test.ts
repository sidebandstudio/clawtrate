// Stop and settle from a task's menu in the rail, beside a draft for another bot (#6649): what the
// question says, and what this device keeps when an answer is lost and it is asked again.
// Runs the real Rail over a real in-process engine.
import { HostReplyLost } from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { readDraftHandTo, writeDraftHandTo } from "../src/hand-to.ts";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { isKeptSend, type KeptSend } from "../src/kept-sends.ts";
import {
  act,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  taskBlock,
  textOf,
  waitUntil,
  type Instance,
} from "./rail-harness.ts";

// The question is drawn over the whole app: here in its place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// With its names listed, as a browser's: what this device keeps is found by them.
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    get length() {
      return storage.size;
    },
    key: (at: number) => [...storage.keys()][at] ?? null,
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => void storage.set(name, value),
    removeItem: (name: string) => void storage.delete(name),
  });
});
afterEach(() => void vi.unstubAllGlobals());

it.each([
  [
    "a draft for another bot",
    { botId: "juniper", name: "Juniper", insert: "@Juniper" },
    "Your draft stays in the message box. Your 2 waiting messages appear above it.",
    "Your draft stays in the message box. Your waiting message appears above it.",
  ],
  [
    "an ordinary draft",
    null,
    "Your 2 waiting messages go back into this chat's message box.",
    "Your waiting message goes back into this chat's message box.",
  ],
])(
  "#6649: the rail says where waiting messages go beside %s, and keeps their order when it asks again",
  async (_, handTo, both, one) => {
    const waits = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" } as const;
    const { address } = await engine([[waits]]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    const { key } = await me.apply({
      type: "createTask",
      botId: ada,
      text: "Count",
      label: "Count",
    });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "waiting");
    // Both at the same time, as the test engine's clock stands still.
    for (const text of ["Count north", "Count south"]) {
      await me.apply({ type: "sendMessage", key, mode: "queue", attachmentIds: [], text });
    }
    const home = `engine:${me.client.state.connection.gatewayId}|${key}`;
    writeDraft(home, "Reserve the keys.");
    writeDraftHandTo(home, handTo);
    // The first message is taken out of its chat, and the answer that says so is lost.
    const apply = me.apply.bind(me);
    let lost = false;
    me.apply = (async (command: Parameters<typeof me.apply>[0]) => {
      const answer = await apply(command);
      if (command.type !== "takeBackMessage" || command.look || lost) return answer;
      lost = true;
      throw new HostReplyLost();
    }) as typeof me.apply;

    const tree = await drawRail(me);
    await pressBot(tree, ada);
    const row = taskBlock(tree)!.findAllByProps({ "data-testid": "task" })[0]!;
    const rect = { left: 0, right: 200, top: 0, bottom: 30, width: 200, height: 30 };
    const currentTarget = { getBoundingClientRect: () => rect, closest: () => null };
    const at = { currentTarget, clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} };
    await act(async () => (row.props.onContextMenu as (event: unknown) => void)(at));
    const press = async (label: string) => {
      const [button] = tree.root.findAll(
        (node: Instance) => node.type === "button" && textOf(node).startsWith(label),
      );
      await act(async () => (button!.props.onClick as (event: unknown) => void)(at));
    };
    const said = () =>
      tree.root.findAllByProps({ id: "rail-dialog-body" }).map((body) => textOf(body))[0] ?? "";
    await press("Stop and settle…");
    await waitUntil(() => said().includes(both), "the question");
    await press("Stop and settle");
    await waitUntil(() => said().includes(one), "it again");
    await press("Stop and settle");
    await waitUntil(() => said() === "", "the task to settle");

    const kept = [...storage].flatMap(([name, value]) =>
      isKeptSend(name) ? [JSON.parse(value) as KeptSend] : [],
    );
    expect(kept.sort((a, b) => a.at - b.at)).toMatchObject([
      { text: "Count north", handTo: null },
      { text: "Count south", handTo: null },
    ]);
    expect([readDraft(home), readDraftHandTo(home)]).toEqual(["Reserve the keys.", handTo]);
    expect(me.client.state.tasksByBot[ada]?.some((task) => task.key === key)).toBe(false);
    await act(async () => tree.unmount());
  },
);
