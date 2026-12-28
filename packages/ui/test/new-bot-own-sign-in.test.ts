// New bot and an added subscription's own sign-in (#6485): what it says of itself decides whether a
// bot can start on it, never its agent's default, whichever of the two is signed in.
import {
  initialAccountsState,
  initialState,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptAfter,
  attemptDone,
  attemptFor,
  keptAttempt,
} from "../src/bots/first-request-window.ts";
import { firstDraft } from "../src/bots/first-request.ts";
import { useHeldCreates } from "../src/bots/held-creates.ts";
import { recall, remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
/** What a check drew, taken away after it: a dialog left open holds the next one's Create. */
const drawn: Renderer[] = [];
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(async () => {
  await act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
  remember("new-bot", null);
  remember(firstDraft("gw"), null);
  for (const first of [false, true]) {
    const kept = keptAttempt("gw", first);
    if (kept) attemptDone(kept, first);
  }
  vi.unstubAllGlobals();
});

type Own = GatewayAccount["ownSignIn"];
const DEFAULT = "codex:codex";
const WORK = "codex:w1";

const row = (id: string, more: Partial<GatewayAccount> = {}): GatewayAccount => ({
  ...{ id, provider: id.split(":")[0]!, label: "Default", type: null, status: "ok" },
  ...{ expiresAt: null, kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...{ title: "Your ChatGPT plan", subscription: id.split(":")[1]! },
  ...more,
});
/**
 * Codex's own and Work, as the engine's client folds them: Work's `status` is Codex's own, and
 * `ownSignIn` is what a look of Work's folder found.
 */
const both = (own: "ok" | "missing", work: Own, more: Partial<GatewayAccount> = {}) => [
  row(DEFAULT, { status: own }),
  row(WORK, {
    status: own,
    label: "Work",
    title: "Work",
    ...(work && { ownSignIn: work }),
    ...more,
  }),
];
const model = (provider: string) => ({
  ...{ provider, id: "default", name: `${provider} picks`, available: true, levels: [] },
  defaultLevel: null,
});

const stateOf = (
  accounts: GatewayAccount[],
  more: { at?: number; bindings?: string[]; homes?: boolean } = {},
): ClawtrateState => {
  const read = { gatewayId: "gw", target: 1, connectedAt: more.at ?? 1 };
  return {
    ...initialState,
    connection: {
      ...{ ...initialState.connection, ...read, status: "connected", gatewayUrl: "ws://e" },
      ...{ engine: true, computer: "this Mac", canOperate: true, canManage: true },
    },
    engineAgents: [
      { agent: "codex", state: "ready", canSignIn: true } as EngineAgent,
      { agent: "claude", state: "ready", canSignIn: true } as EngineAgent,
    ],
    ...(more.homes && {
      botHomeId: "mac",
      botHomes: [
        {
          ...{ id: "mac", name: "this Mac", kind: "here", current: true, connected: true },
          ...{ gatewayId: "gw", bots: [], canManage: true, canOperate: true },
        } as unknown as BotHome,
      ],
    }),
    accounts: {
      ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
      ...{ labels: true, accounts, models: [model("codex"), model("claude")] },
      bindings: (more.bindings ?? []).map((account, n) => ({
        ...{ botId: `b${n}`, provider: "codex", model: "default", account, mode: "account" },
      })) as never,
    },
  };
};

/** The dialog on its Runs on step, or first setup, over a state a check can change. */
async function open(
  start: ClawtrateState,
  { first = false, draft = {} }: { first?: boolean; draft?: object } = {},
) {
  let state = start;
  const sent: BridgeCommand[] = [];
  const onClose = vi.fn();
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.resolve();
    },
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  if (!first)
    remember("new-bot", {
      draft: { name: "Ada", job: "Plans trips.", picture: null, account: null, ...draft },
      step: "account",
    });
  const shown = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(NewBot, {
        ...{ state, first, canSetUp: true, onClose, onCreated: () => {} },
      }),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(shown());
  });
  drawn.push(tree);
  const radio = (id: string) =>
    tree.root.findAll((node) => node.type === "button" && node.props["data-value"] === id)[0]!;
  const button = (name: string) =>
    tree.root.findAll((node) => node.type === "button" && textOf(node) === name)[0];
  const press = (node: { props: Record<string, unknown> }) =>
    act(async () => (node.props.onClick as () => void)());
  return {
    onClose,
    radio,
    button,
    press,
    choose: (id: string) => press(radio(id)),
    /** Whether a row can be chosen, and what is heard of it. */
    can: (id: string) => radio(id).props["aria-disabled"] !== true,
    heard: (id: string) => String(radio(id).props["aria-label"]).replaceAll("\u00a0", " "),
    chosen: () =>
      tree.root
        .findAll((node) => node.type === "button" && node.props["aria-checked"] === true)
        .flatMap((node) => node.props["data-value"] ?? []),
    create: () =>
      tree.root.findAll(
        (node) => node.type === "button" && node.props["data-testid"] === "create",
      )[0]!,
    /** The lines under Create, as they are said. */
    text: () =>
      tree.root
        .findAll((node) => node.type === "p" && node.props.className !== "b-lead")
        .map((node) => textOf(node))
        .join("\n")
        .replaceAll("\u00a0", " "),
    type: (at: string, value: string) =>
      act(async () =>
        (
          tree.root.findAll(
            ({ type, props }) => (type === "input" || type === "textarea") && props.id === at,
          )[0]!.props.onChange as (event: object) => void
        )({ target: { value } }),
      ),
    creates: () => sent.filter((each) => each.type === "createBot"),
    looksAsked: () => sent.filter((each) => each.type === "refreshAccounts"),
    now: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        tree.update(shown());
      }),
    close: () => act(async () => tree.update(null)),
  };
}

