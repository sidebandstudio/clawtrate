// What an app says to a team (#7034): on its card, who may save it, and beside "Who can use it", that
// everyone may change it. To nobody it isn't true for.
import type { AppSummary, Bot, ChatFile, ClawtrateBridge, PeopleRead } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { AppAccessSheet } from "../src/apps/AppAccessSheet.tsx";
import { AppCard } from "../src/apps/AppCard.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<object>()),
  Dialog: ({ children }: { children: unknown }) => children,
}));
vi.mock("../src/work/PageFrame.tsx", async (actual) => ({
  ...(await actual<object>()),
  useOnScreen: () => [false, () => {}],
}));
setUpRailWorld();

const APP = { id: "lifts", name: "Lifts", botId: "ada", saved: false, updatedAt: 1 };
const ADA = { id: "ada", name: "Ada" } as Bot;
const OWNER = { status: "connected", apps: true, canManage: true, canOperate: true };
/** A Member's app, as the engine tells it. */
const MEMBER = { ...OWNER, canManage: false, cantRunComputer: true };

/** All that is drawn with these facts; `asked` has each command that went to the engine. */
async function shown(
  state: object,
  element: ReturnType<typeof createElement>,
  people?: PeopleRead,
) {
  const asked: string[] = [];
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async ({ type }: { type: string }) => {
      asked.push(type);
      return type === "listPeople" ? people : { access: [] };
    },
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(
    async () =>
      void (tree = create(createElement(BridgeProvider, { bridge, children: element }), {
        createNodeMock: () => null,
      })),
  );
  await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  const text = tree.root
    .findAll(({ type }) => typeof type === "string")
    .map(textOf)
    .join("\n");
  await act(() => tree.unmount());
  return { text, asked };
}

it("#7034: an app's card says who may save it to a Member alone, while it isn't saved", async () => {
  const says = async (connection: object, saved = false) => {
    const file = { app: "lifts", name: "Lifts.html" } as ChatFile;
    const apps = [{ ...APP, saved }];
    const { text } = await shown({ connection, apps }, createElement(AppCard, { file }));
    expect(text).toContain("Lifts");
    return text.includes("A Manager or the owner can save this to Apps.");
  };
  expect(await says(MEMBER)).toBe(true);
  expect(await says(MEMBER, true)).toBe(false);
  // Whoever has the button, and a device of the one person there is, that only reads or operates.
  expect(await says(OWNER)).toBe(false);
  expect(await says({ ...OWNER, canManage: false })).toBe(false);
  expect(await says({ ...MEMBER, onlyReads: true })).toBe(false);
  expect(await says({ ...MEMBER, status: "connecting" })).toBe(false);
});

it("#7034: Who can use it says that everyone on the team can, once the engine lists one", async () => {
  const says = async (people: number | undefined, read?: PeopleRead) => {
    const app = APP as unknown as AppSummary;
    const stamp = { gatewayId: "gw", target: 1 } as never;
    const sheet = createElement(AppAccessSheet, { app, bots: [ADA], stamp, onClose() {} });
    const state = { connection: OWNER, ...(people !== undefined && { people }) };
    const { text, asked } = await shown(state, sheet, read);
    expect(text).toContain("A bot set to Off can't see what you keep in this app.");
    expect(asked.includes("listPeople")).toBe(people !== undefined);
    return text.includes("Everyone on this team can open this app and change what's in it. A bot");
  };
  const list = (...roles: ("owner" | "manager" | "member")[]): PeopleRead => ({
    kind: "listed",
    people: roles.map((role) => ({ role, devices: [] })),
    invites: [],
    may: { invites: [], change: false },
  });
  expect(await says(1, list("owner", "member"))).toBe(true);
  // The owner alone, a list that couldn't be read, and an engine that lists nobody.
  expect(await says(1, list("owner"))).toBe(false);
  expect(await says(1, { kind: "failed" })).toBe(false);
  expect(await says(undefined)).toBe(false);
});

it("#7430: Who can use it counts matching names and labels, including the owner", async () => {
  const app = APP as unknown as AppSummary;
  const stamp = { gatewayId: "gw", target: 1 } as never;
  const bots = [ADA, { ...ADA, id: "other" }, { ...ADA, id: "third" }];
  const sheet = createElement(AppAccessSheet, { app, bots, stamp, onClose() {} });
  const { text } = await shown({ connection: OWNER }, sheet);
  expect(text).toContain("1 of 3 · Ada");
  expect(text).toContain("2 of 3 · Ada");
  expect(text).toContain("3 of 3 · Ada");
});
