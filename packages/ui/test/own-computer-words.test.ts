// The words for the engine's own computer when its welcome says it is a PC (#2880): "this PC"
// where they would say "this Mac", and nothing else changed. How the cards look is in visual/.
import { createRequire } from "node:module";
import { initialState, type ConnectionState } from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { macControlRequest } from "../../engine/src/bots/mac-level.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { availableMac, ownMac } from "../src/format.ts";
import { macAsk, needsYouWords, type NeedsYouRow } from "../src/needs-you/words.ts";

type Instance = { children: (Instance | string)[] };
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const OWNER = ["read", "operate", "manage", "owner"];
const connected = (more: Partial<ConnectionState> = {}): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  engine: true,
  scopes: OWNER,
  canApprove: true,
  canManage: true,
  ...more,
});

beforeEach(() => {
  vi.stubGlobal("document", { activeElement: null, getElementById: () => ({}) });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  vi.unstubAllGlobals();
});

/** The text of the card for `asked`, on the app connected to `connection`. */
async function card(asked: AgentRequest, connection: ConnectionState) {
  const env = {
    taskKey: "task-1",
    bot: { id: "ada", name: "Ada" },
    bots: [{ id: "ada", name: "Ada" }],
    connection,
    connected: true,
    runOf: () => undefined,
    invoke: async () => {},
  } as unknown as CardEnv;
  await act(() => {
    tree = create(
      createElement(
        CardEnvContext.Provider,
        { value: env },
        createElement(ApprovalCardView, { card: approvalCard(asked, "ada"), domId: "card" }),
      ),
    );
  });
  return textOf(tree!.root);
}

const consent = (more: Partial<AgentRequest>): AgentRequest => ({
  id: "r1",
  turnId: "t1",
  taskId: "task-1",
  kind: "approval",
  prompt: "Ada wants to use this PC",
  options: [
    { id: "allow_once", label: "Allow for this task" },
    { id: "always_allow", label: "Always allow" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  action: { kind: "access", computer: "consent" },
  ...more,
});

describe("#2880: an app names the engine's own computer as its welcome says", () => {
  it("#2880: its owner reads this PC where the welcome says so, and this Mac where it says nothing", () => {
    expect(ownMac(connected({ ownComputer: "windows" }))).toBe("this PC");
    expect(availableMac(connected({ ownComputer: "windows" }))).toBe("this PC");
    expect(ownMac(connected())).toBe("this Mac");
    expect(availableMac(connected())).toBe("this Mac");
  });

  it("#2880: the card a View only bot asks for control with names this PC", async () => {
    const { requestId: id, ...made } = macControlRequest("t1", "r1", "Ada", "windows");
    const asked = consent({ ...(made as unknown as Partial<AgentRequest>), id });
    const open = await card(asked, connected({ ownComputer: "windows" }));
    expect(open).toContain("Let Ada control this PC?");
    expect(open).not.toContain("Mac");
  });

  it("#2880: a paired device that may only decline names the PC and its access", async () => {
    const { requestId: id, ...made } = macControlRequest("t1", "r1", "Ada", "windows");
    const asked = consent({ ...(made as unknown as Partial<AgentRequest>), id });
    const paired = connected({
      ownComputer: "windows",
      scopes: ["read", "operate", "manage"],
      computer: "studio",
    });
    const open = await card(asked, paired);
    expect(open).toContain("Let Ada control studio?");
    expect(open).toContain("Only someone who can change Ada's PC access can allow this.");
    expect(open).toContain("Don't allow");
    expect(open).not.toMatch(/Mac|Allow/u);
  });

  it("#2880: a settled card to use the PC says PC access", async () => {
    const answered = (optionId: string) =>
      consent({
        status: "answered",
        answer: { optionId },
        action: { kind: "access", computer: "consent", macAccess: "granted" },
      });
    const windows = connected({ ownComputer: "windows" });
    expect(await card(answered("allow_once"), windows)).toContain(
      "PC access allowed for this task",
    );
    expect(await card(answered("always_allow"), windows)).toContain("PC access allowed");
    expect(await card(answered("always_allow"), windows)).not.toContain("Mac");
    expect(await card(answered("always_allow"), connected())).toContain("Mac access allowed");
  });

  it("#2880: on a paired device, the engine's this PC is the computer the bots live on, as this Mac is", () => {
    expect(macAsk("Ada wants to use this PC", "studio")).toBe("Ada wants to use studio");
    expect(macAsk("Ada wants to use this Mac", "studio")).toBe("Ada wants to use studio");
    expect(macAsk("this Mac wants to see this PC for a chat someone else wrote in", "studio")).toBe(
      "this Mac wants to see studio for a chat someone else wrote in",
    );
    expect(macAsk("this PC wants to use this Mac", "studio")).toBe("this PC wants to use studio");
    expect(macAsk("Ada wants to use this PC", undefined)).toBe("Ada wants to use this PC");
  });

  it.each([
    ["use", "this Mac", "this PC", "Sam on this PC's message"],
    ["see", "this PC", "this Mac", "Sam on this Mac's routine"],
    ["use", "this PC", "this PC", "a chat Sam on this PC wrote in"],
    ["see", "this Mac", "this Mac", "a chat Sam on this Mac wrote in"],
  ])("#2880: a request to %s %s keeps the bot name %s and the source %s", (verb, here, bot, by) => {
    const prompt = `${bot} wants to ${verb} ${here} for ${by}`;
    expect(macAsk(prompt, "studio")).toBe(`${bot} wants to ${verb} studio for ${by}`);
    expect(macAsk(prompt, undefined)).toBe(prompt);
  });

  it("#2880: a paired device still names the computer in access settings and Undo", () => {
    expect(macAsk("Let this PC use this Mac without asking?", "studio")).toBe(
      "Let this PC use studio without asking?",
    );
    expect(macAsk("this Mac asks before it uses this Mac, as before.", "studio")).toBe(
      "this Mac asks before it uses studio, as before.",
    );
  });

  it("#2880: Needs you names this PC on its owner's list for a bot that asks for control", () => {
    const row = {
      botId: "ada",
      botName: "Ada",
      asking: {
        requestId: "r1",
        kind: "approval",
        prompt: "Let Ada control this PC?",
        action: { kind: "access", macControl: "asked" },
      },
    } as unknown as NeedsYouRow;
    expect(needsYouWords(row, false, undefined, "this PC").decision).toBe(
      "Let Ada control this PC?",
    );
    expect(needsYouWords(row, false, undefined, "this Mac").decision).toBe(
      "Let Ada control this Mac?",
    );
  });
});