describe("New bot goes by each subscription's own sign-in", () => {
  for (const first of [false, true]) {
    const where = first ? "first setup" : "New bot";

    it(`#6485: ${where} offers and starts on Work signed in while Codex's own is signed out`, async () => {
      const dialog = await open(stateOf(both("missing", "ready")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([false, true]);
      expect(dialog.heard(DEFAULT)).toBe("Codex, Not signed in");
      expect(dialog.heard(WORK)).toBe("Codex · Work");
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK, provider: "codex" }]);
    });

    it(`#6485: ${where} never offers Work signed out while Codex's own is signed in`, async () => {
      const dialog = await open(stateOf(both("ok", "not-signed-in")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([true, false]);
      expect(dialog.heard(WORK)).toBe("Codex · Work, Not signed in");
      expect(dialog.chosen()).toEqual([DEFAULT]);
      await dialog.choose(WORK);
      expect(dialog.chosen()).toEqual([DEFAULT]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: DEFAULT }]);
    });

    it(`#6485: ${where} offers both signed in, and neither signed out`, async () => {
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      expect([dialog.can(DEFAULT), dialog.can(WORK)]).toEqual([true, true]);
      await dialog.close();
      remember("new-bot", null);
      const none = await open(stateOf(both("missing", "not-signed-in")), { first });
      expect([none.can(DEFAULT), none.can(WORK)]).toEqual([false, false]);
      expect(none.chosen()).toEqual([]);
      expect(none.create().props.disabled).toBe(true);
    });

    it(`#6485: ${where} holds the draft on Work when it signs out, and makes the bot there once it is back`, async () => {
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      await dialog.choose(WORK);
      await dialog.now(stateOf(both("ok", "not-signed-in")));
      expect(dialog.chosen()).toEqual([WORK]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain(
        "Codex · Work isn't signed in on this Mac, so it can't run this bot.",
      );
      await dialog.press(dialog.create());
      expect(dialog.creates()).toEqual([]);
      await dialog.now(stateOf(both("ok", "ready")));
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK }]);
    });

    it(`#6485: ${where} leads from Work signed out to its own sign-in, with the draft kept`, async () => {
      const opened: string[] = [];
      const forget = setProvidersPageHandler((account) => opened.push(account));
      const dialog = await open(stateOf(both("ok", "ready")), { first });
      await dialog.choose(WORK);
      expect(dialog.button("Sign in")).toBeUndefined();
      await dialog.now(stateOf(both("ok", "not-signed-in")));
      await dialog.press(dialog.button("Sign in")!);
      expect(opened).toEqual([WORK]);
      expect(dialog.onClose).toHaveBeenCalledTimes(1);
      const kept = first
        ? recall<{ account: string }>(firstDraft("gw"))
        : recall<{ draft: { account: string; job: string } }>("new-bot")?.draft;
      expect(kept).toMatchObject({ account: WORK, ...(first ? {} : { job: "Plans trips." }) });
      forget();
    });
  }

  it("#6485: only a finished look makes Work usable, and a row says what is known of it", async () => {
    const said: [Own, Partial<GatewayAccount>, string, boolean][] = [
      ["unchecked", {}, "Codex · Work, Not checked yet", false],
      ["unchecked", { neverSignedIn: true }, "Codex · Work, Not signed in", false],
      ["not-found", {}, "Codex · Work, Not on this Mac", false],
      [
        "not-signed-in",
        { ownSignedOutBecause: "unreachable" },
        "Codex · Work, Clawtrate can’t reach this sign-in",
        false,
      ],
      // Its program is there and doesn't say, as OpenCode's: nothing is known against it.
      ["unknown", {}, "Codex · Work", true],
      // An engine that says nothing of it.
      [undefined, {}, "Codex · Work", true],
    ];
    for (const [work, more, heard, can] of said) {
      const dialog = await open(stateOf(both("ok", work, more)));
      expect([dialog.heard(WORK).replace(/\.$/, ""), dialog.can(WORK)]).toEqual([heard, can]);
      await dialog.close();
      remember("new-bot", null);
    }
  });

  it("#6485: subscriptions that read alike are told apart by which one was chosen, never by name", async () => {
    const twin = (id: string, own: NonNullable<Own>) =>
      row(id, { label: "Fieldwork", title: "Fieldwork", ownSignIn: own });
    const list = [
      row(DEFAULT),
      twin("codex:a", "not-signed-in"),
      twin("codex:b", "ready"),
      twin("claude:c", "ready"),
    ];
    const dialog = await open(stateOf(list));
    expect(list.map(({ id }) => dialog.can(id))).toEqual([true, false, true, true]);
    await dialog.choose("codex:b");
    // The other of that name changes; the one chosen doesn't.
    await dialog.now(stateOf([list[0]!, twin("codex:a", "ready"), ...list.slice(2)]));
    expect(dialog.chosen()).toEqual(["codex:b"]);
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: "codex:b", provider: "codex" }]);
  });
});

