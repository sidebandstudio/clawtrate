// Export and Import a bot on the engine name no gateway; a gateway keeps its own words.
import type { BotExportRead, BotFile, ImportModelCheck } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { elsewhereLine } from "../src/bots/copy-words.ts";
import {
  CHANGED_SINCE,
  DROP_LIMIT,
  ENGINE_EXPORT_INTRO,
  ENGINE_MODELS_READING,
  importUnavailable,
  importAgentLine,
  MODELS_READING,
  engineChangedSince,
  engineNoAccountLine,
  EXPORT_INTRO,
  NO_ACCOUNT_LINE,
  settingsRow,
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
    const engine = { ...READ, defaultModel: "Codex picks" };
    const words = [
      ...exportFacts(engine, [], null).flat(),
      exportFileLine("AGENTS.md", { state: "missing" }, true),
      ENGINE_DROP_LIMIT,
      LABEL_CUT,
    ];
    for (const line of words) expect(line).not.toMatch(/gateway/i);
    expect(exportFacts(engine, [], null)).toContainEqual([
      "Model",
      "The other computer chooses a ready agent and its default model.",
    ]);
    expect(exportFileLine("SOUL.md", { state: "missing" }, true)).toBe("Personality · none");
    expect(exportFileLine("AGENTS.md", { state: "missing" }, true)).toBe("How it works · none");
    expect(ENGINE_DROP_LIMIT).toBe("At most 5 MB. Reading it changes nothing here.");

    expect(exportFacts(READ, [], null)).toContainEqual(["Model", "None: the gateway's default"]);
    expect(exportFileLine("SOUL.md", { state: "missing" })).toBe(
      "Personality · not on the gateway",
    );
    expect(DROP_LIMIT).toBe("At most 5 MB. Reading it changes nothing on the gateway.");
  });

  it("#7411: the review names the selected agent or says how to get one ready", () => {
    const check: ImportModelCheck = { model: "none", effort: "none", defaultModel: null };
    expect(importAgentLine(check, null)).toBe(
      "Set up an agent in Subscriptions before adding this bot.",
    );
    expect(importAgentLine(check, "claude/example")).toBe(
      "Set up Claude Code in Subscriptions before adding this bot.",
    );
    const runsOn = { agent: "claude", model: null, effort: null };
    expect(importAgentLine({ ...check, runsOn }, null)).toBe(
      "This bot will run on Claude Code with its default model.",
    );
  });

  it("say a label longer than the engine keeps is cut, counted as a person sees it", () => {
    expect(LABEL_CUT).toBe("Its label is cut to 40 characters.");
    expect(labelCut(null)).toBe(false);
    expect(labelCut("a".repeat(40))).toBe(false);
    expect(labelCut("a".repeat(41))).toBe(true);
    expect(labelCut("é".normalize("NFD").repeat(40))).toBe(false);
  });

  it("say each engine sentence in the desk's words, and keep each gateway sentence", () => {
    expect(ENGINE_EXPORT_INTRO).toBe(
      "A Clawtrate file: this app's own format, for another Clawtrate to read.",
    );
    expect(EXPORT_INTRO).toBe(
      "A Clawtrate file: this app's own JSON format, for another Clawtrate to read. The gateway doesn't know it.",
    );
    expect(engineChangedSince("Ada")).toBe(
      "Ada changed since this was read. Review the new values before saving.",
    );
    expect(CHANGED_SINCE).toBe(
      "The bot changed on the gateway since this was read. Review the new values before saving.",
    );
    expect(engineNoAccountLine("Wren")).toBe(
      "Nor any sign-in: Wren runs on the subscription new bots start on.",
    );
    expect(NO_ACCOUNT_LINE).toBe(
      "Nor any account binding or sign-in store: the gateway chooses one of the provider's accounts for each run.",
    );
    expect(elsewhereLine("gateway")).toBe(
      "Clawtrate is now connected to another computer, so this no longer applies. Nothing more was sent.",
    );
    expect(elsewhereLine("connection")).toBe(
      "The connection changed since this opened, so it no longer applies. Nothing more was sent.",
    );
  });

  it("say what an import leaves out on the engine, naming the agent's default", () => {
    const file: BotFile = {
      writtenBy: null,
      name: "Wren",
      label: null,
      picture: null,
      model: "codex/gpt-z",
      effort: "high",
      job: null,
      instructions: {},
    };
    const unlisted: ImportModelCheck = {
      model: "unlisted",
      effort: "refused",
      defaultModel: "Codex picks",
    };
    expect(settingsRow(file, unlisted, true).after).toBe(
      "With its model left out, Codex picks Wren's model until you choose one, and how hard it thinks is left out with it.",
    );
    expect(settingsRow(file, { ...unlisted, today: "GPT-5.5" }, true).after).toBe(
      "With its model left out, Codex picks Wren's model (GPT-5.5 today) until you choose one, and how hard it thinks is left out with it.",
    );
    expect(settingsRow(file, { ...unlisted, defaultModel: "GPT-5.5" }).after).toBe(
      "With its model left out, Wren uses the gateway's default model, GPT-5.5, until you choose one, and how hard it thinks is left out with it.",
    );
    const listed: ImportModelCheck = { model: "listed", effort: "refused", defaultModel: null };
    const effortLine = (engine: boolean) =>
      settingsRow({ ...file, model: "codex/gpt-a" }, listed, engine).lines.find((line) =>
        line.what.startsWith("How hard it thinks"),
      )?.word;
    expect(effortLine(true)).toBe("codex/gpt-a doesn't offer that level here, so it's left out.");
    expect(effortLine(false)).toBe(
      "This gateway does not list that level for codex/gpt-a. Left out.",
    );
    expect(settingsRow(file, null, true).title).toBe("Settings · Reading the models…");
    expect(ENGINE_MODELS_READING).toBe("Reading the models…");
    expect(settingsRow(file, null).title).toBe(`Settings · ${MODELS_READING}`);
    expect(MODELS_READING).toBe("Reading this gateway's models…");
  });

  it("say Import a bot… needs the connection, naming the other computer it works with", () => {
    expect(importUnavailable("offline", { engine: true })).toBe(
      "Not connected. Importing a bot needs the connection.",
    );
    const studio = { name: "studio", host: "studio.example.com", current: true, here: "this Mac" };
    expect(importUnavailable("offline", { engine: true, otherComputer: studio })).toBe(
      "Not connected to studio. Importing a bot needs the connection.",
    );
    // Remembered but not the one in use: this computer's own engine, so no name.
    expect(
      importUnavailable("offline", { engine: true, otherComputer: { ...studio, current: false } }),
    ).toBe("Not connected. Importing a bot needs the connection.");
    expect(importUnavailable("offline", {})).toBe(
      "Not connected to the gateway. Importing a bot needs the connection.",
    );
    expect(importUnavailable("offline")).toBe(
      "Not connected to the gateway. Importing a bot needs the connection.",
    );
  });
});
