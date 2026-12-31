// A bot asks to turn its own Ask before changes off (#4144): the card in the desktop app and the
// web preview, as the engine client folds it, on a connection that may change bots and on one that
// may not, and what it says once settled. How it looks is in
// visual/stop-asking-engine.visual.spec.ts.
import {
  initialState,
  type ApprovalCard,
  type ConnectionState,
  type EngineLine,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { STOP_ASKING_WORDS, stopAskingRequest } from "../../engine/src/bots/stop-asking.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { AskingOffLine } from "../src/bots/SettingLine.tsx";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { approvalView, resolvedView } from "../src/cards/model.ts";
import { stopAskingWords } from "../src/cards/stop-asking-words.ts";
import { engineLineWords } from "../src/engine-lines.ts";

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

const state = { connection: { scopes: [] as string[] } };
vi.mock("../src/bridge.tsx", async (actual) => ({
  ...(await actual<object>()),
  useBridge: () => ({}),
  useClawtrateState: () => state,
}));

const NOT_HERE = "Only someone who can change Ada's settings can allow this.";
const request = (change: Partial<AgentRequest> = {}): AgentRequest => {
  const { turnId, requestId: id, kind, prompt, options } = stopAskingRequest("t1", "r1", "Ada");
  return {
    id,
    turnId,
    taskId: "task-1",
    kind: kind as "approval",
    prompt,
    options,
    status: "open",
    answer: null,
    createdAt: 1,
    stopAsking: "asked",
    ...change,
  };
};

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The card of `asked` on a connection with `scopes`: its texts, its buttons, and what it sends. */
async function shown(
  asked: AgentRequest,
  scopes: string[],
  restarted = false,
  told: Partial<ConnectionState> = {},
  more: Partial<ApprovalCard> = {},
) {
  const sent: unknown[] = [];
  const bot = { id: "ada", name: "Ada" };
  const env = {
    taskKey: "task-1",
    bot,
    bots: [bot],
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      scopes,
      canApprove: scopes.includes("operate"),
      canManage: scopes.includes("manage"),
      ...told,
    },
    connected: true,
    runOf: () => undefined,
    invoke: async (command: { decision?: unknown }) => void sent.push(command.decision),
  } as unknown as CardEnv;
  const card = { ...approvalCard(asked, "ada"), ...more };
  let view!: Renderer;
  await act(() => {
    view = create(
      createElement(
        CardEnvContext.Provider,
        { value: env },
        createElement(ApprovalCardView, {
          card: restarted ? { ...card, reason: "engine-restarted" } : card,
          domId: "card",
        }),
      ),
    );
  });
  const all = (test: (node: Instance) => boolean) => view.root.findAll(test);
  const decisions = all((node) => node.type === "button" && "data-decision" in node.props);
  const result = {
    label: all((node) => node.props["data-testid"] === "approval-card")[0]!.props["aria-label"],
    text: textOf(view.root),
    buttons: decisions.map(textOf),
    sent,
    details: all((node) => node.props.className === "request-full").length,
    press: (words: string) =>
      act(() => (decisions.find((node) => textOf(node) === words)!.props.onClick as () => void)()),
    commandEnter: () =>
      act(() =>
        (
          all((node) => node.props["data-testid"] === "approval-card")[0]!.props.onKeyDown as (
            event: unknown,
          ) => void
        )({
          key: "Enter",
          metaKey: true,
          nativeEvent: { isComposing: false },
          preventDefault() {},
          stopPropagation() {},
        }),
      ),
    close: () => act(() => view.unmount()),
  };
  return result;
}

const MANAGES = ["read", "operate", "manage"];

it("#4144: the card asks with its words, Allow and Don't allow, and each press sends its answer", async () => {
  const card = await shown(request(), MANAGES);
  expect(card.label).toBe("Let Ada work without asking you first? Needs your answer.");
  expect(card.text).toContain(
    "From its next run, Ada changes things and runs commands without asking you. This run still " +
      "asks. Ask before changes can be turned back on.",
  );
  expect(card.text).not.toContain(NOT_HERE);
  expect(card.buttons).toEqual(["Allow", "Don't allow"]);
  expect(card.details).toBe(0);
  await card.press("Don't allow");
  expect(card.sent).toEqual(["deny"]);
  await card.close();
  const again = await shown(request(), MANAGES);
  await again.press("Allow");
  expect(again.sent).toEqual(["allow-once"]);
  await again.close();
});

it("#4144: where bots can't be changed there is no Allow, ⌘↵ sends nothing, and the card says who may", async () => {
  const card = await shown(request(), ["read", "operate"]);
  expect(card.buttons).toEqual(["Don't allow"]);
  expect(card.text).toContain(NOT_HERE);
  await card.commandEnter();
  expect(card.sent).toEqual([]);
  await card.press("Don't allow");
  expect(card.sent).toEqual(["deny"]);
  await card.close();
  // On a device that answers no cards there is no button at all.
  const reads = await shown(request(), ["read"]);
  expect(reads.buttons).toEqual([]);
  await reads.close();
});

