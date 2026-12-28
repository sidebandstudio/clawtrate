// Settings › Connections' "Set up a task": which jobs and accounts it offers, what counts as
// missing for a bot, and how what is missing is turned on.
import type {
  Bot,
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  GoogleAbility,
  GoogleAccount,
  GoogleOffer,
} from "@clawtrate/core";
import { initialState } from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { botsToldApart } from "../src/connections/bot-words.ts";
import { useConnectionsSection } from "../src/connections/Connections.tsx";
import { connectionPage } from "../src/connections/ConnectionsList.tsx";
import { SetUpTaskDialog } from "../src/connections/SetUpTask.tsx";
import { firstTaskBot, turnOn } from "../src/connections/task-access.ts";
import {
  choicesFor,
  failedWords,
  jobsFor,
  missingFor,
  rowAdded,
  shortOf,
  TASK_WORDS,
  type Job,
  type Missing,
} from "../src/connections/task-words.ts";
import { ABILITY_WORDS, ACCESS_WORDS } from "../src/connections/words.ts";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const PIP: Bot = {
  id: "pip",
  name: "Pip",
  model: null,
  emoji: null,
  avatarUrl: null,
  theme: null,
  isDefault: false,
};
const OTTO: Bot = { ...PIP, id: "otto", name: "Otto" };
const blocked = (bot: Bot): Bot => ({
  ...bot,
  google: {
    access: `${bot.name} can't use your Google account on this model. Its maker may use chats to improve its AI.`,
  },
});
const OFFER: GoogleOffer = { groups: ["mail", "calendar"], disconnect: true };
const account = (id: string, more: Partial<GoogleAccount> = {}): GoogleAccount => ({
  id,
  address: `${id}@example.com`,
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  grantsKnown: true,
  bots: [],
  ...more,
});
const holding = (
  allowed: GoogleAbility[],
  more: Partial<GoogleAccount["bots"][number]> = {},
): Partial<GoogleAccount> => ({
  bots: [{ botId: "pip", allowed, renew: [], stored: true, ...more }],
});
const names = (of: GoogleAccount, job: Job, offer?: GoogleOffer, reads = false) =>
  missingFor(of, PIP, job, offer, reads).map(({ ability }) => ability);

it("#5881: Set up a task prefers the chosen bot or the first whose model can use Google", () => {
  const held = { ...OTTO, google: { choice: "Turn off Otto's Google access first." } };
  expect(firstTaskBot([PIP, held], "otto")).toBe(held);
  expect(firstTaskBot([blocked(OTTO), PIP, { ...PIP, id: "maple" }], "otto")).toBe(PIP);
  expect(firstTaskBot([blocked(OTTO), PIP], "gone")).toBe(PIP);
  expect(firstTaskBot([blocked(OTTO), blocked(PIP)], "pip")?.id).toBe("pip");
  expect(firstTaskBot([blocked(OTTO), blocked(PIP)], null)?.id).toBe("otto");
  expect(firstTaskBot([], null)).toBeUndefined();
});

it.each([
  ["calendar", "read Calendar"],
  ["draft", "use Gmail"],
] as const)(
  "#5881: Set up a task names the bot and keeps blocked %s changes off through review",
  async (job, use) => {
    const onAllow = vi.fn(async () => null);
    const onView = vi.fn();
    const draw = (bot: Bot, desk = account("desk")) =>
      createElement(SetUpTaskDialog, {
        accounts: [desk],
        bots: [bot, PIP],
        first: "otto",
        offer: OFFER,
        reviewed: 7,
        stamp: { gatewayId: "engine", target: 1, hello: 1 },
        busy: false,
        onAllow,
        onView,
        onGone: vi.fn(),
        onClose: vi.fn(),
      });
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(draw(OTTO));
    });
    // Its model changes while only the jobs are shown.
    await act(() => tree.update(draw(blocked(OTTO))));
    const botField = () =>
      tree.root.findAll((node) => node.props.label === "Bot" && !!node.props.onChoose)[0]!;
    const button = (name: string) =>
      tree.root.findAll((node) => node.type === "button" && textOf(node) === name)[0]!;
    const press = (node: Instance) => act(() => (node.props.onClick as () => void)());
    const warnings = () => tree.root.findAllByProps({ role: "alert" }).map(textOf);
    const warning = `Otto can't ${use} on this model. Choose another bot.`;

    await press(tree.root.findAllByProps({ "data-page": `task-${job}` })[0]!);
    expect(botField().props.value).toBe("pip");
    await act(() => (botField().props.onChoose as (id: string) => void)("otto"));
    expect(warnings()).toEqual([warning]);
    expect(button("Review access").props["aria-disabled"]).toBe(true);
    await press(button("Review access"));
    expect(botField().props.value).toBe("otto");

    await act(() => tree.update(draw(OTTO)));
    expect(warnings()).toEqual([]);
    await press(button("Review access"));
    expect(button("Allow access").props["aria-disabled"]).toBeUndefined();
    await act(() => tree.update(draw(blocked(OTTO))));
    expect(warnings()).toEqual([warning]);
    expect(button("Allow access").props["aria-disabled"]).toBe(true);
    await press(button("Allow access"));
    expect(onAllow).not.toHaveBeenCalled();

    if (job === "draft") {
      const lost = account("desk", { offered: ["read", "calendar-read"] });
      await act(() => tree.update(draw(blocked(OTTO), lost)));
      expect(button("Add permission").props["aria-disabled"]).toBe(true);
      await press(button("Add permission"));
      expect(tree.root.findAll((node) => node.type === "dialog")).toHaveLength(1);
    }
    const desk = account("desk", holding(["calendar-read", "draft"], { botId: "otto" }));
    await act(() => tree.update(draw(blocked(OTTO), desk)));
    await press(button("Back"));
    await press(button("Review access"));
    await press(button("View settings"));
    expect(onView).toHaveBeenCalledWith(desk, blocked(OTTO));
    await act(() => tree.unmount());
  },
);

