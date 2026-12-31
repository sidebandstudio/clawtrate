// The message field claims a cost only where the run is fast (#6723), held against what the scripted
// agent was given. Every person and computer is a stand-in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUpRailWorld, storage } from "./rail-harness.ts";
import { chat, world } from "./send-identity.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

const TEXT = "And the pots";

describe("#6723: the field claims a cost only where the run is fast", () => {
  it.each([
    [
      "on another computer whose agent has no fast mode and listed no models",
      { fastThere: false },
      false,
    ],
    ["on another computer whose agent has one and listed no models", { unlisted: true }, true],
    ["on another computer whose agent listed a fast model", {}, true],
  ])("#6723: %s", async (_, set, fast) => {
    const at = await world({ mill: true, ...set });
    await at.mill!.move(at.finch);
    if ("unlisted" in set) await at.bot({ model: null });
    await at.bot({ fast: true });
    const here = await chat(at, at.owner);
    await here.settled(() => here.row()?.fast?.mode === true, "Fast");
    const known = !("unlisted" in set) && fast;
    const line = here.line();
    const depends = "Fast, costs more if Old mill has it";
    expect(line).toContain(known ? "GPT A · Fast, costs more" : depends);
    expect(line.includes(depends)).toBe(!known);
    await here.begin();
    expect(at.got[0]).toMatchObject({ how: "run", where: "mill", fast });
    await here.write(TEXT);
    // Beside its run the line says the same of the next one: it never claims more than is known.
    expect(here.line().includes(depends)).toBe(!known);
    await here.press();
    expect(await here.receipts(TEXT)).toMatchObject([{ how: "told", where: "mill", fast }]);
  });

  it("#6723: here, where the agent listed no models, its runs go at the usual speed", async () => {
    const at = await world({ unlisted: true });
    await at.bot({ model: null, fast: true });
    const here = await chat(at, at.owner);
    await here.settled(() => here.row()?.fast?.mode === true, "Fast");
    at.quick();
    await here.write(TEXT);
    expect(here.line()).not.toContain("Fast");
    await here.press();
    expect(await here.receipts(TEXT)).toMatchObject([{ how: "run", where: "Codex", fast: false }]);
  });

  it("#6723: to a Member, who isn't told where the bot works, the field says only that it depends", async () => {
    const at = await world({ mill: true, fastThere: false, people: true });
    await at.mill!.move(at.finch);
    await at.bot({ fast: true });
    const here = await chat(at, await at.person("Sam", "member"));
    await here.settled(() => here.row()?.fast?.mode === true, "Fast");
    const line = here.line();
    expect(line).toContain("Fast, costs more if its computer has it");
    expect(line).not.toContain("Old mill");
    at.quick();
    await here.write(TEXT);
    await here.press();
    expect(await here.receipts(TEXT)).toMatchObject([{ how: "run", where: "mill", fast: false }]);
  });
});
