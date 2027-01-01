// What a bot that asked another is told of the files that one hands over.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { isCutReply, replyGiven } from "../src/turns/commands.ts";
import type { Message } from "../src/types.ts";
import { manualClock, owner, SECRET, until, type Frame } from "./socket.ts";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
const sends: ScriptStep = {
  type: "tool",
  id: "send",
  tool: "send_file",
  input: { path: "report.txt" },
};

/** Ada asks Bo, who does `bo`. What Ada's chat holds once all is quiet, and what Ada was given. */
async function asked(wait: boolean, bo: ScriptStep[]) {
  const input = { bot: "Bo", message: "Make the report.", ...(wait && { wait: true }) };
  const ask: ScriptStep = { type: "tool", id: "ask", tool: "message_bot", input, tell: true };
  const ada = new ScriptedAgent({ turns: [[ask], [say("Bo's answer is here.")]] });
  const home = join(tempDir("engine-bot-files-"), "home");
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", ada],
      ["claude", new ScriptedAgent({ turns: [bo] })],
    ]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const peer = await owner(started.port);
  let n = 0;
  const command = async (kind: string, payload: Frame) => {
    const id = `c-${++n}`;
    peer.send({ t: "command", id, kind, payload });
    const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
    expect(result.ok, JSON.stringify(result.error)).toBe(true);
    return (result.made as string[])[0]!;
  };
  const bot = (name: string, agent: string) =>
    command("bot.create", { name, job: "Helps.", agent, permissions: "full" });
  const [adaId, boId] = [await bot("Ada", "codex"), await bot("Bo", "claude")];
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      [adaId, boId].every((id) =>
        (frame.bots as Frame[]).some((each) => each.id === id && each.status === "ready"),
      ),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  writeFileSync(join(home, "bots", boId, "report.txt"), "The result");
  const taskId = await command("task.create", { botId: adaId, title: "Launch" });
  await command("message.send", { taskId, text: "Ask Bo for the report." });
  const shown = async (id: string) => {
    peer.send({ t: "follow", stream: "task", taskId: id });
    const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === id);
    peer.send({ t: "unfollow", stream: "task", taskId: id });
    return frame;
  };
  const quiet = async (id: string): Promise<Frame> => {
    for (;;) {
      const now = await shown(id);
      const turns = now.turns as Frame[];
      if (turns.length > 0 && turns.every(({ status }) => status === "finished")) return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const first = await quiet(taskId);
  const helper = String((first.items as Frame[])[0]!.startedTaskId);
  const there = await quiet(helper);
  // A reply that comes back is sent in the write that ends Bo's run.
  const after = await quiet(taskId);
  const said = (after.messages as Frame[]).filter(({ role }) => role === "bot");
  return {
    sentThere: (there.messages as Frame[]).flatMap(({ file }) =>
      file ? [(file as Frame).name] : [],
    ),
    told: said.map(({ text }) => text).join("\n"),
    given: ada.prompts.slice(1).join("\n"),
  };
}

it("#9425: a bot that waits is given the words of the bot it asked", async () => {
  const { told } = await asked(true, [say("All done.")]);
  expect(told).toContain("All done.");
});

it("#9425: words come back to a bot that didn't wait", async () => {
  const { given } = await asked(false, [say("All done.")]);
  expect(given).toContain("All done.");
});

it("#9425: a bot that waits isn't told there was no reply when the other bot answered with a file", async () => {
  const { told, sentThere } = await asked(true, [sends]);
  expect(sentThere).toEqual(["report.txt"]);
  expect(told).toContain("Files handed over: report.txt");
  expect(told).not.toContain("without a reply");
});

it("#9425: a file that is the whole answer comes back to a bot that didn't wait", async () => {
  const { given, sentThere } = await asked(false, [sends]);
  expect(sentThere).toEqual(["report.txt"]);
  expect(given).toContain("report.txt");
});

it("#9425: a bot is told of the file that came with the words of the bot it asked", async () => {
  const { told, sentThere } = await asked(true, [sends, say("Here it is.")]);
  expect(sentThere).toEqual(["report.txt"]);
  expect(told).toContain("Here it is.");
  expect(told).toContain("report.txt");
});

it("#9425: a long answer cut beside its files still says that it is cut, and names each file once", () => {
  const answer = (text: string, name?: string) =>
    ({ text, file: name === undefined ? null : { name } }) as Message;
  const messages = [answer("word ".repeat(3000)), answer("", "a.csv"), answer("", "a.csv")];
  const given = replyGiven(messages, 8000);
  expect(given).toMatch(/word…\n\nFiles handed over: a\.csv$/);
  expect(isCutReply(given)).toBe(true);
  const broken = replyGiven([...messages, answer("", "b\nc.csv")], 8000);
  expect(broken).toMatch(/: a\.csv, b c\.csv$/);
  expect(isCutReply(broken)).toBe(true);
  expect(isCutReply(replyGiven([answer("Short.", "a.csv")], 8000))).toBe(false);
});