/** "Prepare email drafts" open on its bot and account, `desk` being the one account. */
async function drafting(desk: GoogleAccount, offer = OFFER) {
  const onAllow = vi.fn(async (..._sent: unknown[]) => null);
  const draw = (accounts: GoogleAccount[], bots = [PIP, OTTO]) =>
    createElement(SetUpTaskDialog, {
      ...{ accounts, bots, first: "pip", offer, reviewed: 7, busy: false, onAllow },
      stamp: { gatewayId: "engine", target: 1, hello: 1 },
      ...{ onView: vi.fn(), onGone: vi.fn(), onClose: vi.fn() },
    });
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(draw([desk]));
  });
  const find = (props: Record<string, unknown>) =>
    tree.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        Object.entries(props).every(([key, value]) => node.props[key] === value),
    );
  const pressed = (node: Instance | undefined) => act(() => (node!.props.onClick as () => void)());
  const press = (name: string) =>
    pressed(find({ type: "button" }).find((node) => textOf(node) === name));
  await pressed(find({ "data-page": "task-draft" })[0]);
  /** All the card says, as drawn: each element's own words, in order. */
  const words = () =>
    find({ className: "cx-task" })[0]!
      .findAll((node) => typeof node.type === "string")
      .flatMap(({ props }) => [props.children].flat())
      .filter((each) => typeof each === "string")
      .join("");
  return {
    onAllow,
    press,
    update: (accounts: GoogleAccount[], bots?: Bot[]) =>
      act(() => tree.update(draw(accounts, bots))),
    choose: (label: "Bot" | "Account", id: string) =>
      act(() =>
        (
          tree.root.findAll((node) => node.props.label === label && !!node.props.onChoose)[0]!.props
            .onChoose as (id: string) => void
        )(id),
      ),
    /** The switch for reading; none where it isn't a choice. */
    reads: () => find({ role: "switch", "data-testid": "task-reads" })[0],
    flip: () => pressed(find({ role: "switch", "data-testid": "task-reads" })[0]),
    words,
    /** The access the review lists. */
    listed: () =>
      (["read", "draft", "calendar-read"] as const).filter((ability) =>
        words().includes(ABILITY_WORDS[ability].line),
      ),
    asked: () =>
      onAllow.mock.calls.map(([, bot, , , missing]) => [
        (bot as Bot).id,
        (missing as Missing[]).map(({ ability }) => ability),
      ]),
    end: () => act(() => tree.unmount()),
  };
}

