// Linking a bot to Slack or Discord, mounted (#4187): the cards the page shows for each step the
// engine says, the bot each asks about, and what is said beside them. No engine and no service here:
// the test says each step itself.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineUpdateState,
  type HostInfo,
  type ServiceLink,
  type ServiceLinking,
  type ServiceLinkPlace,
  type ServiceLinksState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options?: { createNodeMock(element: React.ReactElement): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Confirm: () => null,
    Dialog: ({
      testId,
      children,
      onClose,
    }: {
      testId: string;
      children: React.ReactNode;
      onClose: () => void;
    }) => react.createElement("dialog", { "data-testid": testId, onCancel: onClose }, children),
  };
});
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  flushSync: (work: () => void) => work(),
}));
vi.mock("../src/Avatar.tsx", async (actual) => ({
  ...(await actual<object>()),
  Avatar: () => null,
}));
vi.mock("../src/EngineScene.tsx", () => ({ EngineScene: () => null }));
vi.stubGlobal("requestAnimationFrame", () => 0);
vi.stubGlobal("document", { activeElement: null, querySelector: () => null });
const { BridgeProvider } = await import("../src/bridge.tsx");
const { useServiceLinks } = await import("../src/connections/ServiceLinks.tsx");
const { SERVICE_WORDS } = await import("../src/connections/service-words.ts");

const BOTS = [
  { id: "otto", name: "Otto", isDefault: true },
  { id: "pip", name: "Pip" },
] as Bot[];

const DIRECT: ServiceLinkPlace = {
  service: "slack",
  workspaceId: "T0HARBOUR",
  workspace: "Harbour Press",
  placeId: "D0HARBOUR",
  place: null,
  direct: true,
  audience: "private",
};
const DESK: ServiceLinkPlace = {
  ...DIRECT,
  placeId: "C0DESK",
  place: "#desk",
  direct: false,
  audience: "shared",
};
const linkIn = (place: ServiceLinkPlace, over: Partial<ServiceLink> = {}): ServiceLink => ({
  ...place,
  id: "link-1",
  botId: "otto",
  by: null,
  linkedAt: 0,
  use: null,
  read: null,
  trouble: null,
  ...over,
});
const asks = (
  place: ServiceLinkPlace,
  request = "r1",
): Extract<ServiceLinking, { step: "confirm" }> => ({
  step: "confirm",
  request,
  chosenAt: place.direct ? null : 0,
  laterIgnored: false,
  ...place,
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

/**
 * What Connections shows on its list, for what the engine says; `says` has it say something else.
 * Asked for a service, what is on that one's own page.
 */
async function shows(
  said: Partial<ServiceLinksState>,
  from: Pick<
    Parameters<typeof useServiceLinks>[0],
    "asked" | "first" | "engine" | "openUpdates"
  > & { announce?: (words: string) => void } = {
    asked: null,
    first: null,
  },
  rest: Partial<ClawtrateState> = {},
  createNodeMock: (element: React.ReactElement) => unknown = () => null,
) {
  const listeners = new Set<() => void>();
  const stateOf = (services: Partial<ServiceLinksState> | null): ClawtrateState => ({
    ...initialState,
    ...rest,
    ...(services && {
      serviceLinks: {
        reviewed: 1,
        offered: ["slack", "discord"],
        reachable: true,
        links: [],
        cannotLink: [],
        linking: null,
        ...services,
      },
    }),
  });
  let state = stateOf(said);
  const invoke = vi.fn((_command: BridgeCommand) => new Promise(() => {}));
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo,
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke,
  } as unknown as ClawtrateBridge;
  let on!: ReturnType<typeof useServiceLinks>;
  const List = () => {
    on = useServiceLinks({
      bots: BOTS,
      announce: () => {},
      shown: true,
      openBot: null,
      ...from,
    });
    return createElement(Fragment, null, on.refused(true), on.card, on.page?.body);
  };
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(List) }), {
      createNodeMock,
    });
  });
  return {
    invoke,
    /** What the section has for its list and its dialogs. */
    on: () => on,
    /** Its page, opened from Add app. */
    opens: (service: string) => act(() => on.apps.find((each) => each.service === service)!.open()),
    /** Null: the connection is gone, with everything the engine said. */
    says: (next: Partial<ServiceLinksState> | null) =>
      act(() => {
        state = stateOf(next);
        for (const listener of listeners) listener();
      }),
  };
}
const words = (of: Instance | string): string =>
  typeof of === "string" ? of : of.children.map(words).join("");
