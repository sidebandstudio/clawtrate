// #1881: Another computer says what it does in this version, and the address form says where
// OpenClaw keeps the gateway token. Choosing the row is checked in the fixture
// (visual/setup-behaviour.visual.spec.ts), where it can be pressed.
import {
  initialSetupState,
  initialState,
  PROFILE_LINE,
  type ClawtrateBridge,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import { SetupFlow } from "../src/setup/Setup.tsx";

const info: HostInfo = {
  kind: "desktop",
  version: "test",
  devGateway: null,
  setup: { look: true, pair: true, platform: "darwin" },
};

const clean = (html: string) =>
  html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

const within = (host: HostInfo, element: ReturnType<typeof createElement>) =>
  clean(
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { info: host } as ClawtrateBridge,
        children: element,
      }),
    ),
  );

describe("#1881: Another computer on the first screen", () => {
  it("F-491: the row says it connects by the gateway's address and token, with no word of SSH", () => {
    const html = within(
      info,
      createElement(SetupFlow, {
        view: "first",
        onView: () => {},
        setup: initialSetupState,
        connection: initialState.connection,
        info,
      }),
    );
    expect(html).toContain(
      '<span class="b-choice-title">Another computer</span><span class="b-choice-sub">Connect with the gateway\'s address and token.</span>',
    );
    expect(html).not.toMatch(/SSH/);
  });
});

describe("#1881: the token field", () => {
  const { setup: _, ...plain } = info;
  const form = () =>
    within(
      plain,
      createElement(ConnectScreen, {
        info: plain,
        connection: initialState.connection,
        discovery: initialState.discovery,
      }),
    );

  it("F-493: an info tip beside it, for a shared token you configured, names OpenClaw's setting, its variable and the command that shows it", () => {
    const html = form();
    expect(html).toMatch(/<input[^>]*aria-describedby="connect-token-info"[^>]*name="token"[^>]*>/);
    expect(html).toContain('aria-label="About the gateway token"');
    expect(html).toMatch(/<p class="info-tip-card" id="connect-token-info" role="note" hidden="">/);
    const card = html.slice(html.indexOf('id="connect-token-info" role="note"'));
    const text = card
      .slice(card.indexOf(">") + 1, card.indexOf("</p>"))
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
    expect(text).toBe(
      `If you configured a shared token, OpenClaw keeps it on the gateway's computer, in the gateway.auth.token setting of its config file or in the OPENCLAW_GATEWAY_TOKEN environment variable. To see it, run openclaw gateway auth-token --show in a terminal there. ${PROFILE_LINE}`,
    );
  });
});