describe("Prepare email drafts", () => {
  it("#6667: gives drafts alone unless reading mail is turned on too, and says what reading is for", async () => {
    const card = await drafting(account("desk"));
    expect(card.reads()!.props["aria-checked"]).toBe(false);
    expect(card.words()).toContain("Read GmailOptional, so it can answer a message.");
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    expect(card.words()).toContain("Sending permissions won't change.");
    expect(card.onAllow).not.toHaveBeenCalled();
    await card.press("Allow access");
    expect(card.asked()).toEqual([["pip", ["draft"]]]);
    await card.end();
  });

  it("#6667: with reading turned on, the review lists both before either is given", async () => {
    const card = await drafting(account("desk"));
    await card.flip();
    expect(card.reads()!.props["aria-checked"]).toBe(true);
    await card.press("Review access");
    expect(card.listed()).toEqual(["read", "draft"]);
    // Changed back on the step before, and the review follows it.
    await card.press("Back");
    await card.flip();
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    await card.press("Back");
    await card.flip();
    await card.press("Review access");
    await card.press("Allow access");
    expect(card.asked()).toEqual([["pip", ["read", "draft"]]]);
    await card.end();
  });

  it("#6667: with drafts already on nothing is missing, and reading is added only when chosen", async () => {
    const card = await drafting(account("desk", holding(["draft"])));
    await card.press("Review access");
    expect(card.words()).toContain("Everything Pip needs is already on.");
    expect(card.listed()).toEqual([]);
    await card.press("Back");
    await card.flip();
    await card.press("Review access");
    expect(card.listed()).toEqual(["read"]);
    await card.press("Allow access");
    expect(card.asked()).toEqual([["pip", ["read"]]]);
    await card.end();
  });

  it("#6667: reading a bot has already is said and kept, and is no choice here", async () => {
    const card = await drafting(account("desk", holding(["read"])));
    expect(card.reads()).toBeUndefined();
    expect(card.words()).toContain("Read GmailOptional, so it can answer a message.Already on");
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    await card.press("Allow access");
    expect(card.asked()).toEqual([["pip", ["draft"]]]);
    await card.end();
  });

  it("#6667: reading chosen for one bot or account isn't chosen for another", async () => {
    const [desk, shop] = [account("desk"), account("shop")];
    const card = await drafting(desk);
    await card.update([desk, shop]);
    await card.flip();
    await card.choose("Bot", "otto");
    expect(card.reads()!.props["aria-checked"]).toBe(false);
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    await card.press("Back");
    await card.flip();
    await card.choose("Account", "shop");
    expect(card.reads()!.props["aria-checked"]).toBe(false);
    // Nor for the account that takes the place of the one it was chosen on.
    await card.flip();
    await card.update([desk]);
    expect(card.reads()!.props["aria-checked"]).toBe(false);
    await card.end();
  });

  it("#6667: drafts can be set up where the sign-in can't read mail, and reading is offered only where it can be added", async () => {
    const drafts = account("desk", { offered: ["draft"] });
    const card = await drafting(drafts);
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    await card.press("Back");
    await card.flip();
    await card.press("Review access");
    // Added at Google first, and nothing is given before that.
    expect(card.words()).toContain(`Read Gmail${ACCESS_WORDS.notHeld}`);
    expect(card.words()).not.toContain("Allow access");
    await card.end();

    // It holds the calendar too, which this build can't ask for, so mail can't be asked for again.
    const stuck = await drafting(account("desk", { offered: ["draft", "calendar-read"] }), {
      groups: ["mail"],
      disconnect: true,
    });
    expect(stuck.reads()).toBeUndefined();
    expect(stuck.words()).not.toContain("Read Gmail");
    await stuck.press("Review access");
    expect(stuck.listed()).toEqual(["draft"]);
    await stuck.end();
  });

  it("#6667: on a model that can't use Google, reading can't be turned on", async () => {
    const card = await drafting(account("desk"));
    await card.update([account("desk")], [blocked(PIP), blocked(OTTO)]);
    expect(card.reads()!.props.disabled).toBe(true);
    await card.end();
  });

  it("#6667: once the chosen bot is gone, reading chosen for it is off and can't be turned on until another bot is chosen", async () => {
    const card = await drafting(account("desk"));
    await card.flip();
    await card.update([account("desk")], [OTTO]);
    expect(card.reads()!.props).toMatchObject({ "aria-checked": false, disabled: true });
    await card.choose("Bot", "otto");
    expect(card.reads()!.props).toMatchObject({ "aria-checked": false, disabled: false });
    await card.press("Review access");
    expect(card.listed()).toEqual(["draft"]);
    await card.end();
  });
});