const titles = () => tree!.root.findAllByType("h2").map(words);
const alerts = () => tree!.root.findAllByProps({ role: "alert" }).map(words);
const press = (props: Record<string, unknown>) =>
  act(() => {
    (tree!.root.findAllByProps(props)[0]!.props.onClick as () => void)();
  });
const choosePip = async () => {
  await press({ "data-change": "" });
  await press({ "data-pick": "pip" });
};

const cancelButton = () =>
  tree!.root.findAllByType("button").find((button) => words(button) === "Cancel")!;
const escape = () =>
  act(() => {
    (tree!.root.findAllByType("dialog")[0]!.props.onCancel as () => void)();
  });

it("#6401: Cancel and Escape wait for the answer as soon as Link is pressed", async () => {
  const at = await shows({ linking: asks(DIRECT) });
  expect(cancelButton().props.disabled).toBeFalsy();
  await press({ "data-link": "" });
  expect(cancelButton().props.disabled).toBe(true);
  await escape();
  expect(titles()).toEqual(["Let Otto answer you in Slack?"]);
  expect(at.invoke.mock.calls.map(([command]) => command.type)).toEqual(["confirmServiceLink"]);
});

it("#6401: a device that first sees a link being made cannot cancel it", async () => {
  const at = await shows({ linking: { step: "linking", service: "slack", botId: "otto" } });
  expect(cancelButton().props.disabled).toBe(true);
  await escape();
  expect(titles()).toHaveLength(1);
  expect(at.invoke).not.toHaveBeenCalled();
});

const button = (name: string) =>
  tree!.root.findAllByType("button").find((each) => words(each) === name);

it("#6401: Cancel names the linking it stands beside, and closes that one alone", async () => {
  const slack = { asked: { service: "slack" as const }, first: null };
  const browser: ServiceLinking = { step: "browser", service: "slack" };
  const at = await shows({ linking: browser, linkingId: "l1" }, slack);
  await act(() => (button("Cancel")!.props.onClick as () => void)());
  const { invoke } = at;
  expect(invoke.mock.calls).toMatchObject([[{ type: "cancelServiceLink", linkingId: "l1" }]]);
  expect(button("Cancel")).toBeUndefined();
  // The next one is at the same step, and is another.
  await at.says({ linking: browser, linkingId: "l2" });
  await act(() => (button("Cancel")!.props.onClick as () => void)());
  expect(invoke.mock.calls.at(-1)).toMatchObject([{ linkingId: "l2" }]);
});

it("#6414: a place on another computer says so, and Link here instead is the yes to that", async () => {
  const at = await shows({ linking: asks(DIRECT), linkingId: "l1" });
  const pressed = () => at.invoke.mock.calls.at(-1)![0];
  const { promise, resolve } = Promise.withResolvers<null>();
  at.invoke.mockReturnValueOnce(promise);
  expect(alerts()).toEqual([]);
  await press({ "data-link": "" });
  expect(pressed()).toMatchObject({ type: "confirmServiceLink" });
  expect(pressed()).not.toHaveProperty("instead");
  await at.says({ linking: { ...asks(DIRECT), elsewhere: true }, linkingId: "l1" });
  await act(async () => resolve(null));
  expect(alerts()).toEqual([
    "This conversation is linked on another of your computers. If you link it here, the bot there stops answering.",
  ]);
  expect(button("Link")).toBeUndefined();
  await act(() => (button("Link here instead")!.props.onClick as () => void)());
  expect(pressed()).toMatchObject({ type: "confirmServiceLink", request: "r1", instead: true });
});