describe("New bot reads each added subscription again", () => {
  it("#6485: as it opens, after a reconnect, and on Check again beside one not checked", async () => {
    const dialog = await open(stateOf(both("ok", "unchecked")));
    expect(dialog.looksAsked()).toEqual([{ type: "refreshAccounts", named: true }]);
    await dialog.now(stateOf(both("ok", "unchecked"), { at: 2 }));
    expect(dialog.looksAsked()).toHaveLength(2);
    await dialog.press(dialog.button("Check again")!);
    expect(dialog.looksAsked().at(-1)).toEqual({
      ...{ type: "refreshAccounts", fresh: true, named: true },
    });
  });

  it("#6485: the last bot's subscription is suggested while it is looked at, and Create waits for that look", async () => {
    const last = { bindings: [WORK] };
    for (const own of ["ok", "missing"] as const) {
      const dialog = await open(stateOf(both(own, "unchecked"), last));
      expect(dialog.chosen()).toEqual([WORK]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.button("Set up an agent")).toBeUndefined();
      await dialog.now(stateOf(both(own, "ready"), last));
      expect(dialog.chosen()).toEqual([WORK]);
      await dialog.press(dialog.create());
      expect(dialog.creates()).toMatchObject([{ account: WORK }]);
      await dialog.close();
      remember("new-bot", null);
      attemptDone(keptAttempt("gw")!);
    }
  });
});