it.each([
  ["labels", "Invoices", "Travel", "Reed · Invoices", "Reed · Travel"],
  [
    "places in the list",
    "Letters",
    "Letters",
    "1 of 2 · Reed · Letters",
    "2 of 2 · Reed · Letters",
  ],
])(
  "#6647: two bots named alike are told apart by their %s wherever one gets mail access, and only the reviewed one does",
  async (_by, northLabel, southLabel, north, south) => {
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    const bots: Bot[] = [
      { ...PIP, id: "north", name: "Reed", theme: northLabel },
      { ...PIP, id: "south", name: "Reed", theme: southLabel },
    ];
    const had = { botId: "north", allowed: ["calendar-read" as const], renew: [], stored: true };
    let state = {
      ...initialState,
      bots,
      people: [],
      connection: {
        ...initialState.connection,
        ...{ status: "connected", engine: true, scopes: ["owner"], google: OFFER, hello: 1 },
      },
      connections: {
        reviewed: 7,
        accounts: [
          account("desk", {
            bots: [had, { botId: "south", allowed: ["read"], renew: [], stored: true }],
          }),
        ],
      },
    } as unknown as ClawtrateState;
    const before = state.connections;
    const listeners = new Set<() => void>();
    const sent: BridgeCommand[] = [];
    const bridge = {
      info: { kind: "desktop", version: "0.0.0-test" },
      getState: () => state,
      subscribe: (told: () => void) => (listeners.add(told), () => listeners.delete(told)),
      invoke: async (command: BridgeCommand) => {
        if (command.type === "listBotChangers") return [];
        sent.push(command);
        if (command.type !== "setGoogleAccess") throw new Error(command.type);
        const desk = state.connections!.accounts[0]!;
        const grants = desk.bots.map((each) =>
          each.botId === command.botId
            ? { ...each, allowed: [...each.allowed, ...command.abilities] }
            : each,
        );
        state = {
          ...state,
          connections: { reviewed: 8, accounts: [{ ...desk, bots: grants }] },
        };
        for (const told of listeners) told();
      },
    } as unknown as ClawtrateBridge;
    const said: string[] = [];
    const announce = (text: string) => void said.push(text);
    const Section = () => {
      const { actions, back, body } = useConnectionsSection({
        ...{ bots, back: null, announce, shown: true, asked: null, engine: undefined },
        ...{ openUpdates: () => {}, notYet: false, t3Code: { row: null, missingOn: null } },
        openBot: null,
      });
      return createElement("main", null, back, actions, body);
    };
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Section) }));
    });
    const find = (props: Record<string, unknown>) =>
      tree.root.findAll(
        (node) =>
          typeof node.type === "string" &&
          Object.entries(props).every(([key, value]) => node.props[key] === value),
      );
    const press = (node: Instance | undefined) =>
      act(async () => (node!.props.onClick as () => void)());
    const button = (name: string) => find({ type: "button" }).find((node) => textOf(node) === name);
    const picker = () =>
      tree.root.findAll((node) => node.props.label === "Bot" && !!node.props.onChoose)[0]!;
    const choose = (id: string) =>
      act(async () => (picker().props.onChoose as (id: string) => void)(id));
    /** The bot's field as it is read out. */
    const field = () =>
      find({ type: "button", "aria-haspopup": "menu" }).map((node) => node.props["aria-label"])[0];
    const reviewing = () => textOf(find({ className: "cx-card-line cx-task-for" })[0]!);
    const begin = async () => {
      await press(find({ "data-testid": "connections-start" })[0]);
      await press(find({ "data-page": "task-draft" })[0]);
    };

    // By bot, and on the account's own tabs.
    await press(find({ role: "radio" }).find((node) => textOf(node) === "By bot"));
    expect(find({ className: "cx-bot-name" }).map(textOf)).toEqual([north, south]);
    await press(find({ role: "radio" }).find((node) => textOf(node) === "By app"));
    await press(find({ "data-page": connectionPage("desk") })[0]);
    expect(find({ role: "tab" }).map(textOf)).toEqual([north, south]);
    await press(find({ "aria-label": "Back to Connections" })[0]);

    // The review follows the choice, also once it changes, and closing it changes nothing.
    await begin();
    expect(picker().props.choices).toEqual([
      { value: "north", label: north },
      { value: "south", label: south },
    ]);
    for (const [id, name] of [
      ["north", north],
      ["south", south],
    ] as const) {
      await choose(id);
      expect(field()).toBe(`Bot: ${name}`);
      await press(button("Review access"));
      expect(reviewing()).toBe(`${name} · desk@example.com`);
      await press(button("Back"));
    }
    await press(button("Review access"));
    await press(find({ "aria-label": ACCESS_WORDS.close })[0]);
    expect(find({ "data-testid": "connections-task" })).toEqual([]);
    expect(sent).toEqual([]);
    expect(state.connections).toBe(before);

    await begin();
    await choose("south");
    await press(button("Review access"));
    expect(reviewing()).toBe(`${south} · desk@example.com`);
    await press(button("Allow access"));
    expect(sent).toEqual([
      {
        ...{ type: "setGoogleAccess", connectionId: "desk", botId: "south", mode: "allow" },
        ...{ abilities: ["draft"], reviewed: 7, stamp: { gatewayId: null, target: 0, hello: 1 } },
      },
    ]);
    expect(state.connections!.accounts[0]!.bots).toEqual([
      had,
      { botId: "south", allowed: ["read", "draft"], renew: [], stored: true },
    ]);
    expect(said).toEqual([`Access updated for ${south}.`]);
    await act(() => tree.unmount());
    vi.unstubAllGlobals();
  },
);

