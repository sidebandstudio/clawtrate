// A draft a bot asks to save in Gmail (#5153), in the desktop app: all of it on the card, the words
// that say what a yes does, and who is offered what. How the card looks is in
// visual/save-draft-card-engine.visual.spec.ts. Every address is at example.com.
import { initialState, type ApprovalDraft } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest, DraftSave } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";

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

/** Every field the engine's card of a draft has: a new one belongs here, and on the card. */
const DRAFT: Required<DraftSave> & Required<ApprovalDraft> = {
  from: "desk@example.com",
  to: ["ferry@example.com", "harbour.office@example.com"],
  cc: ["dock@example.com"],
  subject: "Berths for Monday",
  body: "Hello,\n\nThe quay is free from nine.\n\nOtto",
};

const request = (change: Partial<AgentRequest> = {}): AgentRequest => ({
  id: "r1",
  turnId: "t1",
  taskId: "task-1",
  kind: "approval",
  prompt: `Save gmail draft: ${DRAFT.from}`,
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  action: { kind: "access", draft: DRAFT },
  ...change,
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The card of `asked`, on a connection that may answer unless `canApprove` is off. */
async function shown(
  asked: AgentRequest,
  { canApprove = true, connected = true, fails = undefined as Error | undefined } = {},
) {
  const sent: unknown[] = [];
  const env = {
    taskKey: "task-1",
    bot: { name: "Otto" },
    bots: [],
    connection: {
      ...initialState.connection,
      status: connected ? "connected" : "reconnecting",
      engine: true,
      computer: "Studio",
      scopes: ["read", "operate", "manage"],
      canApprove: canApprove && connected,
    },
    connected,
    runOf: () => undefined,
    invoke: async ({ type, approvalId, decision }: Record<string, unknown>) => {
      sent.push({ type, approvalId, decision });
      if (fails) throw fails;
    },
  } as unknown as CardEnv;
  let view!: Renderer;
  await act(() => {
    view = create(
      createElement(
        CardEnvContext.Provider,
        { value: env },
        createElement(ApprovalCardView, { card: approvalCard(asked, "otto"), domId: "card" }),
      ),
    );
  });
  const all = (test: (node: Instance) => boolean) => view.root.findAll(test);
  const buttons = () => all((node) => node.type === "button");
  return {
    all,
    sent,
    text: () => textOf(view.root),
    buttons: () => buttons().map(textOf),
    press: (label: string) =>
      act(async () =>
        (buttons().find((node) => textOf(node) === label)!.props.onClick as () => void)(),
      ),
    disabled: () => buttons().map((node) => node.props.disabled),
    /** ⌘↵ with focus on the card. */
    commandEnter: () =>
      act(async () => {
        const card = all((node) => node.props["data-testid"] === "save-draft-card")[0]!;
        (card.props.onKeyDown as (event: unknown) => void)({
          key: "Enter",
          metaKey: true,
          preventDefault() {},
          stopPropagation() {},
        });
      }),
    close: () => act(() => view.unmount()),
  };
}

it("#5153: the card shows each field of the draft whole, and says it is saved and not sent", async () => {
  const card = await shown(request());
  expect(textOf(card.all((node) => node.type === "h2")[0]!)).toBe("Save this draft?");
  expect(textOf(card.all((node) => String(node.props.className).includes("mail-line"))[0]!)).toBe(
    "Otto asks to save it to the Gmail drafts of desk@example.com. It isn't sent.",
  );
  const letter = card.all((node) => node.props["aria-label"] === "The draft")[0]!;
  for (const value of Object.values(DRAFT))
    expect(textOf(letter)).toContain(Array.isArray(value) ? value.join(", ") : value);
  expect(card.buttons()).toEqual(["Save draft", "Don't save"]);
  expect(card.text()).not.toContain("Bcc");
  await card.close();
});

it("#5153: a draft with no Cc has no Cc line, and one with no subject says so", async () => {
  const draft = { ...DRAFT, cc: [], subject: "" };
  const card = await shown(request({ action: { kind: "access", draft } }));
  expect(card.all((node) => node.type === "dt").map(textOf)).toEqual(["From", "To"]);
  expect(card.text()).toContain("No subject");
  await card.close();
});

it("#5153: Save draft and ⌘↵ allow it once, and Don't save declines it", async () => {
  const card = await shown(request());
  await card.press("Save draft");
  await card.press("Don't save");
  await card.commandEnter();
  const pressed = (decision: string) => ({
    type: "resolveApproval",
    approvalId: "t1:r1",
    decision,
  });
  expect(card.sent).toEqual(["allow-once", "deny", "allow-once"].map(pressed));
  await card.close();
});

it.each([
  ["may only decline", { you: { answer: false, decline: true } }, ["Don't save"]],
  [
    "may neither allow nor decline",
    { you: { answer: false, decline: false }, canAnswer: [{ name: "Noor", owner: true }] },
    [],
  ],
] as const)(
  "#5153: a device that %s still reads the draft, and ⌘↵ saves nothing",
  async (_, says, buttons) => {
    const card = await shown(request(says as Partial<AgentRequest>));
    expect(card.buttons()).toEqual(buttons);
    expect(card.text()).toContain(DRAFT.body);
    await card.commandEnter();
    expect(card.sent).toEqual([]);
    await card.close();
  },
);

it("#5153: a connection that only reads sees the draft with no button, and offline the buttons stay, turned off", async () => {
  const reads = await shown(request(), { canApprove: false });
  expect(reads.buttons()).toEqual([]);
  expect(reads.text()).toContain("You can read this request but not answer it from this device.");
  await reads.close();
  const offline = await shown(request(), { connected: false });
  expect(offline.buttons()).toEqual(["Save draft", "Don't save"]);
  expect(offline.disabled()).toEqual([true, true]);
  await offline.commandEnter();
  expect(offline.sent).toEqual([]);
  await offline.close();
});

it("#5153: a draft asked for in a chat closed to the accounts meanwhile says so", async () => {
  const open = await shown(request());
  expect(open.text()).not.toContain("can't use your accounts");
  await open.close();
  const closed = await shown(request({ accountsClosed: true }));
  expect(closed.text()).toContain("This chat can't use your accounts any more.");
  await closed.close();
});

it("#5153: a press that didn't go through says so on the card", async () => {
  const card = await shown(request(), { fails: new Error("No.") });
  await card.press("Save draft");
  expect(card.all((node) => node.props.role === "alert").map(textOf)).toEqual([
    "This didn't go through.",
  ]);
  await card.close();
});

it("#5153: once answered it reads as any answered approval, with the draft inside", async () => {
  const card = await shown(
    request({ status: "answered", answer: { optionId: "allow_once" }, answeredAt: 2 }),
  );
  expect(card.all((node) => node.props["data-testid"] === "approval-card")).toHaveLength(1);
  expect(card.all((node) => node.props["data-testid"] === "save-draft-card")).toEqual([]);
  expect(card.buttons()).not.toContain("Save draft");
  const letter = card.all((node) => node.props["aria-label"] === "The draft");
  expect(textOf(letter[0]!)).toContain(DRAFT.body);
  await card.close();
});

it("#6664: once the bot's access ended the card says this request saved nothing and why, with nothing to press", async () => {
  const card = await shown(
    request({ status: "closed", action: { kind: "access", draft: DRAFT, accessEnded: true } }),
  );
  expect(card.all((node) => node.props["data-testid"] === "save-draft-card")).toEqual([]);
  expect(card.text()).toContain("Not saved");
  expect(card.text()).toContain(
    "'s access to save drafts on desk@example.com ended before this was answered. This request saved nothing.",
  );
  expect(card.text()).not.toMatch(/Allowed|wasn't recorded/);
  expect(card.buttons()).not.toContain("Save draft");
  expect(card.buttons()).not.toContain("Don't save");
  await card.close();
});

it("#6664: a card that closed or was allowed any other way doesn't say that nothing was saved", async () => {
  for (const change of [
    { status: "closed" },
    { status: "answered", answer: { optionId: "allow_once" }, answeredAt: 2 },
  ]) {
    const card = await shown(request(change));
    expect(card.text()).not.toMatch(/Not saved|saved nothing/);
    await card.close();
  }
});

it("#5153: an engine that doesn't send the draft gets the card it had, with Allow and Decline", async () => {
  const { action: _action, ...plain } = request();
  const card = await shown(plain);
  expect(card.all((node) => node.props["data-testid"] === "save-draft-card")).toEqual([]);
  expect(card.text()).toContain(DRAFT.from);
  await card.close();
});
