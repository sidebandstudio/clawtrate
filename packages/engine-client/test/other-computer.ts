// Another computer that runs an engine's bots, joined to it in this process with a scripted agent of
// its own, for the tests of a bot that moves there. The engine has to be started with `remoteTurns`.
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { joinHome, readWork, setWork, startWork } from "../../engine/src/work.ts";
import { until, type engine, type Peer } from "./engine.ts";

/** An agent program's look at itself that finds it signed in. */
export const SIGNED_IN = async () => ({ found: true as const, signedIn: true });

/**
 * Its bots' `codex` there, which runs `turns`, and what moves the bot `botId` there, or back on
 * `subscription`.
 */
export async function otherComputer(
  e: Awaited<ReturnType<typeof engine>>,
  owner: Peer,
  turns: ScriptStep[][] = [],
  name = "Old mill",
) {
  const home = join(tempDir("other-computer-"), "work");
  setWork(home, { on: true });
  const { code } = (await owner.client.call("machine.code.create", {})) as { code: string };
  const at = { address: `ws://127.0.0.1:${e.port}`, engineId: e.engineId };
  await joinHome(home, at, code, name);
  const machineId = readWork(home).home!.id;
  const permissionModes = ["ask", "full-access"] as const;
  const capabilities = { asksEveryTime: true as const, permissionModes };
  const agent = Object.assign(new ScriptedAgent({ turns, capabilities }), { look: SIGNED_IN });
  const stop = new AbortController();
  const work = startWork({
    ...{ home, agents: new Map([["codex", agent]]), signal: stop.signal },
    env: { PATH: "/usr/bin", HOME: "/made/up" },
  });
  onTestFinished(async () => {
    stop.abort();
    await work.done;
  });
  await owner.client.call("agents.look", {});
  // A move is refused until the computer has said that its agent is signed in.
  await until(owner.client, (state) =>
    state.workMachines?.some((each) => each.id === machineId && each.agents?.length),
  );
  const relocate = (botId: string, worksOn: string | null, subscription: string) =>
    owner.client.command("bot.relocate", { botId, worksOn, subscription });
  return {
    agent,
    machineId,
    move: (botId: string) => relocate(botId, machineId, "codex"),
    back: (botId: string, subscription: string) => relocate(botId, null, subscription),
  };
}