describe("Set up a task: the bot chosen goes", () => {
  const reed = (id: string, theme: string | null = null): Bot => ({
    ...PIP,
    ...{ id, name: "Reed", theme },
  });
  /** The card on "Prepare email drafts", its bots named as Connections names them. */
  const drafting = async (first: Bot[]) => {
    const onAllow = vi.fn(async (..._sent: unknown[]) => null);
    const draw = (bots: Bot[]) =>
      createElement(SetUpTaskDialog, {
        ...{ accounts: [account("desk")], bots: botsToldApart(bots), first: null, offer: OFFER },
        ...{ reviewed: 7, stamp: { gatewayId: "engine", target: 1, hello: 1 }, busy: false },
        ...{ onAllow, onView: vi.fn(), onGone: vi.fn(), onClose: vi.fn() },
      });
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(draw(first));
    });
    const find = (props: Record<string, unknown>) =>
      tree.root.findAll(
        (node) =>
          typeof node.type === "string" &&
          Object.entries(props).every(([key, value]) => node.props[key] === value),
      );
    const button = (name: string) => find({ type: "button" }).find((node) => textOf(node) === name);
    const press = (node: Instance | undefined) => act(() => (node!.props.onClick as () => void)());
    const open = () => press(find({ "data-page": "task-draft" })[0]);
    await open();
    return {
      onAllow,
      open,
      button,
      press: (name: string) => press(button(name)),
      list: (bots: Bot[]) => act(() => tree.update(draw(bots))),
      choose: (id: string) =>
        act(() =>
          (
            tree.root.findAll((node) => node.props.label === "Bot" && !!node.props.onChoose)[0]!
              .props.onChoose as (id: string) => void
          )(id),
        ),
      /** The bot's field as it is read out. */
      field: () =>
        find({ type: "button", "aria-haspopup": "menu" }).map(
          (node) => node.props["aria-label"],
        )[0],
      warnings: () => find({ role: "alert" }).map(textOf),
      reviewing: () => find({ className: "cx-card-line cx-task-for" }).map(textOf)[0],
      end: () => act(() => tree.unmount()),
    };
  };

  it.each([
    ["one bot", [reed("south", "Travel")]],
    ["two bots", [reed("south"), reed("west")]],
  ])(
    "#6647: once the chosen bot is gone, with %s left none is chosen until the owner chooses again",
    async (_left, left) => {
      const card = await drafting([reed("north"), ...left]);
      await card.choose("north");
      await card.list(left);
      expect(card.field()).toBe("Bot: Choose a bot");
      expect(card.warnings()).toEqual(["That bot is gone. Choose another."]);
      expect(card.button("Review access")!.props["aria-disabled"]).toBe(true);
      await card.press("Review access");
      expect(card.reviewing()).toBeUndefined();
      // Nor does opening the job again choose one.
      await card.press("Back");
      await card.open();
      expect(card.field()).toBe("Bot: Choose a bot");
      expect(card.onAllow).not.toHaveBeenCalled();
      await card.end();
    },
  );

  it("#6647: a bot that goes while its access is reviewed takes the review with it, and no other bot takes its place", async () => {
    const [north, south] = [reed("north"), reed("south")];
    const card = await drafting([north, south]);
    await card.choose("north");
    await card.press("Review access");
    expect(card.reviewing()).toBe("1 of 2 · Reed · desk@example.com");
    await card.list([south]);
    expect(card.reviewing()).toBeUndefined();
    expect(card.button("Allow access")).toBeUndefined();
    expect(card.field()).toBe("Bot: Choose a bot");
    expect(card.warnings()).toEqual(["That bot is gone. Choose another."]);
    expect(card.button("Review access")!.props["aria-disabled"]).toBe(true);
    // Chosen on purpose, the one left can be set up.
    await card.choose("south");
    expect(card.button("Review access")!.props["aria-disabled"]).toBeUndefined();
    await card.press("Review access");
    expect(card.reviewing()).toBe("Reed · desk@example.com");
    expect(card.onAllow).not.toHaveBeenCalled();
    await card.press("Allow access");
    expect(card.onAllow.mock.calls.map(([, bot]) => (bot as Bot).id)).toEqual(["south"]);
    await card.end();
  });

  it("#6647: a reviewed bot whose name reads otherwise as another goes stays the one reviewed, and says to look again", async () => {
    const [north, south, west] = [reed("north"), reed("south"), reed("west")];
    const card = await drafting([north, south, west]);
    await card.choose("south");
    await card.press("Review access");
    expect(card.reviewing()).toBe("2 of 3 · Reed · desk@example.com");
    await card.list([south, west]);
    expect(card.reviewing()).toBe("1 of 2 · Reed · desk@example.com");
    expect(card.warnings()).toEqual([TASK_WORDS.changed]);
    await card.press("Allow access");
    expect(card.onAllow.mock.calls.map(([, bot]) => (bot as Bot).id)).toEqual(["south"]);
    await card.end();
  });
});

