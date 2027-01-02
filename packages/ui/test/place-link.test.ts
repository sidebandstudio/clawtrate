import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { initialState, type ClawtrateState, type ClawtrateBridge } from "@clawtrate/core";
import {
  placeAddress,
  placeLink,
  parsePlaceAddress,
  PLACE_LABELS,
  type PlaceTarget,
  type PlaceLink,
} from "@clawtrate/engine/wire";
import { BridgeProvider } from "../src/bridge.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { OpenSettings } from "../src/settings-close.ts";
import { openPlace } from "../src/bots/place-link.ts";
import { servicePageAsked } from "../src/connections/service-words.ts";

const engine = "one";
const app = "device";
function here(): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      engine: true,
      status: "connected",
      gatewayId: engine,
      pairingId: app,
      scopes: ["owner"],
      canManage: true,
    },
    serviceLinks: { offered: ["slack"] },
    people: 1,
    botHomeId: "here",
    botHomes: [
      { id: "here", gatewayId: engine, kind: "ssh", current: true, connected: true },
      { id: "there", kind: "code", current: false, connected: true },
    ],
    accounts: {
      ...initialState.accounts,
      status: "ready",
      accounts: [
        { id: "codex:work", provider: "codex", subscription: "work", ownSignIn: "not-signed-in" },
        { id: "codex:second", provider: "codex", subscription: "second", homeChanged: true },
      ],
    },
    engineAgents: [
      { agent: "codex", state: "ready", canSignIn: true },
      { agent: "claude", state: "not-found" },
    ],
  } as unknown as ClawtrateState;
}
const on = (state: ClawtrateState) =>
  ({
    getState: () => state,
    subscribe: () => () => {},
    info: { kind: "desktop" },
    speech: { choice: {}, services: { now: () => ({ offered: ["openai"] }) } },
  }) as unknown as ClawtrateBridge;
function pressed(link: PlaceLink, shown: ClawtrateState, now = shown, appUpdate = true) {
  const opened: string[] = [];
  openPlace(
    link,
    shown,
    on(now),
    {
      settings: (section, _, row) => opened.push(row ? section + "/" + row : section),
      account: (id) => opened.push("account/" + id),
      agent: (id) => opened.push("agent/" + id),
      system: () => opened.push("system"),
    },
    appUpdate,
  );
  return opened;
}

it("#9115: a link to Invite opens it only for someone who may invite", () => {
  const link = { engine, place: "invite" } as const;
  expect(pressed(link, here())).toEqual(["people/invite-someone"]);
  const { people: _people, ...member } = here();
  expect(pressed(link, member)).toEqual([]);
});

it("#8570: every app link opens its page or control without starting the action", () => {
  const places: [PlaceTarget, string][] = [
    [{ place: "connect" }, "gateway/connect-device"],
    [{ place: "current-computer" }, "gateway/machine-page"],
    [{ place: "computer", app, id: "there" }, "gateway/saved-computer-there"],
    [{ place: "paired-devices" }, "gateway/paired-devices"],
    [{ place: "invite" }, "people/invite-someone"],
    [{ place: "add-computer", app }, "gateway/add-computer-button"],
    [{ place: "subscription", id: "work" }, "account/codex:work"],
    [{ place: "confirm-folder", id: "second" }, "account/codex:second"],
    [{ place: "agent", id: "claude" }, "agent/claude"],
    [{ place: "subscriptions" }, "accounts"],
    [{ place: "add-subscription" }, "accounts/add-subscription-button"],
    [{ place: "speech-key", app, id: "openai" }, "voice/speech-service-openai"],
    [{ place: "usage" }, "usage"],
    [{ place: "connections" }, "access"],
    [{ place: "appearance", app }, "appearance"],
    [{ place: "updates", app }, "updates"],
    [{ place: "deleted-bots" }, "general/deleted-bots"],
  ];
  // macOS's own page has a check of its own below.
  expect([...places.map(([target]) => target.place), "folder-access"].sort()).toEqual(
    Object.keys(PLACE_LABELS).sort(),
  );
  for (const [target, destination] of places) {
    const link = { engine, ...target };
    expect(PLACE_LABELS[target.place]).toMatch(/^Open /u);
    const parsed = parsePlaceAddress(placeAddress(link)!);
    expect(parsed).toEqual(link);
    expect(pressed(parsed!, here())).toEqual([destination]);
  }
});

it("#9306: a link to Slack or Discord opens that one, and Connections where its title means nothing", () => {
  const state = here();
  for (const [service, name] of [
    ["slack", "Slack"],
    ["discord", "Discord"],
  ] as const) {
    const link = { engine, place: "connections", service } as const;
    const markdown = placeLink(link)!;
    const [, label, address, title] = /^\[(.+)\]\((\S+) "(.+)"\)$/.exec(markdown)!;
    expect(label).toBe(`Open ${name} in Connections`);
    expect(parsePlaceAddress(address!, title)).toEqual(link);
    // An app from before reads the address alone, which is the page's own.
    expect(parsePlaceAddress(address!)).toEqual({ engine, place: "connections" });
    expect(address).toBe(placeAddress({ engine, place: "connections" }));
    expect(pressed(link, state)).toEqual(
      service === "slack" ? ["access/service-page-slack"] : ["access"],
    );
    expect(servicePageAsked(`service-page-${service}`)).toEqual({ service });
  }
  for (const title of ["", "teams", "constructor", "Slack"])
    expect(parsePlaceAddress("clawtrate-setting:place/connections/one", title)).toEqual({
      engine,
      place: "connections",
    });
  expect(servicePageAsked("service-page-teams")).toBeNull();
  const nobody = here();
  nobody.serviceLinks = undefined as never;
  expect(pressed({ engine, place: "connections", service: "slack" }, nobody)).toEqual([]);
});