it("#6401: once Link is pressed, Cancel and Escape do nothing until its answer is there", async () => {
  const at = await shows({ linking: asks(DIRECT), linkingId: "l1" });
  const { promise, reject } = Promise.withResolvers<never>();
  at.invoke.mockReturnValueOnce(promise);
  await press({ "data-link": "" });
  const kinds = () => at.invoke.mock.calls.map(([{ type }]) => type);
  const stays = async () => {
    expect(button("Cancel")!.props.disabled).toBe(true);
    await escape();
    expect(tree!.root.findAllByType("dialog")).toHaveLength(1);
    expect(kinds()).toEqual(["confirmServiceLink"]);
  };
  await stays();
  await at.says({
    linking: { step: "linking", service: "slack", botId: "otto" },
    linkingId: "l1",
  });
  await stays();
  await at.says({ linking: asks(DIRECT), linkingId: "l1" });
  await act(async () => reject(new Error("Slack can't be reached.")));
  expect(alerts()).toContain("Slack can't be reached.");
  expect(button("Cancel")!.props.disabled).toBe(false);
  await escape();
  expect(tree!.root.findAllByType("dialog")).toEqual([]);
  expect(kinds()).toEqual(["confirmServiceLink", "cancelServiceLink"]);
});

it("#5898: Link and Move identify the signed-in account and only Discord explains switching it", async () => {
  const direct = { ...DIRECT, service: "discord" as const, workspaceId: "@me", workspace: null };
  const channel = { ...DESK, service: "discord" as const };
  const person = "Sky";
  const hint = "Wrong account? Cancel, and switch accounts in your browser.";
  const at = await shows({ linking: { ...asks(direct), person } });
  const signed = () => {
    expect(tree!.root.findAllByType("dt").map(words).at(-1)).toBe("Signed in as");
    expect(tree!.root.findAllByType("dd").map(words).at(-1)).toBe(person);
  };
  /** What is read with the button that the keyboard starts on. */
  const described = () => {
    const [button] = tree!.root.findAllByProps({ "data-link": "" });
    const ids = String(button!.props["aria-describedby"] ?? "").split(" ");
    return ids.filter(Boolean).map((id) => words(tree!.root.findAllByProps({ id })[0]!));
  };
  signed();
  expect(described()).toEqual([`Signed in as${person}`, hint]);
  expect(words(tree!.root)).toContain(hint);
  await at.says({ links: [linkIn(channel)], linking: { ...asks(channel, "r2"), person } });
  await choosePip();
  expect(titles()[0]).toMatch(/^Move /);
  signed();
  expect(described()).toEqual([`Signed in as${person}`, hint]);
  expect(words(tree!.root)).toContain(hint);
  await at.says({ linking: asks(direct, "r3") });
  expect(words(tree!.root)).not.toContain("Signed in as");
  expect(words(tree!.root)).not.toContain(hint);
  expect(described()).toEqual([]);
  await at.says({ linking: { ...asks(DIRECT, "r4"), person } });
  signed();
  expect(words(tree!.root)).not.toContain(hint);
  expect(described()).toEqual([`Signed in as${person}`]);
});

it.each<ServiceLinking>([
  { step: "linked", service: "slack", linkId: "link-1" },
  { step: "ended", service: "slack", why: "expired" },
  { step: "ended", service: "slack", why: "refused" },
])("#5898: a new link says nothing of how the one before it came out (%o)", async (before) => {
  const announce = vi.fn();
  const at = await shows(
    { links: [linkIn(DIRECT)], linking: before },
    { asked: { service: "discord" }, first: null, announce },
  );
  const dialogs = () => tree!.root.findAllByType("dialog");
  const { promise, reject } = Promise.withResolvers<never>();
  at.invoke.mockReturnValueOnce(promise);
  await press({ "data-add": "discord" });
  expect(dialogs()).toEqual([]);
  await act(async () => reject(new Error("Discord can't be reached.")));
  expect(dialogs()).toEqual([]);
  expect(alerts()).toEqual(["Discord can't be reached."]);
  expect(announce).not.toHaveBeenCalled();
  await at.says({ linking: { step: "browser", service: "discord" } });
  await at.says({ linking: { step: "ended", service: "discord", why: "expired" } });
  expect(dialogs()).toHaveLength(1);
});

it("#4187: the bot that answers in a place already is offered there before the one the person came from", async () => {
  const from = { asked: null, first: "pip" };
  const at = await shows({ links: [linkIn(DIRECT)], linking: asks(DIRECT) }, from);
  expect(titles()).toEqual(["Let Otto answer you in Slack?"]);
  await at.says({ linking: asks(DIRECT) });
  expect(titles()).toEqual(["Let Pip answer you in Slack?"]);
});