describe("Set up a task: what is missing", () => {
  it("#4249: only what the job needs and the bot doesn't have on that account is missing", () => {
    expect(names(account("desk"), "draft")).toEqual(["draft"]);
    expect(names(account("desk"), "draft", OFFER, true)).toEqual(["read", "draft"]);
    expect(names(account("desk"), "calendar")).toEqual(["calendar-read"]);
    expect(names(account("desk", holding(["read"])), "draft")).toEqual(["draft"]);
    expect(names(account("desk", holding(["read", "draft"])), "draft")).toEqual([]);
    // Another account's access, or another bot's, is not this one's.
    expect(names(account("club"), "draft", OFFER, true)).toEqual(["read", "draft"]);
    expect(
      missingFor(
        account("desk", holding(["read", "draft"])),
        { id: "otto", name: "Otto" },
        "draft",
        OFFER,
        true,
      ),
    ).toHaveLength(2);
  });

  it("#4249: access turned off as the bot's setup changed is missing, in the page's words", () => {
    const stale = account("desk", holding(["read"], { renew: ["draft"] }));
    expect(missingFor(stale, PIP, "draft", OFFER)).toEqual([
      { ability: "draft", line: ACCESS_WORDS.renew("Pip"), renew: true, add: null },
    ]);
    const reads = account("desk", holding(["draft"], { renew: ["read"] }));
    expect(missingFor(reads, PIP, "draft", OFFER, true)).toEqual([
      { ability: "read", line: ACCESS_WORDS.renewRead("Pip"), renew: true, add: null },
    ]);
  });

  it("#4249: with several people on the engine, a missing read says that it asks each time", () => {
    const lines = (more: Partial<GoogleAccount>) =>
      missingFor(account("desk", more), PIP, "calendar", OFFER).map(({ line }) => line);
    expect(lines({})).toEqual(["Reads events without asking each time."]);
    expect(lines({ readsAsk: true })).toEqual([
      "Asks each time, because several people use this engine.",
    ]);
  });

  it("#4249: sending on Ask or turned off neither counts nor is listed", () => {
    for (const send of ["ask", "stale"] as const) {
      const missing = (allowed: GoogleAbility[]) =>
        names(account("desk", holding(allowed, { send })), "draft", OFFER, true);
      expect(missing(["read", "draft"])).toEqual([]);
      expect(missing([])).toEqual(["read", "draft"]);
    }
  });

  it("#4249: a permission the sign-in doesn't hold is added first, where that is offered", () => {
    const calendar = account("club", { offered: ["calendar-read"] });
    expect(missingFor(calendar, PIP, "draft", OFFER, true)).toEqual([
      { ability: "read", line: ACCESS_WORDS.notHeld, renew: false, add: "mail" },
      { ability: "draft", line: ACCESS_WORDS.notHeld, renew: false, add: "mail" },
    ]);
    const lost = account("desk", {
      offered: ["read", "calendar-read"],
      scopeLoss: [{ ability: "draft", reason: "removed" }],
    });
    expect(missingFor(lost, PIP, "draft", OFFER, true)).toMatchObject([
      { ability: "read", add: null },
      { ability: "draft", line: ACCESS_WORDS.notHeld, add: "mail" },
    ]);
  });
});