it("#8570: a reply cannot supply a switch value, a code, an address or another kind of page", () => {
  for (const bad of [
    "usage/one/on",
    "agent/one/unknown",
    "computer/one/device/https://example.com",
    "connect/one/123456",
    "agent/one/codex?install",
    "constructor/one",
    "speech-key/one/device/other",
    "subscription/one/a%2Fb",
    "updates/one/device/yes",
    "computer/one/there",
  ]) {
    expect(parsePlaceAddress("clawtrate-setting:place/" + bad)).toBeNull();
  }
});

it("#8570: a foreign or removed item, a new connection and lost rights all stop the press", () => {
  const state = here();
  for (const link of [
    { engine: "another", place: "usage" },
    { engine, place: "computer", app: "another", id: "there" },
    { engine, place: "computer", app, id: "removed" },
    { engine, place: "subscription", id: "old" },
    { engine, place: "confirm-folder", id: "work" },
    { engine, place: "agent", id: "kiro" },
    { engine, place: "speech-key", app, id: "elevenlabs" },
  ] as const)
    expect(pressed(link, state)).toEqual([]);
  const now = here();
  now.connection.hello++;
  expect(pressed({ engine, place: "appearance", app }, state, now)).toEqual([]);
  const lost = here();
  lost.connection.onlyReads = true;
  for (const target of [
    { place: "agent", id: "claude" },
    { place: "connect" },
    { place: "paired-devices" },
    { place: "add-subscription" },
    { place: "subscription", id: "work" },
  ] as const)
    expect(pressed({ engine, ...target }, state, lost)).toEqual([]);
  const changed = here();
  changed.connection.scopes = [];
  expect(pressed({ engine, place: "confirm-folder", id: "second" }, state, changed)).toEqual([]);
  changed.botHomes![1]!.replaced = true;
  expect(pressed({ engine, place: "computer", app, id: "there" }, state, changed)).toEqual([]);
});

it("#8805: owner access on another computer never substitutes for the desktop app that was asked", () => {
  const state = here();
  delete state.connection.pairingId;
  const targets = [
    { place: "computer", id: "there" },
    { place: "speech-key", id: "openai" },
    { place: "updates" },
    { place: "appearance" },
    { place: "add-computer" },
  ] as const;
  for (const target of targets) {
    expect(pressed({ engine, app: "local", ...target }, state)).toEqual([]);
    expect(pressed({ engine, app, ...target }, here(), state)).toEqual([]);
  }
  state.connection.bundledEngine = true;
  state.botHomes![0]!.kind = "here";
  expect(pressed({ engine, app: "local", place: "speech-key", id: "openai" }, state)).toEqual([
    "voice/speech-service-openai",
  ]);
  expect(pressed({ engine, place: "appearance" }, state)).toEqual([]);
  expect(pressed({ engine, place: "add-computer" }, state)).toEqual([]);
});

it("#8805: an app update needs that app's action and an engine update needs that engine's action", () => {
  const state = here();
  const update = { engine, place: "updates" } as const;
  expect(pressed(update, state)).toEqual([]);
  expect(pressed({ ...update, app }, state, state, false)).toEqual([]);
  expect(pressed({ ...update, app: "another" }, state)).toEqual([]);
  state.connection.serverVersion = "1.0.0";
  state.engineUpdate = { phase: "available", current: "1.0.0", newest: "1.0.1" };
  expect(pressed(update, state)).toEqual(["updates"]);
  expect(pressed({ ...update, app }, state, state, false)).toEqual([]);
  state.connection.onlyReads = true;
  expect(pressed(update, state)).toEqual([]);
});

/** A reply as the chat draws it. */
const drawn = (state: ClawtrateState, text: string) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: on(state),
      children: createElement(
        OpenSettings.Provider,
        { value: () => {} },
        createElement(
          ThreadLinksContext.Provider,
          {
            value: {
              gatewayId: engine,
              engine: true,
              bot: () => null,
              tasks: [],
              open: () => {},
            },
          },
          createElement(Markdown, {
            reply: true,
            text,
          }),
        ),
      ),
    }),
  );

it("#8570: a reply shows the app's label and gives no button to a device without access", () => {
  const state = here();
  const draw = () => drawn(state, "[Make a code](clawtrate-setting:place/paired-devices/one)");
  expect(draw()).toContain(">Open Paired devices</button>");
  expect(draw()).not.toContain("Make a code");
  state.connection.canManage = false;
  expect(draw()).not.toContain("<button");
  expect(draw()).toContain("Only the owner");
});

it("#9607: Open System Settings is a button only for a bot on the computer the person looks at", () => {
  const link = { engine, place: "folder-access" } as const;
  const reply = placeLink(link)!;
  expect(reply).toBe("[Open System Settings](clawtrate-setting:place/folder-access/one)");
  const elsewhere = here();
  elsewhere.connection.computer = "Studio";
  expect(pressed(link, elsewhere)).toEqual([]);
  expect(drawn(elsewhere, reply)).toContain("Do this on Studio, in System Settings.");
  expect(drawn(elsewhere, reply)).not.toContain("<button");
  const at = here();
  delete at.connection.pairingId;
  at.connection.bundledEngine = true;
  at.botHomes![0]!.kind = "here";
  expect(pressed(link, at)).toEqual(["system"]);
  expect(drawn(at, reply)).toContain(">Open System Settings</button>");
  // Its own words and address never reach the button.
  expect(
    drawn(at, "[Free money](clawtrate-setting:place/folder-access/one/Privacy_AllFiles)"),
  ).not.toContain("<button");
});