it("#4187: the bot chosen is still chosen when the connection drops and the same question is back", async () => {
  const at = await shows({ linking: asks(DIRECT) });
  await choosePip();
  expect(titles()).toEqual(["Let Pip answer you in Slack?"]);
  await at.says(null);
  expect(titles()).toEqual([]);
  await at.says({ linking: asks(DIRECT) });
  expect(titles()).toEqual(["Let Pip answer you in Slack?"]);
  // It was chosen for that question alone.
  await at.says({ linking: null });
  await at.says({ linking: asks(DIRECT, "r2") });
  expect(titles()).toEqual(["Let Otto answer you in Slack?"]);
});

const LATE = { asked: { service: null }, first: null };

it("#4187: a way back that came too late says so where nothing waits for it", async () => {
  await shows({ links: [linkIn(DIRECT)] }, LATE);
  expect(alerts()).toEqual([SERVICE_WORDS.lateReturn]);
});

it.each([
  ["slack", "Adding Slack didn't finish."],
  ["discord", "Adding Discord didn't finish."],
] as const)(
  "#6401: one the engine still waits for says how to start over, until that linking goes on (%s)",
  async (service, unfinished) => {
    const linking: ServiceLinking = { step: "browser", service };
    const at = await shows({ linking, linkingId: `${service}-1` }, LATE);
    expect(alerts()).toEqual([unfinished]);
    const note = () => at.on().apps.find((each) => each.service === service)!.note;
    expect(note()).toBe(unfinished);
    // Its page says it beside Cancel, in place of what to press in the browser.
    await at.opens(service);
    expect(alerts()).toEqual([]);
    expect(words(tree!.root)).toContain(unfinished);
    expect(words(tree!.root)).not.toContain(SERVICE_WORDS.waitBrowser[service]);
    expect(button("Cancel")).toBeDefined();
    await at.says({ linking, linkingId: `${service}-2` });
    expect(note()).toBe(SERVICE_WORDS.waitBrowser[service]);
    expect(words(tree!.root)).not.toContain(unfinished);
    // The question a linking goes on to has nothing of it.
    await at.says({ linking: asks({ ...DIRECT, service }), linkingId: `${service}-2` });
    expect(titles()[0]).toMatch(/^Let Otto answer/);
    expect(words(tree!.root)).not.toContain(unfinished);
  },
);

it.each(["the list", "its page"])(
  "#9531: one that didn't finish is started again from %s, with one press",
  async (from) => {
    const linking: ServiceLinking = { step: "browser", service: "slack" };
    const at = await shows({ linking, linkingId: "slack-1" }, LATE);
    if (from === "its page") await at.opens("slack");
    at.invoke.mockImplementationOnce(async () => {
      await at.says({ linking, linkingId: "slack-2" });
    });
    await press({ "data-again": "" });
    expect(at.invoke.mock.calls.map(([command]) => command)).toMatchObject([
      { type: "startServiceLink", service: "slack" },
    ]);
    // Its page says what to press in the browser now, beside Cancel alone.
    expect(alerts()).toEqual([]);
    expect(words(tree!.root)).toContain(SERVICE_WORDS.waitBrowser.slack);
    expect(button("Cancel")).toBeDefined();
    expect(tree!.root.findAllByProps({ "data-again": "" })).toEqual([]);
  },
);

it("#6401: the row of a service that is linked already doesn't say it a second time", async () => {
  const linking: ServiceLinking = { step: "browser", service: "slack" };
  const at = await shows({ links: [linkIn(DIRECT)], linking, linkingId: "again-1" }, LATE);
  expect(alerts()).toEqual([SERVICE_WORDS.unfinished.slack]);
  const row = async () => {
    let made!: Renderer;
    await act(() => {
      made = create(createElement("ul", null, at.on().rows));
    });
    return words(made.root);
  };
  expect(await row()).toContain("Harbour Press");
  expect(await row()).not.toContain(SERVICE_WORDS.unfinished.slack);
  // Once that is gone from under the list, the row says it.
  await at.opens("slack");
  expect(await row()).toContain(SERVICE_WORDS.unfinished.slack);
});