describe("Set up a task: what it offers", () => {
  it("#4249: a job is listed only where a connected account can be used for it", () => {
    const calendar = account("club", { offered: ["calendar-read"] });
    expect(jobsFor([account("desk")], OFFER)).toEqual(["draft", "calendar"]);
    expect(jobsFor([calendar], OFFER)).toEqual(["draft", "calendar"]);
    expect(jobsFor([], OFFER)).toEqual([]);
    // What this build doesn't offer can't be turned on, whatever the account still holds.
    expect(jobsFor([account("desk")], { groups: ["calendar"], disconnect: true })).toEqual([
      "calendar",
    ]);
    expect(jobsFor([account("desk")], { groups: [], disconnect: true })).toEqual([]);
    for (const away of [
      { state: "needs-reconnect" },
      { state: "disconnected" },
      { confirmed: false },
      { revokePending: true },
      { grantsKnown: false },
    ] satisfies Partial<GoogleAccount>[])
      expect(jobsFor([account("desk", away)], OFFER)).toEqual([]);
  });

  it("#4249: nothing is listed where the engine doesn't say it offers Google: it takes no Allow there", () => {
    expect(jobsFor([account("desk")], undefined)).toEqual([]);
    expect(choicesFor([account("desk")], "draft", undefined)).toEqual([]);
  });

  it("#4249: an account that needs something is named with it, and one that can't do the job isn't listed", () => {
    const accounts = [
      account("desk", { state: "needs-reconnect" }),
      account("club", { offered: ["calendar-read"] }),
      account("shop"),
    ];
    const listed = (job: Job, offer: GoogleOffer) =>
      choicesFor(accounts, job, offer).map(({ account: { id }, needs }) => [id, needs]);
    // Mail can't be added to an account that holds a group this build doesn't offer.
    expect(listed("draft", { groups: ["mail"], disconnect: true })).toEqual([
      ["desk", "Needs to sign in again"],
      ["shop", null],
    ]);
    expect(listed("calendar", OFFER)).toEqual([
      ["desk", "Needs to sign in again"],
      ["club", null],
      ["shop", null],
    ]);
  });
});

describe("Set up a task: what is said when it didn't all go through", () => {
  it("#4249: what is on of what was asked is named as it is recorded now, before why it ended", () => {
    const failed = { asked: ["read", "draft"] as GoogleAbility[], text: "It ended." };
    const said = (of: GoogleAccount | undefined) => failedWords(failed, of, PIP);
    expect(said(account("desk", holding(["read"])))).toBe("Read Gmail is on for Pip. It ended.");
    expect(said(account("desk", holding(["read", "draft"])))).toBe(
      "Read Gmail and Save drafts are on for Pip. It ended.",
    );
    // Access the job didn't ask for isn't its doing.
    expect(said(account("desk", holding(["calendar-read"])))).toBe("It ended.");
    expect(said(undefined)).toBe("It ended.");
  });

  it("#4249: refused partway because something changed, it says what is on, what isn't and what to do", () => {
    const said = (allowed: GoogleAbility[], text = "The bot or account has changed.") =>
      failedWords({ asked: ["read", "draft"], text }, account("desk", holding(allowed)), PIP);
    expect(said(["read"])).toBe(
      "Read Gmail is on for Pip, but Save drafts isn't. The bot or the account changed just now. Check it, then allow access again.",
    );
    // With nothing on, the refusal alone; and no answer is never called a change.
    expect(said([])).toBe("The bot or account has changed.");
    expect(said(["read"], ACCESS_WORDS.unknown)).toBe(
      `Read Gmail is on for Pip. ${ACCESS_WORDS.unknown}`,
    );
  });

  it("#4249: an account that needs to sign in again is said as that, whatever the answer was", () => {
    const away = account("desk", { state: "needs-reconnect", offered: [] });
    for (const text of ["The bot or account has changed.", TASK_WORDS.changed])
      expect(failedWords({ asked: ["read", "draft"], text }, away, PIP)).toBe(
        "Access isn't on for Pip. Sign in to desk@example.com again, then allow access.",
      );
  });

  it("#4249: a row that comes to the list is a new one, and a row that goes is not", () => {
    const short = (allowed: GoogleAbility[]) =>
      shortOf(missingFor(account("desk", holding(allowed)), PIP, "draft", OFFER, true));
    expect(rowAdded(short(["read"]), short([]))).toBe(true);
    expect(rowAdded(short(["read", "draft"]), short(["draft"]))).toBe(true);
    expect(rowAdded(short([]), short(["read"]))).toBe(false);
    expect(rowAdded(short(["read"]), short(["read", "draft"]))).toBe(false);
  });
});

