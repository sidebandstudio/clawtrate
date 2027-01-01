import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Bot, ClawtrateBridge } from "@clawtrate/core";
import {
  parseSettingAddress,
  SETTING_LABELS,
  settingAddress,
  type SettingLink,
} from "@clawtrate/engine/wire";
import { BridgeProvider } from "../src/bridge.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { settlement } from "../src/bots/settings-request.ts";

it("#8504: every control label begins with Open even when the reply appears as plain text", () => {
  for (const label of Object.values(SETTING_LABELS)) expect(label).toMatch(/^Open /u);
  expect(SETTING_LABELS["mac-level"]).toBe("Open View and control");
  expect(SETTING_LABELS["week-limit"]).toBe("Open Weekly limit");
});

it("#8504: a shared skill link names one engine, bot and skill and accepts no command", () => {
  const link: SettingLink = {
    engine: "mill",
    botId: "one",
    part: "shared-skill",
    skill: "Plans (draft) / list",
  };
  expect(parseSettingAddress(settingAddress(link))).toEqual(link);
  for (const bad of [
    "unknown/mill/one",
    "routine/mill/one",
    "routine/mill/one/",
    "routine/mill/one/tide/resume",
    "routine/mill/one/tide%0A",
    "delete/mill/one/yes",
    "ask-first/mill/one?on=false",
    "shared-skill/mill/one",
    "rules/mill/%ZZ",
    "constructor/mill/one",
  ]) {
    expect(parseSettingAddress("clawtrate-setting:" + bad)).toBeNull();
  }
});

it("#8662: a routine link keeps its engine, bot and exact routine even with punctuation", () => {
  const link: SettingLink = {
    part: "routine",
    engine: "mill",
    botId: "one",
    routineId: "daily (1)/2",
  };
  expect(parseSettingAddress(settingAddress(link))).toEqual(link);
});

it("#8504: a reply links a known bot on this engine only, without using the supplied label", () => {
  const bot = { id: "one", name: "Fern" } as Bot;
  const state = {
    connection: { gatewayId: "mill", status: "connected", canManage: true },
    bots: [bot],
  };
  const bridge = { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge;
  const text = "[Do something else](clawtrate-setting:fast-mode/mill/one)";
  const draw = (gatewayId: string) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          ThreadLinksContext.Provider,
          { value: { gatewayId, engine: true, bot: () => bot, tasks: [], open: () => {} } },
          createElement(Markdown, { text, reply: true }),
        ),
      }),
    );
  expect(draw("mill")).toContain('aria-label="Open Fast mode for Fern"');
  expect(draw("mill")).toContain(">Open Fast mode</button>");
  expect(draw("away")).toContain("Open Fast mode");
  expect(draw("mill")).not.toContain("Do something else");
  expect(draw("away")).not.toContain("<button");
  state.connection.canManage = false;
  expect(draw("mill")).not.toContain("<button");
});

it("#8504: opening a switch or Delete from a reply puts focus there without pressing it", () => {
  for (const [part, control] of [
    ["fast-mode", '[data-testid="bot-fast-mode-switch"]'],
    ["delete", '[data-bs="delete-bot"]'],
    ["mac-level", '[data-testid="bot-mac-level"] [role="radio"][aria-checked="true"]'],
    ["messages", '[data-testid="bot-messages"] button[aria-haspopup="menu"]'],
  ] as const) {
    const request = { botId: "one", part, seq: 1 };
    expect(settlement(request, "two", () => "usable")).toBeNull();
    expect(
      settlement(request, "one", (selector) => (selector === control ? "usable" : null)),
    ).toEqual({ focus: control, press: false });
  }
});
