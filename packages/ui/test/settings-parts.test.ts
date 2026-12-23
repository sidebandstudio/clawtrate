// The parts Settings' pages share: an agent program's tile, alone and on a row.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AGENT_LOGOS } from "../src/agent-logos.ts";
import {
  AgentTile,
  SettingsOpenRow,
  SettingsRow,
  SettingsSwitchRow,
} from "../src/settings/parts.tsx";

describe("#4654: an agent program's tile on a Settings page", () => {
  it("#4654: draws Codex in its colours and every other program's own mark, hidden beside its name", () => {
    const codex = renderToStaticMarkup(createElement(AgentTile, { agent: "codex" }));
    expect(codex).toMatch(/^<span [^>]*data-logo="codex"[^>]*aria-hidden="true"><img /);
    expect(codex).toMatch(/codex-color|data:image\/svg/);
    expect(codex).toContain('alt=""');
    for (const [agent, logo] of [
      ["claude", "claude-code"],
      ["opencode", "opencode"],
      ["kiro", "kiro"],
      ["copilot", "copilot"],
    ] as const) {
      const html = renderToStaticMarkup(createElement(AgentTile, { agent }));
      const shape = AGENT_LOGOS[logo].shapes[0]!;
      expect(html, agent).toContain('aria-hidden="true"');
      expect(html, agent).toContain(shape.type === "path" ? shape.d : "");
      expect(html, agent).not.toContain("<img");
    }
    expect(renderToStaticMarkup(createElement(AgentTile, { agent: "mistral" }))).toBe("");
  });

  it("#4654: stands on each kind of row, and leaves the row's name as it is", () => {
    const rows = [
      createElement(SettingsRow, { agent: "codex", title: "Codex" }),
      createElement(SettingsOpenRow, { agent: "codex", title: "Codex", onOpen: () => {} }),
      createElement(SettingsSwitchRow, {
        agent: "codex",
        title: "Codex",
        on: true,
        onToggle: () => {},
      }),
    ];
    for (const row of rows) {
      const html = renderToStaticMarkup(row);
      expect(html.match(/data-logo="codex"/g)).toHaveLength(1);
      expect(html.replace(/<[^>]*>/g, "")).toBe("Codex");
    }
  });
});
