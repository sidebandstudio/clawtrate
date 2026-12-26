// How the Simulator checks read a chat longer than the screen from the trees Maestro keeps between
// a flow's drags (#4821), with a stand-in for Maestro that writes trees where and as it does.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChoiceRows, dragUntil, savedLayouts } from "../simulator/drag-reads.ts";
import { parseLayout, type LayoutMap, type Step } from "../simulator/harness.ts";

let output: string;
beforeEach(() => {
  output = mkdtempSync(join(tmpdir(), "clawtrate-drag-reads-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(output, { recursive: true, force: true });
});

type Row = { id: string; text: string; y: number; height: number };
const node = (id: string, text: string, y1: number, y2: number) => ({
  attributes: {
    accessibilityText: text,
    "resource-id": id,
    bounds: `[16,${y1}][386,${y2}]`,
    enabled: "true",
    focused: "false",
    selected: "false",
    checked: "false",
  },
  children: [],
});

/** A question whose choices are each `height` points tall, then Own answer, `own` tall. */
const question = (height: number, own = 44): Row[] => [
  { id: "question-title", text: "Which days?", y: 0, height: 40 },
  ...[..."ABCDE"].map((letter, index) => ({
    id: `question-option-${letter}`,
    text: `${letter}, choice ${index + 1}`,
    y: 40 + index * height,
    height,
  })),
  { id: "question-own", text: "Own answer", y: 40 + 5 * height, height: own },
];

/** A chat of `rows` that shows between 100 and 400, and Maestro dragging it. */
class Chat {
  offset = 0;
  bottom = 400;
  flows = 0;
  drags = 0;
  readonly rows: Row[];
  /** What happens as the nth drag ends, before its tree is kept. */
  after: (nth: number) => void = () => {};
  /** The drags whose tree Maestro doesn't keep. */
  readonly lost = new Set<number>();

  constructor(rows: Row[]) {
    this.rows = rows;
  }

  tree() {
    const rows = this.rows.map(({ id, text, y, height }) =>
      node(id, text, 100 + y - this.offset, 100 + y + height - this.offset),
    );
    const composer = node("composer", "", this.bottom, 450);
    return JSON.stringify({
      attributes: { bounds: "[0,0][0,0]", enabled: "false" },
      children: [{ ...node("transcript", "Conversation", 100, 800), children: rows }, composer],
      enabled: false,
    });
  }

  layout(): LayoutMap {
    return parseLayout(this.tree()).boxes;
  }

  readonly run = async (name: string, commands: Step[]) => {
    this.flows += 1;
    const folder = join(output, name, ".maestro/tests/2026-12-23_053635/flow/screen-hierarchy");
    mkdirSync(folder, { recursive: true });
    for (const [index, command] of commands.entries()) {
      const { swipe, extendedWaitUntil: look } = command as {
        swipe?: { start: string; end: string };
        extendedWaitUntil?: { visible: { id: string } };
      };
      const y = (point: string) => Number(point.split(", ")[1]);
      if (swipe) {
        this.drags += 1;
        const last = this.rows.at(-1)!;
        const end = last.y + last.height - 100;
        const to = this.offset + y(swipe.start) - y(swipe.end);
        this.offset = Math.max(0, Math.min(end, to));
        this.after(this.drags);
      }
      if (!look || this.lost.has(this.drags)) continue;
      // Maestro counts the step that sets a flow up, and pads the number to three.
      const step = String(index + 2).padStart(3, "0");
      const file = `step-${step}-assertCondition-${look.visible.id}.json`;
      writeFileSync(join(folder, file), this.tree());
    }
    return "";
  };
}

const shown = (at: LayoutMap) => ({
  x: 201,
  top: at.get("transcript")![0]!.y1,
  bottom: at.get("composer")![0]!.y1,
});

async function read(chat: Chat, most = 60, perFlow = 8) {
  const rows = new ChoiceRows("read", "ABCDE");
  /** Each layout the read looked at, in order. */
  const looked: LayoutMap[] = [];
  const end = await dragUntil(
    "read",
    {
      start: chat.layout(),
      toward: "below",
      most,
      perFlow,
      shown,
      done: (at) => {
        looked.push(at);
        rows.add(at, shown(at));
        return rows.ownAnswer;
      },
    },
    { run: chat.run, output },
  );
  return { end, rows, looked };
}
const words = ["A, choice 1", "B, choice 2", "C, choice 3", "D, choice 4", "E, choice 5"];

it("#4821: choices taller than the screen are read whole, several drags to one flow", async () => {
  const chat = new Chat(question(900));
  const { end, rows } = await read(chat);
  expect(rows.whole()).toEqual(words);
  // 4,284 points past the first 300, at 225 to a drag, take 20: the third flow makes eight too.
  expect(chat.drags).toBe(24);
  expect(chat.flows).toBe(3);
  // Where the chat stands, for the next drags to start from.
  expect(end).toEqual(chat.layout());
});

it("#3824: Own answer that no one layout shows whole is read in parts", async () => {
  // 158 of the 300 points that show, at 225 to a drag: by where the drags leave it, some layout has
  // it whole or none does. These heights leave it at every fifth point.
  for (let height = 600; height < 915; height += 7) {
    const chat = new Chat(question(height, 158));
    // Something follows it, so the chat goes on past it.
    chat.rows.push({ id: "running", text: "Working", y: 198 + 5 * height, height: 600 });
    const { end, rows, looked } = await read(chat);
    expect(rows.whole(), `${height}`).toEqual(words);
    expect(end, `${height}`).toEqual(chat.layout());
    const own = looked.map((at) => at.get("question-own")![0]!);
    expect(own.at(-1)!.y2, `${height}`).toBeLessThanOrEqual(401);
  }
});

it("#3824: Own answer whose foot never shows doesn't end the read", async () => {
  const chat = new Chat(question(60, 158));
  chat.after = () => (chat.offset = Math.min(chat.offset, 150));
  const { end, rows } = await read(chat, 8);
  expect(end).toBeNull();
  expect(rows.ownAnswer).toBe(false);
});

it("#4821: drags past the end change nothing that was read", async () => {
  const chat = new Chat(question(60));
  const { end, rows } = await read(chat);
  expect(rows.whole()).toEqual(words);
  expect(chat.flows).toBe(1);
  expect(chat.drags).toBe(8);
  expect(end).toEqual(chat.layout());
});

it("#4821: a part of a choice that went by unread fails the read", async () => {
  const chat = new Chat(question(900));
  chat.after = (nth) => {
    if (nth === 2) chat.offset += 250;
  };
  await expect(read(chat)).rejects.toThrow("read: skipped part of A");
});

it("#4821: a choice that never shows, or whose foot is covered, has no words", async () => {
  const short = new Chat(question(60));
  short.rows.splice(3, 1);
  expect((await read(short)).rows.whole()).toEqual([words[0], words[1], null, words[3], words[4]]);

  // Own answer stands over the last choice's foot, and nothing comes after it.
  const covered = new Chat(question(900));
  covered.rows.at(-1)!.y -= 600;
  expect((await read(covered)).rows.whole()).toEqual([...words.slice(0, 4), null]);
});

it("#4821: a drag whose tree is missing or there twice fails the read", async () => {
  const chat = new Chat(question(900));
  chat.lost.add(3);
  await expect(read(chat)).rejects.toThrow("Maestro kept 0 trees after drag 3 of 8, not one");

  const twice = new Chat(question(900));
  await twice.run("again", [{ extendedWaitUntil: { visible: { id: "after-drag-1" } } }]);
  const folder = join(output, "again");
  expect(savedLayouts(folder, 1)).toEqual([twice.layout()]);
  const other = join(folder, ".maestro/tests/2026-12-23_060000/flow/screen-hierarchy");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "step-004-assertCondition-after-drag-1.json"), twice.tree());
  expect(() => savedLayouts(folder, 1)).toThrow("Maestro kept 2 trees after drag 1 of 1");
});