it("#6401: an older way back says nothing of a page that opened since this app started", async () => {
  const linking: ServiceLinking = { step: "browser", service: "slack" };
  const first = await shows({}, { asked: { service: "slack" }, first: null });
  first.invoke.mockImplementationOnce(async () => {
    await first.says({ linking, linkingId: "here-1" });
  });
  await act(async () => {
    (tree!.root.findAllByProps({ "data-add": "slack" })[0]!.props.onClick as () => void)();
  });
  await act(() => tree!.unmount());
  const at = await shows({ linking, linkingId: "here-1" }, LATE);
  expect(alerts()).toEqual([SERVICE_WORDS.lateReturn]);
  expect(at.on().apps[0]!.note).toBe(SERVICE_WORDS.waitBrowser.slack);
});

it("#6401: Done shows the workspace that was just linked, also from another one's page", async () => {
  const first = linkIn(DIRECT);
  const added = linkIn({ ...DIRECT, workspaceId: "T1OTHER", placeId: "D1OTHER" }, { id: "link-2" });
  const linking: ServiceLinking = { step: "browser", service: "slack" };
  const linked: ServiceLinking = { step: "linked", service: "slack", linkId: "link-2" };
  const slack = { asked: { service: "slack" as const }, first: null };
  const at = await shows({ links: [first], linking, linkingId: "l1" }, slack);
  const linkChannel = async () => {
    await press({ "data-link-channel": "" });
    return at.invoke.mock.calls.at(-1);
  };
  await at.says({ links: [first, added], linking: linked });
  await act(() => (button("Done")!.props.onClick as () => void)());
  expect(tree!.root.findAllByType("dialog")).toEqual([]);
  expect(await linkChannel()).toMatchObject([{ type: "linkServiceChannel", linkId: "link-2" }]);
});

it("#4187: moving a channel by linking it again names it as the question does, else as its link does", async () => {
  const at = await shows({ links: [linkIn(DESK)], linking: asks({ ...DESK, place: null }) });
  await choosePip();
  expect(titles()).toEqual(["Move #desk in Slack from Otto to Pip?"]);
  await at.says({ links: [linkIn({ ...DESK, place: null })], linking: asks(DESK) });
  expect(titles()).toEqual(["Move #desk in Slack from Otto to Pip?"]);
});

it("#9166: before a channel is linked, its question says that an answer can hold something private", async () => {
  const card = () => words(tree!.root.findAllByType("dialog")[0]!);
  const warns = "so an answer can hold something private. You see each one before you post it.";
  const at = await shows({ linking: asks(DESK) });
  expect(card()).toContain(`Otto answers from its memory and Knowledge, ${warns}`);
  await at.says({ linking: asks(DIRECT, "r2") });
  expect(card()).toContain("Otto answers from its memory and Knowledge.");
  expect(card()).not.toContain("private");
});

it("#4187: once a channel in Discord is linked, the card says to use its command there, and in Slack to mention Clawtrate", async () => {
  const ROTA: ServiceLinkPlace = {
    ...DESK,
    service: "discord",
    workspaceId: "880000000000000001",
    placeId: "880000000000000002",
    place: "#rota",
  };
  const said = async (place: ServiceLinkPlace) => {
    const { service } = place;
    const at = await shows({ linking: { step: "command", service, person: null } });
    await at.says({
      links: [linkIn(place, { botId: "pip" })],
      linking: { step: "linked", service, linkId: "link-1" },
    });
    const line = words(tree!.root.findAllByType("p")[0]!);
    await act(() => tree!.unmount());
    tree = null;
    return line;
  };
  expect(await said(ROTA)).toBe("Use /ask in #rota to ask Pip.");
  expect(await said({ ...ROTA, place: null })).toBe("Use /ask there to ask Pip.");
  expect(await said(DESK)).toBe("Mention Clawtrate in #desk to ask Pip.");
  expect(SERVICE_WORDS.channelLine.discord).toBe(
    "Use /ask in a channel. You alone see each answer first.",
  );
});

