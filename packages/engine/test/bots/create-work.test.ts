// What the create's file work hands the folder code: only what its payload holds.
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type * as Bots from "../../src/bots/index.ts";
import { botEffectHandlers, type EffectHandler } from "../../src/index.ts";
import { testRecord } from "../helpers.ts";

const given = vi.hoisted(() => ({ inputs: [] as Record<string, unknown>[] }));
vi.mock("../../src/bots/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Bots>();
  return {
    ...original,
    createBot: (root: string, input: Bots.NewBot) => {
      given.inputs.push({ ...input });
      return original.createBot(root, input);
    },
    copyBot: (root: string, input: Bots.NewBot & { copyOf: string }) => {
      given.inputs.push({ ...input });
      return original.copyBot(root, input);
    },
  };
});

describe("the create's work", () => {
  it("passes no job where its payload has none, as a copy's has none", async () => {
    const root = tempDir("bots-");
    const create = botEffectHandlers(testRecord(), root)["bot.create"] as EffectHandler;
    const effect = (payload: Record<string, unknown>) =>
      create({ id: "e-1", kind: "bot.create", payload, attempts: 1 } as never);
    const bot = { name: "Notes", agent: "codex", model: null, effort: null, fast: false };
    const at = { permissions: "full", picture: null, createdAt: 1000 };
    expect(await effect({ ...bot, ...at, botId: "notes", job: "Keeps notes." })).toMatchObject({
      payload: { ok: true },
    });
    const copy = { ...bot, ...at, name: "Copy", botId: "copy", copyOf: "notes" };
    expect(await effect(copy)).toMatchObject({ payload: { ok: true } });
    expect(given.inputs.map((input) => input.job)).toEqual(["Keeps notes.", undefined]);
    expect("job" in (given.inputs[1] as object)).toBe(false);
  });
});
