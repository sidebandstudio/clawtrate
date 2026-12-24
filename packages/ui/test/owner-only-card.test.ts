// A card only the owner can allow, such as an agent's sign-in page (#4299), in the desktop app and
// the web preview: the engine's mark comes through its fold, never the card's words. How the card
// looks is in visual/owner-only-card-engine.visual.spec.ts.
import { initialState } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { type AgentRequest, SETTING_CARD } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { approvalView, resolvedView } from "../src/cards/model.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const OWNER = ["read", "operate", "manage", "owner"];
const DEVICE = ["read", "operate", "manage"];
const ALLOWED_ON = "This can only be allowed in Clawtrate on ";
const note = (computer: string) => `${ALLOWED_ON}${computer}.`;

const request = (change: Partial<AgentRequest>): AgentRequest => ({
  id: "r1",
  turnId: "t1",
  taskId: "task-1",
  kind: "approval",
  prompt: "Open Codex's sign-in page on the bot's computer",
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  itemId: "sign-in-1",
  ...change,
});

/** The card of `asked` on a connection with `scopes`: its buttons, its note, and what it sends. */
async function shown(
  asked: AgentRequest,
  scopes: string[],
  connected = true,
  computer: string | null = scopes.includes("owner") ? "this Mac" : "studio",
) {
  const sent: unknown[] = [];
  const env = {
    taskKey: "task-1",
    bot: undefined,
    bots: [],
    connection: {
      ...initialState.connection,
      status: connected ? "connected" : "reconnecting",
      engine: true,
      computer: computer ?? undefined,
      scopes,
      canApprove: scopes.includes("operate"),
      canManage: scopes.includes("manage"),
    },
    connected,
    runOf: () => undefined,
    invoke: async (command: { decision?: unknown }) => void sent.push(command.decision),
  } as unknown as CardEnv;
  let view!: Renderer;
  await act(() => {
    view = create(
      createElement(
        CardEnvContext.Provider,
        { value: env },
        createElement(ApprovalCardView, { card: approvalCard(asked, null), domId: "card" }),
      ),
    );
  });
  const all = (test: (node: Instance) => boolean) => view.root.findAll(test);
  const decisions = all((node) => node.type === "button" && "data-decision" in node.props);
  const press = (decision: string) =>
    act(() =>
      (
        decisions.find((node) => node.props["data-decision"] === decision)!.props
          .onClick as () => void
      )(),
    );
  /** ⌘↵ with the card in focus, which allows once where the card offers it. */
  const commandEnter = () =>
    act(() => {
      const card = all((node) => node.props["data-testid"] === "approval-card")[0]!;
      (card.props.onKeyDown as (event: unknown) => void)({
        key: "Enter",
        metaKey: true,
        nativeEvent: { isComposing: false },
        preventDefault() {},
        stopPropagation() {},
      });
    });
  return {
    buttons: decisions.map((node) => node.props["data-decision"]),
    note: all((node) => node.type === "p" && node.children[0] === ALLOWED_ON)[0]?.children.join(""),
    sent,
    press,
    commandEnter,
    close: () => act(() => view.unmount()),
  };
}

it("#4299: on another device a card only the owner can allow offers Deny alone, says where it can be allowed, and ⌘↵ sends nothing", async () => {
  const card = await shown(request({ ownerOnly: true }), DEVICE);
  expect(card).toMatchObject({ buttons: ["deny"], note: note("studio") });
  await card.commandEnter();
  expect(card.sent).toEqual([]);
  await card.press("deny");
  expect(card.sent).toEqual(["deny"]);
  await card.close();
});

it("#3873: a card in lines asks on its first and says what a yes does under it, with nothing to open", () => {
  const prompt =
    "Add mini-2 to your computers\nClawtrate connects to it over SSH.\nAddress: box.example";
  const view = (change: Partial<AgentRequest>) =>
    approvalView(approvalCard(request(change), null), [], undefined);
  expect(view({ ownerOnly: true, prompt })).toMatchObject({
    title: "Add mini-2 to your computers",
    reason: "Clawtrate connects to it over SSH.\nAddress: box.example",
    saysAll: true,
  });
  // A setting's card, by its id, needs no owner's mark: with no team it has none.
  const [asks, reach] = [
    "Let Ada use this Mac without asking?",
    "In all its chats and routines, until you turn it off.",
  ];
  expect(view({ id: `${SETTING_CARD}uses-mac:1`, prompt: `${asks}\n${reach}` })).toMatchObject({
    title: asks,
    reason: reach,
    saysAll: true,
  });
  // One in a single line, and lines without the owner's mark, are shown as before.
  expect(view({ ownerOnly: true }).saysAll).toBe(false);
  expect(view({ prompt }).saysAll).toBe(false);
});

it.each(["Don't allow", "Decline"])(
  "#3873: the no of every setting's card is Don't allow, and once given Not allowed, also from an engine that calls it %s",
  (label) => {
    const card = approvalCard(
      request({
        id: `${SETTING_CARD}new-bots-start:codex:1`,
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label },
        ],
        status: "answered",
        answer: { optionId: "decline" },
      }),
      null,
    );
    expect(card.declineLabel).toBe("Don't allow");
    expect(resolvedView(card, [], undefined, undefined)).toMatchObject({
      tag: "Not allowed",
      sentence: "Not allowed. Nothing was done.",
    });
  },
);

it("#3873: once a setting's card is allowed it says so, and never that the bot will ask again", () => {
  const allowed = (id: string) =>
    resolvedView(
      approvalCard(
        request({
          id,
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Don't allow" },
          ],
          status: "answered",
          answer: { optionId: "allow_once" },
        }),
        null,
      ),
      [],
      undefined,
      undefined,
    );
  expect(allowed(`${SETTING_CARD}uses-mac:ada:1`)).toMatchObject({
    tag: "Allowed",
    tone: "accent",
    sentence: "Allowed. It can go ahead now.",
  });
  // A single action's card was for that once.
  expect(allowed("tool-1")).toMatchObject({
    tag: "Allowed once",
    sentence: expect.stringContaining("will ask again next time."),
  });
});

it.each([["this computer"], [null]])(
  "#4299: with no name for that computer (%s) the card says the bot's computer",
  async (computer) => {
    const card = await shown(request({ ownerOnly: true }), DEVICE, true, computer);
    expect(card.note).toBe(note("the bot's computer"));
    await card.close();
  },
);

it("#4299: an exact action only the owner can allow offers no Always allow on another device", async () => {
  const action = { kind: "command", command: "ls", exact: true } as const;
  const marked = await shown(request({ ownerOnly: true, action }), DEVICE);
  expect(marked).toMatchObject({ buttons: ["deny"], note: note("studio") });
  await marked.close();
  const plain = await shown(request({ action }), DEVICE);
  expect(plain).toMatchObject({ buttons: ["allow-once", "allow-always", "deny"], note: undefined });
  await plain.close();
});

it.each([
  ["the owner's own app", { ownerOnly: true } as const, OWNER, true],
  ["the owner's own app while it reconnects", { ownerOnly: true } as const, OWNER, false],
  ["another device, for a card without the mark", {}, DEVICE, true],
])("#4299: both buttons and no note on %s", async (_, mark, scopes, connected) => {
  const card = await shown(request(mark), scopes, connected);
  expect(card).toMatchObject({ buttons: ["allow-once", "deny"], note: undefined });
  await card.commandEnter();
  expect(card.sent).toEqual(connected ? ["allow-once"] : []);
  await card.close();
});
