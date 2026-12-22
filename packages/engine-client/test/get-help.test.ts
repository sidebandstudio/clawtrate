// Get help on the engine (#1649): `helpCheck` reads `help.check` from a real engine in this process
// and puts each fact in one fixed sentence; with no engine to ask, it says so and asks nothing.
import { describe, expect, it } from "vitest";
import { engineHelpChecks } from "../src/commands/help.ts";
import { bot, engine, peer, until } from "./engine.ts";

describe("Get help on the engine", () => {
  it("#1649: a failed run's Get help says why, from the engine's record, and Check again checks the same run", async () => {
    const { address } = await engine([
      [{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    const subject = { botId, run: { key, runId: run.id } };

    await me.apply({ type: "helpCheck", subject });
    const help = me.client.state.help!;
    expect(help).toMatchObject({ status: "ready", subject, attempts: [], repair: null });
    expect(help.checks.map(({ id, outcome }) => [id, outcome])).toEqual([
      ["engine", "ok"],
      ["program", expect.any(String)],
      ["subscription", "ok"],
      ["folder", "ok"],
      ["attempt", "problem"],
    ]);
    expect(help.checks.at(-1)!.line).toBe("Codex was signed out for this run.");
    expect(help.checks.every((check) => check.words === null && check.fix === undefined)).toBe(
      true,
    );

    // Check again names no subject: the panel's own is checked again.
    await me.apply({ type: "helpCheck" });
    expect(me.client.state.help).toMatchObject({ status: "ready", subject });

    await me.apply({ type: "helpClose" });
    expect(me.client.state.help).toBeNull();
  });

  it("#1649: with the engine out of reach, Get help says so and sends nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    me.client.pause();
    const sent = me.sockets.flatMap((each) => each.sent).length;
    await me.apply({ type: "helpCheck", subject: { botId } });
    expect(me.client.state.help!.checks).toEqual([
      expect.objectContaining({
        id: "engine",
        outcome: "problem",
        line: "Clawtrate isn't connected to your bots' engine.",
      }),
    ]);
    expect(me.sockets.flatMap((each) => each.sent)).toHaveLength(sent);
  });

  it("#1649: Check again has the engine look at the program again; opening the panel doesn't", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const asked = () =>
      me.sockets
        .flatMap((each) => each.sent)
        .filter((frame) => frame.kind === "help.check")
        .map((frame) => frame.payload);

    await me.apply({ type: "helpCheck", subject: { botId } });
    await me.apply({ type: "helpCheck" });
    expect(asked()).toEqual([{ botId }, { botId, fresh: true }]);
    expect(me.client.state.help).toMatchObject({ status: "ready", subject: { botId } });
  });

  it("#1649: an engine from before these checks says so, and to update it", async () => {
    const { address } = await engine([]);
    // An older engine has no `help.check`: it answers it as a read it doesn't know.
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "help.check") frame.kind = "help.unknown";
      },
    });
    const botId = await bot(me);
    await me.apply({ type: "helpCheck", subject: { botId } });
    const [only, ...rest] = me.client.state.help!.checks;
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ id: "engine", outcome: "problem" });
    const computer = me.client.state.connection.computer ?? "this computer";
    expect(only!.line).toBe(
      `${computer.replace(/^this /, "This ")} runs an older Clawtrate that can't do these checks. Update it, then choose Check again.`,
    );
  });

  it("#1649: a bot on another computer is said by that computer, with none of this one's program or subscription", () => {
    const answer = (connected: boolean) => ({
      agents: [{ agent: "codex" as const, state: "unknown" as const, signInCommand: null }],
      bot: {
        id: "bot-1",
        folderMissing: false,
        subscription: { id: "codex", name: "Codex", homeChanged: false, out: null },
        computer: { name: "Spare laptop", connected },
      },
    });
    const lines = (connected: boolean) =>
      engineHelpChecks(answer(connected)).map(({ id, outcome, line }) => [id, outcome, line]);
    expect(lines(false)).toEqual([
      ["engine", "ok", "Clawtrate is connected to your bots' engine."],
      ["computer", "problem", "This bot works on Spare laptop, which isn't connected."],
      ["program", "unknown", "Clawtrate can't check Codex on Spare laptop from here."],
      ["folder", "ok", "This bot's folder is in place."],
    ]);
    expect(lines(true)[1]).toEqual(["computer", "ok", "Spare laptop is connected."]);
  });
});
