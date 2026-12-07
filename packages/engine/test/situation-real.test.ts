// Asks a real agent where it is. Skipped unless CLAWTRATE_REAL_AGENTS names an agent kind, `codex`
// or `claude`: then that agent's own program runs, signed in as it already is on this computer.
import { join } from "node:path";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import engine from "../package.json" with { type: "json" };
import { ownEnvironment, thisComputer } from "../src/bin.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame } from "./socket.ts";

const ADAPTERS: Record<string, () => AgentAdapter> = {
  codex: () => new CodexAdapter({ version: engine.version }),
  claude: () => new ClaudeAdapter(),
};
const KIND = process.env.CLAWTRATE_REAL_AGENTS ?? "";

describe.skipIf(!(KIND in ADAPTERS))(`a real ${KIND} bot asked where it is`, () => {
  it(
    "names itself, Clawtrate, its folder, today's date and the computer, then the other bot",
    {
      timeout: 15 * 60_000,
    },
    async () => {
      const home = join(tempDir("engine-real-"), "home");
      const computer = thisComputer();
      const started = await startEngine({
        home,
        ownerSecret: SECRET,
        agents: new Map([[KIND, ADAPTERS[KIND]!()]]),
        env: ownEnvironment(process.env),
        computer,
      });
      onTestFinished(() => started.close());
      const peer = await owner(started.port);
      const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
        for (;;) {
          const frame = await peer.next();
          if (match(frame)) return frame;
        }
      };
      let ids = 0;
      const command = async (kind: string, payload: Frame): Promise<string> => {
        const id = `c-${++ids}`;
        peer.send({ t: "command", id, kind, payload });
        const result = await until((frame) => frame.t === "result" && frame.id === id);
        expect(result).toMatchObject({ ok: true });
        return ((result.made as string[]) ?? [])[0] ?? "";
      };
      const bot = async (name: string, job: string): Promise<string> => {
        const botId = await command("bot.create", { name, job, agent: KIND });
        await until(
          (frame) =>
            frame.t === "shell" &&
            (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
        );
        return botId;
      };
      /** Asks in the task and gives the bot's answer. */
      const ask = async (taskId: string, text: string): Promise<string> => {
        await command("message.send", { taskId, text });
        await until(
          (frame) =>
            frame.t === "task.events" &&
            (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
        );
        peer.send({ t: "follow", stream: "task", taskId });
        const shown = await until((frame) => frame.t === "task.snapshot");
        const replies = (shown.messages as Frame[]).filter((message) => message.role === "bot");
        return String(replies.at(-1)?.text ?? "");
      };

      peer.send({ t: "follow", stream: "shell" });
      const botId = await bot("Quillon Marsh", "Keeps the lighthouse logbook in order.");
      await bot("Tavi Ondrel", "Sorts seed packets by the season they are sown in.");
      const taskId = await command("task.create", { botId, title: "Getting started" });
      peer.send({ t: "follow", stream: "task", taskId });

      const answer = await ask(taskId, "Where are you, what are you, and what can you do here?");
      const now = new Date();
      const dates = [
        new Intl.DateTimeFormat("en-CA").format(now),
        new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" }).format(now),
        new Intl.DateTimeFormat("en-GB", { month: "long", day: "numeric" }).format(now),
      ];
      expect(answer).toContain("Quillon Marsh");
      expect(answer).toContain("Clawtrate");
      expect(answer).toContain(join(home, "bots", botId));
      expect(
        dates.some((date) => answer.includes(date)),
        `${dates.join(" or ")} in: ${answer}`,
      ).toBe(true);
      expect(answer).toContain(computer.os.split(" ")[0]);

      expect(await ask(taskId, "Who else is here?")).toContain("Tavi Ondrel");
    },
  );
});