it("#9201: Add to server stands beside a Discord channel alone, and only where the engine knows its page", async () => {
  const addToServer = "https://chat.example.com/discord/server";
  const ROTA: ServiceLinkPlace = { ...DESK, service: "discord", placeId: "2", place: "#rota" };
  const offers = async (place: ServiceLinkPlace, known: Partial<ServiceLinksState>) => {
    const { service } = place;
    await shows({ links: [linkIn(place)], ...known }, { asked: { service }, first: null });
    const found = tree!.root.findAllByType("a").filter((each) => words(each) === "Add to server");
    const addresses = found.map((each) => each.props.href);
    await act(() => tree!.unmount());
    tree = null;
    return addresses;
  };
  expect(await offers(ROTA, { addToServer })).toEqual([addToServer]);
  expect(await offers(ROTA, {})).toEqual([]);
  expect(await offers(DESK, { addToServer })).toEqual([]);
  expect(await offers({ ...DIRECT, service: "discord" }, { addToServer })).toEqual([]);
  // And once one was just linked.
  const linked = async (place: ServiceLinkPlace) => {
    const { service } = place;
    const at = await shows({ linking: { step: "command", service, person: null } });
    await at.says({
      addToServer,
      links: [linkIn(place)],
      linking: { step: "linked", service, linkId: "link-1" },
    });
    const said = words(tree!.root.findAllByType("dialog")[0]!);
    await act(() => tree!.unmount());
    tree = null;
    return said;
  };
  expect(await linked(ROTA)).toContain("To ask with @Clawtrate too, add it to the server.");
  expect(await linked(DESK)).not.toContain("server");
});

it("#5898: Ask my bot works in every Slack channel only with your own live direct link in this workspace", async () => {
  const room = linkIn(DESK, { id: "desk" });
  const direct = linkIn(DIRECT);
  const at = await shows({ links: [room, direct] }, { asked: { service: "slack" }, first: null });
  const line = () => words(tree!.root);
  const linked =
    "On any message in Slack, open “…”, then Connect to apps. It works in the channels you linked, and only you see the answer.";
  expect(line()).toContain(SERVICE_WORDS.askLine.slack);
  for (const rest of [
    [],
    [{ ...direct, workspaceId: "T0OTHER" }],
    [{ ...direct, by: "Sky" }],
    [{ ...direct, trouble: "cleanup" as const }],
    [{ ...direct, trouble: "sign-in-ended" as const }],
  ]) {
    await at.says({ links: [room, ...rest] });
    expect(line()).toContain(linked);
    expect(line()).not.toContain(SERVICE_WORDS.askLine.slack);
  }
  await at.says({ links: [room, direct] });
  expect(line()).toContain(SERVICE_WORDS.askLine.slack);
  expect(line()).not.toContain(linked);
  await at.says({ links: [{ ...room, trouble: "place-gone" }] });
  expect(line()).not.toContain(SERVICE_WORDS.askName);
  await act(() => tree!.unmount());
  await shows(
    { links: [linkIn({ ...DESK, service: "discord" })] },
    { asked: { service: "discord" }, first: null },
  );
  expect(line()).toContain(SERVICE_WORDS.askLine.discord);
});