it("#4821: a drag that no longer fits what shows of the chat fails the read", async () => {
  const chat = new Chat(question(900));
  chat.after = (nth) => {
    if (nth === 2) chat.bottom = 300;
  };
  await expect(read(chat)).rejects.toThrow("read-0: drag 3 didn't fit what showed of the chat");
});

it("#4821: a flow's drags after the end are not read, and each still has to fit", async () => {
  // Own answer shows after the first of eight drags.
  const chat = new Chat(question(60));
  const { looked } = await read(chat);
  expect(chat.drags).toBe(8);
  expect(looked).toHaveLength(2);
  expect(looked.at(-1)!.get("question-own")![0]!.y2).toBeLessThanOrEqual(400);

  // The composer grows after the second: the third starts below what shows.
  const grown = new Chat(question(60));
  grown.after = (nth) => {
    if (nth === 2) grown.bottom = 300;
  };
  await expect(read(grown)).rejects.toThrow("read-0: drag 3 didn't fit what showed of the chat");
  expect(grown.drags).toBe(8);
});

it("#4821: an end not reached stops at the most drags allowed", async () => {
  const chat = new Chat(question(900));
  const { end, rows } = await read(chat, 10);
  expect(end).toBeNull();
  expect(chat.drags).toBe(10);
  expect(rows.letters).toBe("ABC");
});
