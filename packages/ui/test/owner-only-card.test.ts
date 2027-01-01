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
import { approvalView, resolvedView, whoAllows } from "../src/cards/model.ts";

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
  /** Its engine shares the use of its Mac. */
  sharesMac = false,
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
      ...(sharesMac && { macComputer: true as const }),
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
    /** The lines of its reason, each a paragraph. */
    reasons: all(({ type, props }) => type === "p" && props.className === "request-reason").map(
      ({ children }) => children.join(""),
    ),
    /** Every line in place of a button the card doesn't have. */
    lines: all(({ type, props }) => type === "p" && props.className === "request-ended").map(
      ({ children }) => children.join(""),
    ),
    /** The words on every button of its row. */
    words: all(({ props }) => props.className === "request-actions").flatMap((row) =>
      row
        .findAll(({ type }) => type === "button")
        .map(({ children }) => children.filter((child) => typeof child === "string").join("")),
    ),
    sent,
    press,
    /** Presses the button of its row that says `word`. */
    pressWord: (word: string) =>
      act(() =>
        (
          all(({ type, children }) => type === "button" && children.includes(word))[0]!.props
            .onClick as () => void
        )(),
      ),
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

const COMMAND: Partial<AgentRequest> = {
  prompt: "Run df -h /srv",
  action: { kind: "command", command: "df -h /srv", exact: true },
};
const MAC: Partial<AgentRequest> = {
  prompt: "Use this Mac",
  action: { kind: "access", computer: "consent" },
};
const MEMBER = ["read", "operate"];
const [NO_YES, NEITHER, BOTH] = [
  { answer: false, decline: true, team: true },
  { answer: false, decline: false, team: true },
  { answer: true, decline: true, team: true },
] as const;
const ROBIN = [{ owner: true as const, name: "Robin" }];
const ROLES = "Only a Manager or the owner can allow this.";

it("#9081: an approval still says who can allow it when a device can't be marked", () => {
  expect(whoAllows({ byOwner: true }, "Studio", true)).toBe(
    "Only the owner can allow this. No device can be marked as yours on Studio yet.",
  );
});

it.each([
  ["a Member", MEMBER, { you: NO_YES, canAnswer: ROBIN }, "Only Robin can allow this."],
  [
    "a Member, where a Manager can too",
    MEMBER,
    { you: NO_YES, canAnswer: [...ROBIN, { name: "Sam" }] },
    ROLES,
  ],
  [
    "the owner's unmarked device",
    DEVICE,
    { you: NO_YES, canAnswer: [{ owner: true as const }] },
    "Only the owner can allow this.",
  ],
  ["one told of nobody who can", MEMBER, { you: NO_YES }, ROLES],
])(
  "#3617: on the device of %s a command's card offers no yes and says who can give it",
  async (_, scopes, says, line) => {
    const card = await shown(request({ ...COMMAND, ...says }), scopes);
    expect(card).toMatchObject({ buttons: ["deny"], lines: [line] });
    await card.commandEnter();
    expect(card.sent).toEqual([]);
    await card.press("deny");
    expect(card.sent).toEqual(["deny"]);
    await card.close();
  },
);

it("#3617: who may not say no either gets no button at all", async () => {
  for (const change of [COMMAND, { ownerOnly: true as const }]) {
    const card = await shown(request({ ...change, you: NEITHER, canAnswer: ROBIN }), MEMBER);
    expect(card.buttons).toEqual([]);
    expect(card.lines).toHaveLength(1);
    await card.close();
  }
});

it("#3617: a card for the owner's own app, and one that changes the bot, keep their one line", async () => {
  const says = { you: NO_YES, canAnswer: ROBIN };
  const sign = await shown(request({ ownerOnly: true, ...says }), DEVICE);
  expect(sign.lines).toEqual([note("studio")]);
  await sign.close();
  const change = await shown(request({ stopAsking: "asked", ...says }), MEMBER);
  expect(change.buttons).toEqual(["deny"]);
  expect(change.lines).toEqual(["Only someone who can change The bot's settings can allow this."]);
  await change.close();
});

it("#3617: a Manager can allow a command, but not the use of the computer, whose card says who can", async () => {
  const command = await shown(request({ ...COMMAND, you: BOTH }), DEVICE);
  expect(command.buttons).toContain("allow-once");
  expect(command.lines).toEqual([]);
  await command.close();
  const mac = await shown(request({ ...MAC, you: NO_YES, canAnswer: ROBIN }), DEVICE);
  expect(mac).toMatchObject({ words: [], lines: ["Only Robin can allow this."] });
  await mac.close();
});

const AGAIN: Partial<AgentRequest> = {
  prompt: "Otto wants to use this Mac",
  action: {
    ...{ kind: "access", computer: "consent", macAccess: "checking" },
    ...{ installClawtrate: true, reinstallFor: "Otto" },
  },
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Stop" },
  ],
};