it("#3617: on a device nobody marked the card says how it comes to allow this, and no other line why not", async () => {
  const told = { onlyReads: true, canManage: false, computer: "studio" } as const;
  const UNMARKED =
    "This device isn't marked as yours, so it can't allow this. Mark it in Settings › Computers on studio.";
  const elses: Partial<ApprovalCard>[] = [{}, { byOwner: true }, { ownerOnly: true }];
  for (const more of elses) {
    const card = await shown(request(), MANAGES, false, told, more);
    expect(card.text.split(UNMARKED)).toHaveLength(2);
    expect(card.text).not.toContain(NOT_HERE);
    expect(card.text).not.toMatch(/Only the owner|only be allowed/);
    expect(card.buttons).toEqual(["Don't allow"]);
    await card.commandEnter();
    expect(card.sent).toEqual([]);
    await card.close();
  }
});

it.each([
  [
    { status: "answered", answer: { optionId: "stop_asking" } },
    "Allowed",
    "Ada was allowed to work without asking you, from its next run.",
  ],
  [
    { status: "answered", answer: { optionId: "decline" } },
    "Denied",
    "Ask before changes stayed on for Ada.",
  ],
  [
    { status: "closed", stopAsking: "changed" as const },
    "Closed",
    "Ask before changes was changed somewhere else first, so this card closed.",
  ],
  [{ status: "closed" }, "Closed", "The run ended before you answered. This card changed nothing."],
])(
  "#4144: settled as %o, the card says %s and what the record holds",
  async (change, tag, says) => {
    const card = await shown(request(change), MANAGES);
    expect(card.text.startsWith(`${tag}Let Ada work without asking first`)).toBe(true);
    expect(card.text).toContain(says);
    expect(card.buttons).toEqual([]);
    expect(card.details).toBe(0);
    await card.close();
  },
);

it("#6487: an allowed card says what was agreed then, not that it still holds once asking is back on", async () => {
  const card = await shown(
    request({ status: "answered", answer: { optionId: "stop_asking" } }),
    MANAGES,
  );
  expect(card.text).toContain("Ada was allowed to work without asking you, from its next run.");
  expect(card.text).not.toMatch(/Ada (works|may|can) /);
  expect(card.buttons).toEqual([]);
  await card.close();
});

it("#6487: a denied card says asking stayed on then, not that the bot still asks", async () => {
  const card = await shown(
    request({ status: "answered", answer: { optionId: "decline" } }),
    MANAGES,
  );
  expect(card.text).toContain("Ask before changes stayed on for Ada.");
  expect(card.text).not.toMatch(/still asks/);
  await card.close();
});

it("#6487: a settled Always allow for the bots' Mac is told as the answer it was", () => {
  const answered = request({
    stopAsking: undefined,
    options: [
      { id: "always_allow", label: "Always allow" },
      { id: "decline", label: "Don't allow" },
    ],
    action: { kind: "tool", computer: "consent" },
    status: "answered",
    answer: { optionId: "always_allow" },
  } as unknown as Partial<AgentRequest>);
  const card = approvalCard(answered, "ada");
  expect(card.decision).toBe("allow-always");
  const said = resolvedView(card, [], undefined, undefined, "studio");
  expect(said.saved).toBe("This answer also covered later requests of the same kind.");
  // While it waits, the card says what the answer would do.
  const waits = { ...card, status: "pending" as const, decision: null };
  expect(approvalView(waits, [], undefined, "studio").form.sentence).toBe(
    "Clawtrate remembers this for the same kind of request.",
  );
});

it("#4144: closed by a restart, the card says so", async () => {
  const card = await shown(request({ status: "closed" }), MANAGES, true);
  expect(card.text).toContain(
    "The engine restarted before you answered. This card changed nothing.",
  );
  await card.close();
});

it("#4144: the card's words here and the engine's, which an older app shows, are the same", () => {
  const { title, line } = stopAskingWords("Ada");
  expect(`${title} ${line}`).toBe(STOP_ASKING_WORDS.prompt("Ada"));
});

it("#4144: the line names who allowed it, says You only to the owner in their own app, and offers no switch without a connection", async () => {
  const said = async (by: Pick<Line, "by" | "device">, scopes: string[]) => {
    state.connection.scopes = scopes;
    let view!: Renderer;
    const line: Line = { kind: "asking-turned-off", botId: "ada", ...by };
    await act(() => void (view = create(createElement(AskingOffLine, { line, bot: "Ada" }))));
    const [region] = view.root.findAll((node) => node.type === "section");
    expect(region!.props["aria-label"]).toBe("Ada's settings");
    expect(view.root.findAll((node) => node.type === "button")).toEqual([]);
    const words = textOf(view.root);
    await act(() => view.unmount());
    return { words, engines: STOP_ASKING_WORDS.line("Ada", by), line };
  };
  type Line = Extract<EngineLine, { kind: "asking-turned-off" }>;
  const start = "It starts with Ada's next run.";
  const mine = await said({ by: "owner" }, [...MANAGES, "owner"]);
  expect(mine.words).toBe(`You turned off Ask before changes for Ada. ${start}`);
  const theirs = await said({ by: "owner" }, MANAGES);
  expect(theirs.words).toBe(`The owner turned off Ask before changes for Ada. ${start}`);
  const phone = await said({ by: "device", device: "Kitchen iPad" }, [...MANAGES, "owner"]);
  expect(phone.words).toBe(`Ask before changes for Ada was turned off on “Kitchen iPad”. ${start}`);
  const unnamed = await said({ by: "device" }, MANAGES);
  expect(unnamed.words).toBe(`Ask before changes for Ada was turned off. ${start}`);
  for (const each of [theirs, phone, unnamed]) {
    expect(each.words).toBe(each.engines);
    expect(engineLineWords(each.line, "Ada")?.before).toBe(each.words);
  }
});