/** A bridge whose engine takes each change as `answer` says, one event after the other. */
function bridgeOn(
  start: GoogleAccount,
  answer: (
    command: Extract<BridgeCommand, { type: "setGoogleAccess" }>,
    at: number,
  ) => GoogleAccount | null,
  after: Bot = PIP,
  reads = true,
) {
  let state: ClawtrateState = {
    ...initialState,
    bots: [PIP],
    connection: { ...initialState.connection, google: OFFER },
    connections: { reviewed: 7, accounts: [start] },
  };
  const listeners = new Set<(now: ClawtrateState) => void>();
  const sent: Extract<BridgeCommand, { type: "setGoogleAccess" }>[] = [];
  const bridge = {
    getState: () => state,
    subscribe(listener: (now: ClawtrateState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async invoke(command: BridgeCommand) {
      if (command.type !== "setGoogleAccess") throw new Error("unexpected");
      sent.push(command);
      const next = answer(command, sent.length);
      // The list comes after the answer, as it can over the window's own channel.
      setTimeout(() => {
        const { connections: _before, ...rest } = state;
        state = next
          ? {
              ...rest,
              bots: [after],
              connections: { reviewed: 7 + sent.length * 10, accounts: [next] },
            }
          : rest;
        for (const listener of listeners) listener(state);
      });
    },
  } as unknown as Parameters<typeof turnOn>[0];
  const press = () =>
    turnOn(bridge, {
      job: "draft",
      reads,
      accountId: "desk",
      bot: PIP,
      missing: missingFor(start, PIP, "draft", OFFER, reads),
      seen: 7,
      stamp: { gatewayId: "engine", target: 1, hello: 1 },
    });
  return { sent, press, listeners };
}

describe("Set up a task: turning it on", () => {
  afterEach(() => vi.useRealTimers());

  it("#5881: a model change after Read Gmail stops the Save drafts grant", async () => {
    const { sent, press, listeners } = bridgeOn(
      account("desk"),
      () => account("desk", holding(["read"])),
      blocked(PIP),
    );
    expect(await press()).toBe(TASK_WORDS.changed);
    expect(sent.map(({ abilities }) => abilities)).toEqual([["read"]]);
    expect(listeners.size).toBe(0);
  });

  it("#4249: each access is its own command, the next held to the list without the one before", async () => {
    const { sent, press, listeners } = bridgeOn(account("desk"), (_command, at) =>
      account("desk", holding(at === 1 ? ["read"] : ["read", "draft"])),
    );
    expect(await press()).toBeNull();
    expect(sent.map(({ abilities, mode, reviewed }) => [abilities, mode, reviewed])).toEqual([
      [["read"], "allow", 7],
      [["draft"], "allow", 17],
    ]);
    expect(listeners.size).toBe(0);
  });

  it("#6667: drafts alone are one command, for Save drafts and nothing else", async () => {
    const { sent, press } = bridgeOn(
      account("desk"),
      () => account("desk", holding(["draft"])),
      PIP,
      false,
    );
    expect(await press()).toBeNull();
    expect(sent.map(({ abilities, mode }) => [abilities, mode])).toEqual([[["draft"], "allow"]]);
  });

  it("#4249: a refusal ends it there, in the refusal's own words", async () => {
    const { sent, press } = bridgeOn(account("desk"), () => {
      throw new Error("The account or bot is unavailable.");
    });
    expect(await press()).toBe("The account or bot is unavailable.");
    expect(sent).toHaveLength(1);
  });

  it("#4249: access that changed between two commands ends it, with the rest not sent", async () => {
    // The bot's setup changed: what was just turned on is off again.
    const { sent, press } = bridgeOn(account("desk"), () =>
      account("desk", holding([], { renew: ["read"] })),
    );
    expect(await press()).toBe(TASK_WORDS.changed);
    expect(sent).toHaveLength(1);
  });

  it("#4249: a connection that drops between two commands ends it as not known", async () => {
    const { sent, press } = bridgeOn(account("desk"), () => null);
    expect(await press()).toBe(ACCESS_WORDS.unknown);
    expect(sent).toHaveLength(1);
  });

  it("#4249: a list that never shows the change ends it as not known", async () => {
    vi.useFakeTimers();
    const { sent, press, listeners } = bridgeOn(account("desk"), () => account("desk"));
    const answer = press();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await answer).toBe(ACCESS_WORDS.unknown);
    expect(sent).toHaveLength(1);
    expect(listeners.size).toBe(0);
  });
});
