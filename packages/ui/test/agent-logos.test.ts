// The programs' own logos: the data holds only shapes, and each agent's logo is drawn where its
// letter mark stood (first run's rows, the accounts' rows), with no letter mark left. A gateway's
// rows draw what they drew.
import {
  initialAccountsState,
  type AccountsState,
  type ClawtrateBridge,
  type EngineAgent,
  type GatewayAccount,
} from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AGENT_LOGOS, ENGINE_AGENT_LOGOS, shapeFill } from "../src/agent-logos.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { AccountRow } from "../src/bots/AccountChoices.tsx";
import { ProviderLogo } from "../src/bots/logos/ProviderLogo.tsx";
import { FirstRun } from "../src/setup/FirstRun.tsx";

const bridge = {
  send: () => Promise.resolve(),
  invoke: () => new Promise(() => {}),
  getState: () => ({}),
  subscribe: () => () => {},
} as unknown as ClawtrateBridge;

const inBridge = (child: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: child }));

const agent = (kind: EngineAgent["agent"], state: EngineAgent["state"]): EngineAgent => ({
  agent: kind,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});

const account = (id: string, more: Partial<GatewayAccount> = {}): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  ...more,
});

const row = (each: GatewayAccount, engine: boolean) => {
  const accounts: AccountsState = { ...initialAccountsState, status: "ready", accounts: [each] };
  return inBridge(
    createElement(AccountRow, {
      account: each,
      accounts,
      bots: [],
      now: 0,
      onOpen: () => {},
      computer: engine ? "this computer" : undefined,
    }),
  );
};

/** Each tile of a mark in the markup: its class, its logo, and the text inside it. */
const tiles = (html: string, tile: string) =>
  [...html.matchAll(new RegExp(`<span class="${tile}"([^>]*)>(.*?)</span>`, "g"))].map((m) => ({
    logo: /data-logo="([^"]+)"/.exec(m[1]!)?.[1] ?? null,
    hidden: m[1]!.includes('aria-hidden="true"'),
    text: m[2]!.replace(/<[^>]*>/g, ""),
    svg: m[2]!.startsWith("<svg"),
  }));

beforeAll(() => vi.stubGlobal("document", { activeElement: null, createElement: () => ({}) }));