it.each(["slack", "discord"] as const)(
  "#5898: the first %s link offers the computer update once and clears it on the next attempt",
  async (service) => {
    const computer = "Devbox";
    const engine = { computer, version: "0.0.9", app: "0.1.0" };
    const browser = { step: "browser", service } as const;
    const ended = { step: "ended", service, why: "outdated" } as const;
    const at = await shows(
      { linking: browser },
      { asked: { service }, first: null, engine },
      {
        connection: { ...initialState.connection, status: "connected", engine: true, computer },
        engineUpdate: { phase: "available", current: "0.0.9", newest: "0.1.0" },
      },
    );
    await at.says({ linking: ended, reachable: false });
    const name = service === "slack" ? "Slack" : "Discord";
    const line = `Clawtrate on Devbox needs an update before you can link ${name}.`;
    expect(words(tree!.root).split(line)).toHaveLength(2);
    expect(words(tree!.root)).not.toMatch(/again|Nothing was linked|Couldn't link|Try again/);
    expect(alerts()).toEqual([]);
    const update = tree!.root
      .findAllByType("button")
      .find((each) => words(each) === "Update Clawtrate on Devbox")!;
    await act(() => (update.props.onClick as (event: object) => void)({}));
    expect(at.invoke.mock.calls).toEqual([[{ type: "updateEngine" }]]);
    await at.says({ linking: browser });
    expect(words(tree!.root)).not.toContain(line);
    await at.says({ linking: { ...ended, why: "refused" } });
    expect(words(tree!.root)).not.toContain("Update Clawtrate");
    await at.says({ linking: { ...ended, service: service === "slack" ? "discord" : "slack" } });
    expect(words(tree!.root)).not.toContain("needs an update");
    await at.says({ linking: null });
    expect(words(tree!.root)).not.toContain("needs an update");
  },
);

it("#5898: the first link can lead to Updates even when the browser step and refusal arrive together", async () => {
  const openUpdates = vi.fn();
  const ended = { step: "ended", service: "slack", why: "outdated" } as const;
  const at = await shows(
    { linking: ended },
    { asked: { service: "slack" }, first: null, openUpdates },
    {
      connection: {
        ...initialState.connection,
        status: "connected",
        engine: true,
        computer: "this Mac",
      },
    },
  );
  expect(words(tree!.root)).not.toContain("Open Updates");
  at.invoke.mockRejectedValueOnce(new Error("Nothing was linked."));
  await press({ "data-add": "slack" });
  await at.says({ linking: ended, reachable: false });
  expect(alerts()).toEqual([]);
  const button = tree!.root.findAllByType("button").find((each) => words(each) === "Open Updates")!;
  await act(() => (button.props.onClick as () => void)());
  expect(openUpdates).toHaveBeenCalledTimes(1);
});

it("#5898: a first link offers no update action while checking or to someone who cannot update the computer", async () => {
  const computer = "Devbox";
  for (const checking of [true, false]) {
    const engine = { computer, version: "0.0.9", app: "0.1.0" };
    const at = await shows(
      { linking: { step: "browser", service: "slack" } },
      { asked: { service: "slack" }, first: null, engine },
      {
        connection: {
          ...initialState.connection,
          status: "connected",
          engine: true,
          computer,
          ...(!checking && { cantRunComputer: true }),
        },
        engineUpdate: checking
          ? { phase: "checking" }
          : { phase: "available", current: "0.0.9", newest: "0.1.0" },
      },
    );
    await at.says({ linking: { step: "ended", service: "slack", why: "outdated" } });
    expect(words(tree!.root)).toContain("before you can link Slack.");
    expect(tree!.root.findAllByType("button").map(words)).not.toContainEqual(
      expect.stringMatching(/Update|Try again/),
    );
    await act(() => tree!.unmount());
    tree = null;
  }
});

/** The page of Slack or Discord, with the engine too old for the channel service. */
async function outdated(
  {
    behind = true,
    mayUpdate = true,
    place = DIRECT,
    update,
  }: {
    /** Whether its engine is older than the app. */
    behind?: boolean;
    /** Whether this person may update it, with several people on the engine. */
    mayUpdate?: boolean;
    place?: ServiceLinkPlace;
    update?: EngineUpdateState;
  } = {},
  computer = "Devbox",
) {
  const engine = behind ? { computer, version: "0.0.9", app: "0.1.0" } : undefined;
  const openUpdates = vi.fn();
  const { invoke } = await shows(
    { reachable: false, outdated: true, links: [linkIn(place)] },
    { asked: { service: place.service }, first: null, engine, openUpdates },
    {
      connection: {
        ...initialState.connection,
        ...{ status: "connected", engine: true, computer },
        ...(!mayUpdate && { cantRunComputer: true }),
      },
      ...(update && { engineUpdate: update }),
    },
  );
  const row = tree!.root.findAllByProps({ "data-testid": "service-unreachable" })[0]!;
  const updates = tree!.root
    .findAllByType("div")
    .filter(({ props }) => String(props.className).includes("engine-update"));
  return {
    invoke,
    openUpdates,
    said: words(row),
    /** What can be pressed in that line, and beside it. */
    buttons: [row, ...updates].map((one) => one.findAllByType("button").map(words)),
  };
}

it("#5859: a service that the engine is too old for says that Clawtrate needs an update there, and for which", async () => {
  expect((await outdated()).said).toBe(
    "Slack can't reach your botsClawtrate on Devbox needs an update. After that your bots answer in Slack again.",
  );
  await act(() => tree!.unmount());
  const place = { ...DIRECT, service: "discord", workspaceId: "@me" } as const;
  expect((await outdated({ place }, "this Mac")).said).toBe(
    "Discord can't reach your botsClawtrate on this Mac needs an update. After that your bots answer in Discord again.",
  );
});

it("#5859: beside that line stands the computer page's own Update button, where the app can update that engine", async () => {
  const update = { phase: "available", current: "0.0.9", newest: "0.1.0" } as const;
  const { buttons, invoke } = await outdated({ update });
  expect(buttons).toEqual([[], ["Update Clawtrate on Devbox"]]);
  const [button] = tree!.root
    .findAllByType("button")
    .filter((one) => words(one) === "Update Clawtrate on Devbox");
  await act(() => (button!.props.onClick as (event: object) => void)({}));
  expect(invoke.mock.calls).toEqual([[{ type: "updateEngine" }]]);
  await act(() => tree!.unmount());
  // While it updates, as that page says it.
  await outdated({ update: { phase: "updating" } });
  expect(words(tree!.root)).toContain("Updating Clawtrate on Devbox…");
});

it("#5859: where the app can't update that engine from there, the line leads to Settings › Updates", async () => {
  const leads = [["Open Updates"]];
  // The engine is no older than the app, as this Mac's own never is: the app itself needs the update.
  const { buttons, openUpdates } = await outdated({ behind: false }, "this Mac");
  expect(buttons).toEqual(leads);
  const [button] = tree!.root
    .findAllByType("button")
    .filter((one) => words(one) === "Open Updates");
  await act(() => (button!.props.onClick as (event: object) => void)({}));
  expect(openUpdates).toHaveBeenCalledTimes(1);
  await act(() => tree!.unmount());
  const refused = { phase: "failed", reason: "not-available" } as const;
  expect((await outdated({ update: refused })).buttons).toEqual(leads);
  await act(() => tree!.unmount());
  const current = { phase: "current", current: "0.0.9" } as const;
  expect((await outdated({ update: current })).buttons).toEqual(leads);
});

it("#5859: the keyboard goes to the page's title when Open Updates goes under it, once the app knows its own version", async () => {
  const button: { contains(one: unknown): boolean } = { contains: (one) => one === button };
  const title = { focus: vi.fn() };
  const without = globalThis.document;
  vi.stubGlobal("document", {
    ...without,
    activeElement: null,
    getElementById: (id: string) => (id === "b-section-title" ? title : null),
  });
  try {
    const from: NonNullable<Parameters<typeof shows>[1]> = {
      asked: { service: "slack" },
      first: null,
      openUpdates: () => {},
    };
    const said: Partial<ServiceLinksState> = {
      reachable: false,
      outdated: true,
      links: [linkIn(DIRECT)],
    };
    const connection = {
      ...initialState.connection,
      ...{ status: "connected" as const, engine: true as const, computer: "Devbox" },
    };
    const buttons = () => tree!.root.findAllByType("button").map(words);
    const goes = async (focused: unknown) => {
      delete from.engine;
      const at = await shows(said, from, { connection }, ({ props }) =>
        (props as { children?: unknown }).children === SERVICE_WORDS.openUpdates ? button : null,
      );
      expect(buttons()).toContain("Open Updates");
      Object.assign(document, { activeElement: focused });
      from.engine = { computer: "Devbox", version: "0.0.9", app: "0.1.0" };
      await at.says(said);
      expect(buttons()).not.toContain("Open Updates");
      await act(() => tree!.unmount());
    };
    await goes(null);
    expect(title.focus).not.toHaveBeenCalled();
    await goes(button);
    expect(title.focus).toHaveBeenCalledTimes(1);
  } finally {
    vi.stubGlobal("document", without);
  }
});

it("#5859: the line stands alone while that engine is asked, and for a person who may not update it", async () => {
  const alone = [[]];
  const { buttons, invoke } = await outdated();
  expect(buttons).toEqual(alone);
  expect(invoke.mock.calls).toEqual([[{ type: "checkEngineUpdate" }]]);
  await act(() => tree!.unmount());
  expect((await outdated({ update: { phase: "checking" } })).buttons).toEqual(alone);
  await act(() => tree!.unmount());
  expect((await outdated({ behind: false, mayUpdate: false })).buttons).toEqual(alone);
});
