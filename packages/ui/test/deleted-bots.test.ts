// The notice of the bots others deleted (#3617): the owner is told once, when they can see it. And
// the list of deleted bots in Settings, with Put back (#9152). Every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type DeletedBot,
  type RemovedBot,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Renderer = {
  root: { findAll(match: (node: Node) => boolean): Node[] };
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const window = { front: true };
let bridge: ClawtrateBridge;
const CONNECTED = { ...initialState.connection, status: "connected", engine: true };
let state = { ...initialState, connection: CONNECTED };
vi.mock("../src/window-front.ts", () => ({ useWindowInFront: () => window.front }));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));
const { DeletedBots, useDeletedNotice } = await import("../src/bots/DeletedBots.tsx");

it("#3617: the owner is told of a deleted bot once, when the app is in front and says nothing else", async () => {
  const bots: DeletedBot[] = [
    { id: 7, name: "Otto", at: Date.now(), forGood: true, by: "Kit" },
    { id: 6, name: "Ada", at: Date.now(), forGood: true, by: "Kit", told: true },
  ];
  const said: number[][] = [];
  const invoke = async (command: { type: string; ids?: number[] }) =>
    command.type === "deletedBotsSaid" ? void said.push(command.ids!) : { bots };
  bridge = { invoke } as unknown as ClawtrateBridge;
  const notices: string[] = [];
  const tell = ({ text }: { text: string }) => void notices.push(text);
  const Notice = ({ free }: { free: boolean }) => (useDeletedNotice(free, tell), null);
  let view!: Renderer;
  onTestFinished(() => act(() => view.unmount()));
  const draw = (free: boolean, front: boolean) =>
    act(async () => {
      window.front = front;
      if (view) view.update(createElement(Notice, { free }));
      else view = create(createElement(Notice, { free }));
    });

  await draw(true, false);
  await draw(false, true);
  expect([notices, said]).toEqual([[], []]);
  await draw(true, true);
  expect(notices).toEqual([expect.stringMatching(/^Kit deleted Otto for good today at /)]);
  expect(said).toEqual([[7]]);
  await draw(true, false);
  await draw(true, true);
  expect(notices).toHaveLength(1);
  expect(said).toHaveLength(1);
});

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

// Kept until every list is gone: one that goes still asks where the keyboard is.
afterAll(() => void vi.unstubAllGlobals());

/** The list, as Settings › General draws it, on an engine that answers `removed` and `others`. */
async function list(
  removed: RemovedBot[] | Error,
  {
    others = [],
    connection = {},
    restore = { kind: "restored" },
  }: { others?: DeletedBot[]; connection?: object; restore?: unknown } = {},
) {
  const sent: BridgeCommand[] = [];
  const said: string[] = [];
  const focused: string[] = [];
  vi.stubGlobal("document", {
    getElementById: (id: string) => ({ focus: () => void focused.push(id) }),
  });
  state = { ...initialState, connection: { ...CONNECTED, putsBack: true, canManage: true } };
  state.connection = { ...state.connection, ...connection };
  onTestFinished(() => void (state = { ...initialState, connection: CONNECTED }));
  bridge = {
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listDeletedBots") return { bots: others };
      if (command.type === "listRemovedBots") {
        if (removed instanceof Error) throw removed;
        return { bots: removed };
      }
      sent.push(command);
      if (command.type === "restoreBot") return restore;
      throw new Error("Nothing to read.");
    },
  } as unknown as ClawtrateBridge;
  let view!: Renderer;
  onTestFinished(() => act(() => view.unmount()));
  const page = createElement(DeletedBots, { announce: (text: string) => void said.push(text) });
  await act(async () => {
    view = create(page, {
      createNodeMock: () => ({
        contains: () => true,
        querySelector: () => ({ focus: () => void focused.push("next") }),
      }),
    });
  });
  const all = (match: (node: Node) => boolean) => view.root.findAll(match);
  const buttons = () => all(({ type }) => type === "button").map((each) => each.props);
  return {
    sent,
    said,
    buttons,
    focused,
    text: () =>
      all((node) => node.props["data-testid"] === "deleted-bots" && typeof node.type === "string")
        .map(textOf)
        .join("")
        .replaceAll("\u202f", " "),
    press: (label: string) =>
      act(async () => {
        const button = buttons().find((props) => props["aria-label"] === label)!;
        (button.onClick as () => void)();
      }),
  };
}
const gone = (botId: string, name: string, rest: Partial<RemovedBot> = {}): RemovedBot => ({
  ...{ botId, name, at: Date.now() - 1000, routines: 0 },
  ...rest,
});

it("#9152: Settings lists each deleted bot that can come back with Put back, and says what stays off only where something was on", async () => {
  const page = await list([
    gone("otto", "Otto", { routines: 2, accounts: true, links: true }),
    gone("ada", "Ada", { at: Date.now() - 2000 }),
  ]);
  expect(page.text()).toMatch(
    /^Deleted botsOtto was deleted today at [^.]+\.Its routines stay paused\. You have to give it access to your accounts and a Slack or Discord link again\.Put backAda was deleted today at [^.]+\.Put back$/,
  );
  await page.press("Put back Otto");
  expect(page.sent[0]).toMatchObject({ type: "restoreBot", botId: "otto", later: true });
  expect(page.said).toEqual(["Otto is back"]);
  // Its row has gone, and the keyboard is on the next one.
  expect(page.buttons().map((props) => props["aria-label"])).toEqual(["Put back Ada"]);
  expect(page.focused.at(-1)).toBe("next");
  await page.press("Put back Ada");
  expect(page.text()).toBe("");
  expect(page.focused.at(-1)).toBe("b-section-title");
});

it("#9152: a bot that couldn't come back stays in the list, with why and what to do", async () => {
  const message = "Another bot is called Otto now. Rename it first, then put this one back.";
  const restore = { kind: "refused", message, again: true };
  const page = await list([gone("otto", "Otto")], { restore });
  await page.press("Put back Otto");
  expect(page.text()).toContain(message);
  expect(page.buttons()).toHaveLength(1);
  expect(page.said).toEqual([]);
});

it("#9152: a bot someone else deleted stands once, with who did it and Put back, and one deleted for good has none", async () => {
  const at = Date.now() - 1000;
  const others: DeletedBot[] = [
    { id: 2, botId: "otto", name: "Otto", at, by: "Kit", folderKept: true },
    { id: 1, botId: "ada", name: "Ada", at: at - 1000, by: "Kit", forGood: true },
  ];
  const page = await list([gone("otto", "Otto", { at })], { others });
  expect(page.text()).toMatch(
    /^Deleted botsKit deleted Otto today at [^.]+\.Put backKit deleted Ada for good today at [^.]+\.$/,
  );
  // From an engine that can't put one back, the same rows have no button.
  const before = await list([], { others, connection: { putsBack: false } });
  expect(before.buttons()).toEqual([]);
  expect(before.text()).toContain("Its folder was kept.");
});

it("#9152: nothing stands there while no bot can come back, for who may not delete one, or before the engine has answered", async () => {
  expect((await list([])).text()).toBe("");
  const member = await list([gone("otto", "Otto")], { connection: { canManage: false } });
  expect(member.text()).toBe("");
  const away = await list([gone("otto", "Otto")], { connection: { status: "reconnecting" } });
  expect(away.text()).toBe("");
  const unread = await list(new Error("The connection closed."));
  expect(unread.text()).toBe("Deleted botsClawtrate couldn't read which bots were deleted.");
});
