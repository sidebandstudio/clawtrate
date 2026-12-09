// Export and Import a bot on the engine name no gateway; a gateway keeps its own words.
import type { BotExportRead } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  DROP_LIMIT,
  ENGINE_DROP_LIMIT,
  exportFacts,
  exportFileLine,
  LABEL_CUT,
  labelCut,
} from "../src/bots/file-words.ts";

const READ: BotExportRead = {
  stamp: { gatewayId: "g", target: 1, connectedAt: 1 },
  botId: "ada",
  name: "Ada",
  label: null,
  picture: null,
  model: null,
  account: null,
  effort: null,
  files: { "AGENTS.md": { state: "missing" }, "SOUL.md": { state: "missing" } },
  job: null,
};

describe("a bot file's words on the engine", () => {
  it("name no gateway there, and keep a gateway's own", () => {
    const engine = { ...READ, defaultModel: "Codex's default" };
    const words = [
      ...exportFacts(engine, [], null).flat(),
      exportFileLine("AGENTS.md", { state: "missing" }, true),
      ENGINE_DROP_LIMIT,
      LABEL_CUT,
    ];
    for (const line of words) expect(line).not.toMatch(/gateway/i);
    expect(exportFacts(engine, [], null)).toContainEqual(["Model", "Codex's default"]);
    expect(exportFileLine("SOUL.md", { state: "missing" }, true)).toBe(
      "Personality · not offered here",
    );
    expect(ENGINE_DROP_LIMIT).toBe("At most 5 MB. Reading it changes nothing here.");

    expect(exportFacts(READ, [], null)).toContainEqual(["Model", "None: the gateway's default"]);
    expect(exportFileLine("SOUL.md", { state: "missing" })).toBe(
      "Personality · not on the gateway",
    );
    expect(DROP_LIMIT).toBe("At most 5 MB. Reading it changes nothing on the gateway.");
  });

  it("say a label longer than the engine keeps is cut, counted as a person sees it", () => {
    expect(LABEL_CUT).toBe("Its label is cut to 40 characters.");
    expect(labelCut(null)).toBe(false);
    expect(labelCut("a".repeat(40))).toBe(false);
    expect(labelCut("a".repeat(41))).toBe(true);
    expect(labelCut("é".normalize("NFD").repeat(40))).toBe(false);
  });
});
