// The live picture of the Mac is written nowhere (#7267): a whole engine and the app's client, whose
// stand-in capture gives pictures with a mark in them, through watching, control, Stop, a capture
// that fails and the engine's close. What macOS does with memory is not looked at.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ScriptStep } from "@clawtrate/agents";
import { bot, engine, peer, stamp, until } from "./engine.ts";

/** What every picture carries, as it is sent and as its bytes are. */
const MARK = Buffer.from("the-mark-in-every-live-picture");
const MARKS = [MARK.toString("base64"), MARK.toString("latin1")];

/** The files under `folder` that hold the mark. */
const marked = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .filter((path) => {
      const held = readFileSync(path, "latin1");
      return MARKS.some((mark) => held.includes(mark));
    });

it("#7267: a live picture of the Mac is in no file, no log line and not in the app's state", async () => {
  const lines: string[] = [];
  let fails = false;
  let shown = 0;
  const act = (id: string, input: Record<string, unknown>): ScriptStep => ({
    ...{ type: "tool", id, tool: "computer" },
    input,
  });
  const { address, home, close } = await engine(
    [
      [
        act("look", { action: "screenshot" }),
        act("click", { action: "click", x: 10, y: 10 }),
        { type: "ask", id: "ask", kind: "question", prompt: "Which one?", options: [] },
      ],
    ],
    {
      log: (line) => void lines.push(line),
      computerHost: {
        async perform(action) {
          // The bot's own screenshot is not the live picture: it goes to its agent program.
          return action.action === "screenshot"
            ? { status: "picture", width: 100, height: 100, png: "bots-own" }
            : { status: "sent" };
        },
        close() {},
        async preview() {
          if (fails) {
            fails = false;
            throw new Error("The capture ended.");
          }
          shown += 1;
          return { status: "frame", jpeg: MARKS[0]! };
        },
      },
    },
  );
  const me = await peer(address);
  const botId = await bot(me);
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
  const row = () => me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
  await until(me.client, () => row()?.sawMac === true);

  const at = { ...stamp(me.client), hello: me.client.state.connection.hello };
  const look = async (full: boolean, mayFail = false) => {
    const request = me.apply({ type: "viewMac", key, full, stamp: at });
    const view = await (mayFail ? request.catch(() => undefined) : request);
    const state = JSON.stringify(me.client.state);
    expect(MARKS.some((mark) => state.includes(mark))).toBe(false);
    return view;
  };
  for (const full of [false, true])
    expect(await look(full)).toMatchObject({ jpeg: MARKS[0], turnId: expect.any(String) });
  await me.apply({ type: "controlMac", take: true, stamp: at });
  expect(await look(true)).toMatchObject({ control: true, jpeg: MARKS[0] });
  await me.apply({ type: "controlMac", take: false, stamp: at });
  fails = true;
  await look(false, true);
  expect(fails).toBe(false);
  expect(await look(false)).toMatchObject({ jpeg: MARKS[0] });
  expect(await me.apply({ type: "stopMac", key, stamp: stamp(me.client) })).toBe(true);
  const before = shown;
  await look(false, true);
  expect(shown).toBe(before);
  await close();

  expect(marked(home)).toEqual([]);
  expect(lines.some((line) => line.startsWith("computer.view"))).toBe(true);
  expect(lines.some((line) => MARKS.some((mark) => line.includes(mark)))).toBe(false);
  // The search finds a picture that was kept.
  const planted = MARKS.map((_, i) => join(home, `planted-${i}`));
  for (const [i, mark] of MARKS.entries()) writeFileSync(planted[i]!, mark, { flag: "wx" });
  expect(marked(home).sort()).toEqual(planted);
});
