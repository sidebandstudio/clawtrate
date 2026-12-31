// A bot brought over reaches its agent with its skills: on every system each skill's folder is
// linked where the agent's program looks before that program starts. Windows makes the links in its
// own way (junctions.ts), so this runs there too.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type OpenSessionInput, ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine, type ImportRow } from "../src/index.ts";
import { owner, SECRET } from "./socket.ts";

const PLACES = [".claude/skills", ".agents/skills"];
// Windows PowerShell can take seconds to start.
const WAIT = { timeout: 40_000, interval: 20 };

/** An agent that notes, as each session opens, the skill files its program would find. */
class LookingAgent extends ScriptedAgent {
  readonly found: string[][] = [];
  override openSession(input: OpenSessionInput) {
    const paths = ["brew", "tidy"].flatMap((name) => PLACES.map((place) => `${place}/${name}`));
    this.found.push(paths.filter((path) => leadsHome(input.cwd, path)));
    return super.openSession(input);
  }
}

/** Whether `path` in the bot's folder leads to the bot's own copy of the skill it names. */
function leadsHome(folder: string, path: string): boolean {
  const at = join(folder, path);
  if (!existsSync(join(at, "SKILL.md"))) return false;
  return realpathSync(at) === realpathSync(join(folder, "skills", basename(path)));
}

it("#2112: a bot brought over has its skills linked before its agent starts, one brought later too", async () => {
  const root = tempDir("import-skill-links-");
  const from = join(root, "openclaw");
  const addSkill = (name: string) => {
    const folder = join(from, "workspace", "skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: A skill\n---\n`);
  };
  addSkill("brew");
  writeFileSync(join(from, "openclaw.json"), "{}");

  const agent = new LookingAgent({ turns: [] });
  const running = await startEngine({
    home: join(root, "engine"),
    ownerSecret: SECRET,
    agents: new Map([["codex", agent]]),
    env: {},
    importFrom: { home: root, env: { OPENCLAW_STATE_DIR: from } },
  });
  onTestFinished(() => running.close());
  const peer = await owner(running.port);
  let frames = 0;
  const ask = async (t: "read" | "command", kind: string, payload: object): Promise<unknown> => {
    const id = `ask-${++frames}`;
    peer.send({ t, id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id !== id) continue;
      expect(frame).toMatchObject({ ok: true });
      return t === "command" ? frame.made : frame.value;
    }
  };
  const bringOver = async () => {
    const { homes } = (await ask("read", "import.homes", {})) as { homes: { id: string }[] };
    const picked = { home: homes[0]?.id };
    const { bots } = (await ask("read", "import.preview", picked)) as {
      bots: { source: string }[];
    };
    const sources = bots.map((bot) => bot.source);
    const start = { ...picked, bots: sources, agent: "codex" };
    const [importId] = (await ask("command", "import.start", start)) as string[];
    return vi.waitFor(async () => {
      const row = (await ask("read", "import.result", { importId })) as ImportRow;
      expect(row.status).toBe("done");
      expect(row.bots[0]?.came.skills).toBe(1);
      return String(row.bots[0]?.botId);
    }, WAIT);
  };

  const botId = await bringOver();
  const [taskId] = (await ask("command", "task.create", { botId, title: "Plans" })) as string[];
  const brew = PLACES.map((place) => `${place}/brew`);
  await ask("command", "message.send", { taskId, text: "Hello" });
  await vi.waitFor(() => expect(agent.found).toEqual([brew]), WAIT);

  // The same chat, once another import brought one more skill.
  addSkill("tidy");
  expect(await bringOver()).toBe(botId);
  await ask("command", "message.send", { taskId, text: "Hello again" });
  const both = [...brew, ...PLACES.map((place) => `${place}/tidy`)];
  await vi.waitFor(() => expect(agent.found).toEqual([brew, both]), WAIT);
}, 120_000);
