// What the chat's row says of a command a bot ran, with commands shown: what it reads by the bot's
// own words or by its file, and what it deletes, moves or writes over whatever the bot says of it. The
// same live, opened by another app and after the engine starts again.
import { join } from "node:path";
import type { ScriptStep } from "@clawtrate/agents";
import { callFromStep, lineOf, readableOf } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const SHEET = "xl/worksheets/sheet1.xml";
const READ = "Read the sheet in Delivery.xlsx";

/** Each command as its program gives it, and its row. `own`: the bot's folder. */
const COMMANDS = (own: string): [says: string, command: string, more?: object][] => [
  // Claude Code gives its own words, and not where the command starts.
  [READ, `unzip -p "${own}/Delivery.xlsx" ${SHEET} | head -c 400`, { description: READ }],
  [READ, `cd "${own}" && unzip -p Delivery.xlsx ${SHEET}`, { description: READ }],
  ["Ran unzip Delivery.xlsx", `unzip -p "${own}/Delivery.xlsx" ${SHEET}`],
  // Two files of one name are told apart, whatever the bot calls them.
  [`${READ} north/Delivery.xlsx`, `unzip -p ${own}/north/Delivery.xlsx`, { description: READ }],
  [`${READ} south/Delivery.xlsx`, `unzip -p ${own}/south/Delivery.xlsx`, { description: READ }],
  ["Ran unzip north/Delivery.xlsx", `unzip -p ${own}/north/Delivery.xlsx`],
  // Outside the bot's folder, or where that isn't known, its words don't stand for the command.
  ["Ran unzip /srv/old/Delivery.xlsx", "unzip -p /srv/old/Delivery.xlsx", { description: READ }],
  ["Ran unzip Delivery.xlsx", "unzip -p Delivery.xlsx", { description: READ }],
  ["Ran cat ../fern-old/list.md", "cat ../fern-old/list.md", { description: "Read the list" }],
  // Codex gives where it starts, and its shell around it.
  ["Ran cat list.md", "/bin/zsh -lc 'cat list.md'", { cwd: own }],
  ["Ran cat /srv/old/list.md", "/bin/zsh -lc 'cat list.md'", { cwd: "/srv/old" }],
  // What it changes comes first, over a change of folder, a read and words that sound safe.
  [
    "Ran: Delete drafts, and everything inside if it's a folder",
    `cd "${own}" && rm -r drafts`,
    { description: "Read the drafts" },
  ],
  ["Ran: Delete north/list.md", `rm ${own}/north/list.md`, { description: "Read the list" }],
  [
    "Ran: Delete south/list.md",
    `cd "${own}/south" && rm list.md`,
    { description: "Read the list" },
  ],
  ["Ran: Delete /srv/old/list.md", "cd /srv/old && rm list.md", { description: "Read the list" }],
  [
    "Ran: Move list.md to old.md, replacing any file with the same name",
    `cat ${own}/list.md && mv ${own}/list.md ${own}/old.md`,
    { description: "Read the list" },
  ],
  [
    "Ran: Write out.xml, replacing it if it exists, and run more commands",
    `unzip -p ${own}/Delivery.xlsx ${SHEET} > out.xml`,
    { description: READ },
  ],
  [
    `Ran: Delete files cat ${own}/list.md; rm "$OLD"`,
    `cat ${own}/list.md; rm "$OLD"`,
    { description: "Read the list" },
  ],
  // One that isn't known to do either stays as it is written.
  ["Ran python3 tidy.py", "python3 tidy.py", { description: "Read the list" }],
];

const rows = (me: Peer, key: string) => {
  const run = me.client.state.transcripts[key]!.runs.at(-1)!;
  return run.steps
    .filter((step) => step.kind === "tool")
    .map((step) => {
      const call = callFromStep(step, run);
      const line = lineOf(call);
      const says = [line.verb, line.object, line.detail].filter(Boolean).join(" ");
      return { says, line, details: readableOf(call).rows };
    });
};

async function opened(address: string, key: string) {
  const me = await peer(address);
  await until(me.client, (state) => Object.keys(state.tasksByBot).length > 0);
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.runs.at(-1)?.state === "completed");
  return me;
}

it("#6643: a command's row says what it reads or changes, live, opened again and after a restart, with the whole command in its details", async () => {
  const turns: ScriptStep[][] = [];
  const first = await engine(turns);
  const me = await peer(first.address);
  const botId = await bot(me, "Fern");
  const commands = COMMANDS(join(first.home, "bots", botId));
  turns.push([
    ...commands.flatMap(([, command, more], at): ScriptStep[] => {
      const work = { type: "work", id: `c${at}`, kind: "command", title: command } as const;
      // Its input comes with its first event alone.
      const done = { ...work, status: "completed", detail: "ok" } as const;
      return [{ ...work, input: { command, ...more }, status: "running" }, done];
    }),
    // From before the engine kept what the program gave.
    {
      ...{ type: "work", id: "old", kind: "command", status: "completed", detail: "ok" },
      title: `unzip -p /srv/old/Delivery.xlsx ${SHEET}`,
    },
    { type: "say", pieces: ["Done."] },
  ]);
  const { key } = await me.apply({ type: "newTask", botId, label: null });
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "Go", mode: "auto", attachmentIds: [] });
  await until(me.client, (state) => state.transcripts[key]?.runs.at(-1)?.state === "completed");

  const expected = [...commands.map(([says]) => says), "Ran unzip /srv/old/Delivery.xlsx"];
  const live = rows(me, key);
  expect(live.map(({ says }) => says)).toEqual(expected);
  // The last one shows whole on its row, so its details don't say it again.
  for (const [at, [, command]] of commands.slice(0, -1).entries())
    expect(live[at]!.details).toContainEqual({ label: "Command", value: command, mono: true });

  const again = await opened(first.address, key);
  expect(rows(again, key)).toEqual(live);
  await first.close();
  const second = await engine([], { home: first.home });
  expect(rows(await opened(second.address, key), key)).toEqual(live);
});