describe("the logos' data", () => {
  const PAINT = ["fill", "fillRule", "fillOpacity", "stroke", "strokeWidth", "strokeLinecap"];
  const KEYS = { path: ["type", "d", ...PAINT], circle: ["type", "cx", "cy", "r", ...PAINT] };
  const COLOUR = /^(#[0-9a-fA-F]{3,8}|currentColor|none)$/;

  it("holds all eleven programs, each with a viewBox and only shapes", () => {
    expect(Object.keys(AGENT_LOGOS).sort()).toEqual([
      "anthropic",
      "antigravity",
      "claude-code",
      "codex",
      "copilot",
      "hermes",
      "kiro",
      "openclaw",
      "opencode",
      "pi",
      "tailscale",
    ]);
    for (const [name, logo] of Object.entries(AGENT_LOGOS)) {
      expect(Object.keys(logo).sort(), name).toEqual(["oneColour", "shapes", "viewBox"]);
      expect(logo.viewBox, name).toMatch(/^0 0 \d+(\.\d+)? \d+(\.\d+)?$/);
      expect(logo.shapes.length, name).toBeGreaterThan(0);
      for (const shape of logo.shapes) {
        expect(["path", "circle"], name).toContain(shape.type);
        for (const key of Object.keys(shape)) expect(KEYS[shape.type], name).toContain(key);
        expect(shape.fill, name).toMatch(COLOUR);
        if (shape.stroke !== undefined) expect(shape.stroke, name).toMatch(COLOUR);
        if (shape.type === "path")
          expect(shape.d, name).toMatch(/^[MmLlHhVvCcSsQqTtAaZz\d.,\s-]+$/);
      }
    }
  });

  it("has no script, foreignObject, style or reference to anything outside", () => {
    const data = JSON.stringify(AGENT_LOGOS);
    for (const gone of [
      /</,
      />/,
      /script/i,
      /foreignObject/i,
      /href/i,
      /url\(/i,
      /style/i,
      /:\/\//,
    ])
      expect(data).not.toMatch(gone);
  });

  it("keeps a maker's colour that reads on both themes, and draws a black or white mark in the text colour", () => {
    const fills = (name: keyof typeof AGENT_LOGOS) =>
      AGENT_LOGOS[name].shapes.map((shape) => shapeFill(AGENT_LOGOS[name], shape));
    expect(fills("claude-code")).toEqual(["#D97757"]);
    expect(new Set(fills("codex"))).toEqual(new Set(["currentColor"]));
  });

  it("#6989: draws Antigravity's mark only as Google gives it, white on a dark theme and near-black on a light one", () => {
    const css = readFileSync(new URL("../src/agent-logo.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    /** The colour the rule that starts with `selector` gives. */
    const colourOf = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      return at === -1 ? undefined : /color:\s*([^;]+);/u.exec(css.slice(at))?.[1];
    };
    const mark = ':is(.agent-tile, .sp-icon)[data-logo="antigravity"]';
    expect(colourOf(mark)).toBe("#ffffff");
    expect(colourOf(`:root[data-theme="light"] ${mark}`)).toBe("#121317");
    expect(colourOf(`:root[data-theme="system"] ${mark}`)).toBe("#121317");
    expect(css).toMatch(
      /@media \(prefers-color-scheme: light\) \{\s*:root\[data-theme="system"\]/u,
    );
    expect(
      new Set(
        AGENT_LOGOS.antigravity.shapes.map((shape) => shapeFill(AGENT_LOGOS.antigravity, shape)),
      ),
    ).toEqual(new Set(["currentColor"]));
  });

  it("gives each of the engine's agents its program's logo", () => {
    expect(ENGINE_AGENT_LOGOS).toEqual({
      opencode: "opencode",
      kiro: "kiro",
      copilot: "copilot",
      pi: "pi",
      antigravity: "antigravity",
      claude: "claude-code",
      codex: "codex",
    });
  });
});

describe("where a letter mark stood", () => {
  it("first run draws each agent's logo, hidden beside its name, with no letter left", () => {
    const html = inBridge(
      createElement(FirstRun, {
        agents: [agent("claude", "ready"), agent("codex", "not-found")],
        accounts: [],
        computer: "this Mac",
        onStart: () => {},
        onClose: () => {},
      }),
    );
    const shown = tiles(html, "agent-tile fr-mark");
    expect(shown).toEqual([
      { logo: "claude-code", hidden: true, text: "", svg: true },
      { logo: "codex", hidden: true, text: "", svg: true },
    ]);
    expect(html).not.toContain("⌘");
    expect(html).toContain("Claude Code");
    expect(html).toContain("Codex");
  });

  it("an account through Claude Code or Codex draws that program's logo, not its initial", () => {
    for (const [id, logo] of [
      ["claude:claude", "claude-code"],
      ["codex:codex", "codex"],
    ] as const) {
      for (const engine of [true, false]) {
        // The one tile everywhere: the account row draws the same part as first run, at its size.
        const shown = tiles(row(account(id), engine), "agent-tile b-agent-logo");
        expect(shown, `${id} engine=${engine}`).toEqual([
          { logo, hidden: true, text: "", svg: true },
        ]);
      }
    }
  });

  it("a gateway's account rows draw the logos they drew", () => {
    for (const [id, logo, name] of [
      ["anthropic:default", "claude", "Anthropic"],
      ["openai-codex:default", "openai", "OpenAI"],
      ["mistral:default", null, "Mistral"],
    ] as const) {
      const html = row(account(id), false);
      expect(html, id).toContain(renderToStaticMarkup(createElement(ProviderLogo, { logo, name })));
    }
  });
});