describe("a choice is never changed for the person", () => {
  it("#6485: first setup with something typed stays on the subscription it showed when another signs in or that one signs out", async () => {
    const dialog = await open(stateOf(both("missing", "ready")), { first: true });
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.type("b-job", "Plans trips.");
    await dialog.now(stateOf(both("ok", "ready")));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf(both("ok", "not-signed-in")));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.press(dialog.create());
    expect(dialog.creates()).toEqual([]);
    expect(dialog.text()).toContain("Codex · Work isn't signed in on this Mac");
    await dialog.now(stateOf(both("ok", "ready")));
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: WORK }]);
  });

  it("#6485: New bot starts nowhere else once the one it suggested was removed", async () => {
    const last = { bindings: [WORK] };
    const dialog = await open(stateOf(both("ok", "ready"), { ...last, homes: true }), {
      draft: { homeId: "mac" },
    });
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf([row(DEFAULT)], { homes: true }));
    expect(dialog.chosen()).toEqual([]);
    expect(dialog.create().props.disabled).toBe(true);
  });

  it("#6485: Work stays chosen across a reconnect with other machines listed, signed in or out", async () => {
    const homes = { homes: true };
    const dialog = await open(stateOf(both("ok", "ready"), homes), { draft: { homeId: "mac" } });
    await dialog.choose(WORK);
    await dialog.now(stateOf(both("ok", "unchecked"), { ...homes, at: 2 }));
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.create().props.disabled).toBe(true);
    await dialog.now(stateOf(both("ok", "not-signed-in"), { ...homes, at: 2 }));
    expect(dialog.chosen()).toEqual([WORK]);
    await dialog.now(stateOf(both("ok", "ready"), { ...homes, at: 2 }));
    await dialog.press(dialog.create());
    expect(dialog.creates()).toMatchObject([{ account: WORK }]);
  });

  it("#6485: a person who loses the right to make bots has their choice cleared, not kept for later", async () => {
    const homes = { homes: true };
    const dialog = await open(stateOf(both("ok", "ready"), homes), { draft: { homeId: "mac" } });
    await dialog.choose(WORK);
    const now = stateOf(both("ok", "ready"), homes);
    await dialog.now({ ...now, connection: { ...now.connection, canManage: false } });
    await dialog.now(now);
    expect(dialog.chosen()).not.toContain(WORK);
  });

  it("#6485: with Work removed, nothing takes its place until the person chooses", async () => {
    for (const homes of [false, true]) {
      const dialog = await open(stateOf(both("ok", "ready"), { homes }), {
        draft: homes ? { homeId: "mac" } : {},
      });
      await dialog.choose(WORK);
      await dialog.now(stateOf([row(DEFAULT)], { homes }));
      expect(dialog.chosen()).toEqual([]);
      expect(dialog.create().props.disabled).toBe(true);
      expect(dialog.text()).toContain("Choose what this bot runs on.");
      await dialog.close();
    }
  });
});

describe("a Create held for Work", () => {
  const CHOSE = {
    ...{ name: "Ada", account: WORK, provider: "codex", model: "default" },
    ...{ effort: null, permissions: "ask" as const },
  };
  /** The window with New bot closed, its Create waiting. */
  async function held(state: ClawtrateState) {
    const sent: BridgeCommand[] = [];
    const take = (command: BridgeCommand) => {
      sent.push(command);
      return new Promise<never>(() => {});
    };
    const bridge = {
      getState: () => state,
      invoke: take,
      send: take,
    } as unknown as ClawtrateBridge;
    const Window = () => (useHeldCreates(bridge, state), null);
    // Its last try went on an earlier connection, so it goes again by itself on this one.
    attemptAfter(
      attemptFor(null, "", [], "gw", CHOSE, false, "earlier"),
      new Error("The engine didn't confirm it."),
    );
    await act(async () => void drawn.push(create(createElement(Window))));
    return sent;
  }

  it("#6485: goes again to Work once its own look says it is signed in, whatever Codex's own is", async () => {
    expect(await held(stateOf(both("missing", "ready")))).toMatchObject([
      { type: "createBot", account: WORK },
    ]);
  });

  it("#6485: waits for a look of Work, and never goes while Work is signed out", async () => {
    expect(await held(stateOf(both("ok", "unchecked")))).toEqual([
      { type: "refreshAccounts", named: true },
    ]);
    attemptDone(keptAttempt("gw")!);
    expect(await held(stateOf(both("ok", "not-signed-in")))).toEqual([]);
  });

  it("#6485: New bot opened on it keeps it while Work is being looked at", async () => {
    attemptAfter(attemptFor(null, "", [], "gw", CHOSE), new Error("The engine didn't confirm it."));
    const dialog = await open(stateOf(both("ok", "unchecked")));
    expect(dialog.chosen()).toEqual([WORK]);
    expect(dialog.text()).not.toContain("can't be used now");
    await dialog.press(dialog.create());
    expect(dialog.creates()).toEqual([]);
    expect(keptAttempt("gw")).not.toBeNull();
  });
});