it.each([
  ["a Manager", DEVICE, true],
  ["a Member, in a run of their own", MEMBER, true],
  ["a Manager, where the app isn't told of the Mac", DEVICE, false],
])(
  "#3617: a card to install Clawtrate on the bots' computer again keeps Stop for %s, whose no the engine takes, and has no Allow",
  async (_, scopes, sharesMac) => {
    const on = [scopes, true, "studio", sharesMac] as const;
    const says = { canAnswer: ROBIN };
    const line = { lines: ["Only Robin can allow this."] };
    const card = await shown(request({ ...AGAIN, ...says, you: NO_YES }), ...on);
    expect(card).toMatchObject({ words: ["Stop"], ...line });
    await card.pressWord("Stop");
    expect(card.sent).toEqual(["deny"]);
    await card.close();
    // Not where the engine takes no answer of theirs at all, nor on a card that has no Stop.
    for (const change of [
      { ...AGAIN, you: NEITHER },
      { ...MAC, you: NO_YES },
    ]) {
      const none = await shown(request({ ...change, ...says }), ...on);
      expect(none).toMatchObject({ words: [], ...line });
      await none.close();
    }
  },
);

it("#3617: who can allow installing Clawtrate again has both Allow and Stop", async () => {
  for (const says of [{}, { you: BOTH }]) {
    const card = await shown(request({ ...AGAIN, ...says }), OWNER);
    expect(card).toMatchObject({ words: ["Allow", "Stop"], lines: [] });
    await card.close();
  }
});

it.each([
  ["its use", { computer: "consent" }],
  ["its System Settings", { computer: "recording" }],
  ["control of it", { macControl: "asked" }],
  ["the app on it", { installClawtrate: true }],
] as const)(
  "#3617: a Manager reads that only an Owner can allow %s on the bots' computer, by name while there is one",
  (_, asks) => {
    const action = { kind: "access", ...asks } as const;
    const second = [...ROBIN, { name: "Noor" }];
    expect(whoAllows({ action, canAnswer: ROBIN }, "studio")).toBe("Only Robin can allow this.");
    expect(whoAllows({ action, canAnswer: second }, "studio")).toBe(
      "Only an Owner can allow this.",
    );
    // One more look at it is the same people's, and allows nothing.
    const look = { kind: "access", macBlocked: "locked" } as const;
    expect(whoAllows({ action: look, canAnswer: second }, "studio")).toBe(
      "Only an Owner can check again.",
    );
    // A Manager can allow anything else, and is named by their role.
    expect(whoAllows({ canAnswer: second }, "studio")).toBe(ROLES);
    // One for the owner alone names them, however many Owners there are.
    for (const owners of [{ ownerOnly: true }, { byOwner: true }] as const)
      expect(whoAllows({ ...owners, action, canAnswer: ROBIN }, "studio")).toBe(
        "Only Robin can allow this.",
      );
  },
);

it("#3617: with two Owners a Manager's card for the use of the computer, or control of it, has no yes and says an Owner can", async () => {
  const says = { you: NO_YES, canAnswer: [...ROBIN, { name: "Noor" }] };
  const use = await shown(request({ ...MAC, ...says }), DEVICE, true, "studio", true);
  expect(use).toMatchObject({ words: [], lines: ["Only an Owner can allow this."] });
  await use.close();
  const control = await shown(
    request({ action: { kind: "access", macControl: "asked" }, ...says }),
    ...([DEVICE, true, "studio", true] as const),
  );
  expect(control).toMatchObject({ buttons: ["deny"], lines: ["Only an Owner can allow this."] });
  await control.close();
});

it.each([
  ["one person", {}],
  ["someone who can", { you: BOTH }],
])("#3617: with %s a card offers each of its answers", async (_, says) => {
  const command = await shown(request({ ...COMMAND, ...says }), DEVICE);
  expect(command.buttons).toEqual(["allow-once", "allow-always", "deny"]);
  expect(command.lines).toEqual([]);
  await command.close();
  const mac = await shown(
    request({
      ...MAC,
      ...says,
      options: [
        { id: "allow_once", label: "Allow for this task" },
        { id: "always_allow", label: "Always allow" },
      ],
    }),
    OWNER,
  );
  expect(mac).toMatchObject({
    words: ["Allow for this task", "Always allow", "Don't allow"],
    lines: [],
  });
  await mac.close();
});

it.each([
  ["one person", {}],
  ["an owner on a team", { you: BOTH }],
])("#6456: a one-run request offers %s only that run and a refusal", async (_, says) => {
  const mac = await shown(
    request({
      ...MAC,
      ...says,
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
    }),
    OWNER,
  );
  expect(mac.words).toEqual(["Allow for this run", "Don't allow"]);
  await mac.pressWord("Allow for this run");
  expect(mac.sent).toEqual(["allow-once"]);
  await mac.close();
});

it.each<NonNullable<AgentRequest["action"]>>([
  { kind: "command", command: "ls" },
  { kind: "file_change", paths: ["/work/a.md"] },
])("#6050: a card has each of Clawtrate's own lines in a paragraph: $kind", async (action) => {
  const lines = ["This is on another computer: nas", "This may be on another computer: docs"];
  const card = await shown(request({ action: { ...action, reason: lines.join("\n") } }), OWNER);
  expect(card.reasons).toEqual(lines);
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
