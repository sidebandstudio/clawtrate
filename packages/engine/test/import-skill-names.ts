// Bringing over a bot that has the skills `brew` and `Brew`, on a real engine with a scripted agent.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { write } from "../../import/test/make-home.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame } from "./socket.ts";

type Result = {
  status: string;
  bots: {
    botId: string;
    came: Record<string, number>;
    left: Record<string, number>;
    items?: { code: string; where: string }[];
  }[];
};

/** `disk` is told each folder the case is in, before anything is written there. */
export async function bringTwoSkills(disk: string[] = []) {
  const root = tempDir("person-");
  const engineHome = tempDir("engine-");
  disk.push(root, engineHome);
  const home = join(root, ".openclaw");
  write(join(home, "openclaw.json"), "{}");
  const skill = (name: string) => `---\nname: ${name}\n---\n\nThis is ${name}.\n`;
  write(join(home, "workspace/skills/brew/SKILL.md"), skill("brew"));
  write(join(home, "workspace/.agents/skills/tea/SKILL.md"), skill("Brew"));
  write(join(home, "workspace/.agents/skills/tea/leaves.md"), "Green.\n");
  const engine = await startEngine({
    home: engineHome,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    importFrom: { home: root, env: {} },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  let sent = 0;
  const ask = async (t: "read" | "command", kind: string, payload: object): Promise<Frame> => {
    const id = `ask-${++sent}`;
    peer.send({ t, id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id === id) return frame;
    }
  };
  const read = async <T>(kind: string, payload: object) =>
    (await ask("read", kind, payload)).value as T;
  const homes = await read<{ homes: { id: string }[] }>("import.homes", {});
  const from = homes.homes[0]!.id;
  const preview = () =>
    read<{ bots: { source: string; skills: number; new?: { skills: number } }[] }>(
      "import.preview",
      { home: from },
    );
  const bring = async () => {
    const bots = (await preview()).bots.map((bot) => bot.source);
    const started = await ask("command", "import.start", { home: from, bots, agent: "codex" });
    const importId = (started.made as string[])[0];
    return vi.waitFor(
      async () => {
        const result = await read<Result>("import.result", { importId });
        if (result.status === "running") throw new Error("still running");
        return result.bots[0]!;
      },
      { timeout: 10_000 },
    );
  };
  const first = await bring();
  const next = (await preview()).bots[0]!.new?.skills;
  const second = await bring();
  const skills = join(engineHome, "bots", first.botId, "skills");
  const files = Object.fromEntries(
    readdirSync(skills)
      .sort()
      .map((name) => [
        name,
        Object.fromEntries(
          readdirSync(join(skills, name))
            .sort()
            .map((file) => [file, readFileSync(join(skills, name, file), "utf8")]),
        ),
      ]),
  );
  return { first, next, second, files, skill };
}

/** What the case gives on a disk that ignores capitals. */
export const oneOfTwo = (skill: (name: string) => string) => ({
  first: {
    came: { skills: 1 },
    left: { skillNameTaken: 1 },
    items: [{ code: "skillNameTaken", where: join("workspace", ".agents", "skills", "tea") }],
  },
  next: 0,
  second: { left: { skillNameTaken: 1 } },
  files: { brew: { "SKILL.md": skill("brew") } },
});
