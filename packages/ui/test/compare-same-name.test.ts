// The files offered in "Compare with…" when several share a name, a size and a minute (#6555): each
// choice reads differently before it is pressed, and pressing it compares that copy, on its own side
// after Swap too. The files are stand-ins, read through the real reader.
import { initialState, type ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { exactDate, stampTime } from "../src/format.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import { ReaderCompare } from "../src/work/ReaderCompare.tsx";
import type { Handed } from "../src/work/reader-steps.ts";
import { act, byClass, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const AT = new Date(2026, 10, 12, 9, 30, 10).getTime();
const NAME = "notes.md";
const shown = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };

/** A copy whose text names it. Every copy has the same number of bytes. */
type Copy = { id: string; sentAt: number | null; name?: string };
const textOfCopy = (id: string, name: string) =>
  name.endsWith(".csv") ? `SKU,Note\nA,copy-${id}\n` : `copy-${id}\n`;
const handed = ({ id, sentAt, name = NAME }: Copy): Handed => ({
  file: {
    artifactId: id,
    messageId: `message-${id}`,
    name,
    mimeType: name.endsWith(".csv") ? "text/csv" : "text/plain",
    sizeBytes: textOfCopy(id, name).length,
  },
  sentAt,
});

/** The picker over the open file, with `others` in the order the conversation has them. */
async function picker(open: Copy, others: Copy[]) {
  const names = new Map(others.map(({ id, name = NAME }) => [id, name]));
  const read: string[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string; artifactId: string }) => {
      if (command.type !== "readChatFile") throw new Error(`not expected: ${command.type}`);
      read.push(command.artifactId);
      const data = Buffer.from(textOfCopy(command.artifactId, names.get(command.artifactId)!));
      return {
        ...{ status: "content", mimeType: null, bytes: data.length },
        transfer: { id: null, chunks: 1, data: data.toString("base64") },
      };
    },
  } as unknown as ClawtrateBridge;
  const { file, sentAt } = handed(open);
  const content = contentPhase(
    file,
    file.mimeType,
    new TextEncoder().encode(textOfCopy(open.id, file.name)),
  );
  if (content.status !== "content") throw new Error(content.status);
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(ReaderCompare, {
        ...{ bridge, content, others: others.map(handed), rootRef: { current: null } },
        ...{ onClose: () => {} },
        request: { taskKey: "task", file, sentAt, shown, openedOn: shown, rowId: "row", nonce: 1 },
      }),
    );
  });
  /** Each choice as a screen reader says it: the button has no other name than its words. */
  const choices = () =>
    byClass(tree.root, "compare-choice").map((button) => {
      expect(button.props["aria-label"]).toBeUndefined();
      return ["compare-choice-name", "compare-choice-facts"]
        .map((part) => textOf(byClass(button, part)[0]!))
        .join(" ");
    });
  const press = (node: { props: Record<string, unknown> }) =>
    act(async () => {
      (node.props.onClick as () => void)();
      for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
    });
  return {
    ...{ read, choices },
    choose: async (words: string) => {
      const at = choices().indexOf(words);
      expect(at, `${words} in ${choices().join(" | ")}`).toBeGreaterThanOrEqual(0);
      await press(byClass(tree.root, "compare-choice")[at]!);
    },
    swap: () =>
      press(tree.root.findAll((node) => node.type === "button" && textOf(node) === "Swap")[0]!),
    sides: () =>
      byClass(tree.root, "compare-sides")[0]!
        .findAll((n) => n.type === "p")
        .map(textOf),
    /** The changed lines, by the side they are on. */
    lines: () =>
      Object.fromEntries(
        ["del", "add"].map((kind) => [
          kind,
          byClass(tree.root, "diff-line")
            .filter((line) => line.props["data-kind"] === kind)
            .map((line) => textOf(byClass(line, "lc")[0]!).replace(/^Only in the \w+ file: /, ""))
            .join(),
        ]),
      ),
  };
}

const SIZE = `${textOfCopy("a", NAME).length} B`;

describe("#6555: files with the same name, size and minute in Compare with…", () => {
  const open: Copy = { id: "o", sentAt: AT };

  it("#6555: copies sent seconds apart show and say their seconds, and each opens its own copy", async () => {
    const copies = [
      { id: "a", sentAt: AT + 5_000 },
      { id: "b", sentAt: AT + 20_000 },
      { id: "c", sentAt: AT + 40_000 },
    ];
    const words = (copy: Copy) => `${NAME} ${exactDate(copy.sentAt)} · ${SIZE}`;
    const [a, b, c] = copies as [Copy, Copy, Copy];
    expect((await picker(open, copies)).choices()).toEqual([words(c), words(b), words(a)]);
    for (const copy of copies) {
      const compare = await picker(open, copies);
      await compare.choose(words(copy));
      expect(compare.read).toEqual([copy.id]);
      const minus = `${NAME}, sent ${exactDate(open.sentAt)}`;
      const plus = `${NAME}, sent ${exactDate(copy.sentAt)}`;
      expect(compare.sides()).toEqual([`− ${minus}`, `+ ${plus}`]);
      expect(compare.lines()).toEqual({ del: "copy-o", add: `copy-${copy.id}` });
      await compare.swap();
      expect(compare.sides()).toEqual([`− ${plus}`, `+ ${minus}`]);
      expect(compare.lines()).toEqual({ del: `copy-${copy.id}`, add: "copy-o" });
    }
  });

  it("#6555: copies sent in one second, or with no time, show and say their place, and each opens its own copy", async () => {
    for (const sentAt of [AT, null]) {
      const copies = ["a", "b", "c"].map((id) => ({ id, sentAt }));
      const facts = sentAt === null ? SIZE : `${exactDate(sentAt)} · ${SIZE}`;
      const words = copies.map((_, at) => `${NAME} · ${at + 1} of 3 ${facts}`);
      expect((await picker({ id: "o", sentAt }, copies)).choices()).toEqual(words);
      for (const [at, copy] of copies.entries()) {
        const compare = await picker({ id: "o", sentAt }, copies);
        await compare.choose(words[at]!);
        expect(compare.read).toEqual([copy.id]);
        // The headings stay as they are: the place is the picker's own.
        const file = sentAt === null ? NAME : `${NAME}, sent ${exactDate(sentAt)}`;
        expect(compare.sides()).toEqual([`− ${file} · Chosen file`, `+ ${file} · Open file`]);
        expect(compare.lines()).toEqual({ del: `copy-${copy.id}`, add: "copy-o" });
        await compare.swap();
        expect(compare.sides()).toEqual([`− ${file} · Open file`, `+ ${file} · Chosen file`]);
        expect(compare.lines()).toEqual({ del: "copy-o", add: `copy-${copy.id}` });
      }
    }
  });

  it("#6555: only choices that read the same change, and only the ones in the same second are counted", async () => {
    const { choices } = await picker(open, [
      { id: "a", sentAt: AT },
      { id: "b", sentAt: AT },
      { id: "c", sentAt: AT + 20_000 },
      { id: "d", sentAt: AT - 3_600_000 },
      { id: "e", sentAt: AT, name: "list.md" },
      // Drawn the same, stored in another form: they are in different groups of the list.
      { id: "f", sentAt: AT, name: "caf\u00e9.md" },
      { id: "g", sentAt: AT, name: "cafe\u0301.md" },
    ]);
    const second = exactDate(AT);
    expect(choices()).toEqual([
      `${NAME} ${exactDate(AT + 20_000)} · ${SIZE}`,
      `${NAME} · 1 of 2 ${second} · ${SIZE}`,
      `${NAME} · 2 of 2 ${second} · ${SIZE}`,
      `${NAME} ${stampTime(AT - 3_600_000)} · ${SIZE}`,
      `list.md ${stampTime(AT)} · ${SIZE}`,
      `caf\u00e9.md · 1 of 2 ${second} · ${SIZE}`,
      `cafe\u0301.md · 2 of 2 ${second} · ${SIZE}`,
    ]);
  });

  it("#6555: tables of one name keep the place they already had, in the choice and in the heading", async () => {
    const name = "stock.csv";
    const copies = ["a", "b", "c"].map((id) => ({ id, name, sentAt: AT }));
    const compare = await picker({ ...open, name }, copies);
    const size = `${textOfCopy("a", name).length} B`;
    const words = copies.map((_, at) => `${name} · ${at + 1} of 3 ${stampTime(AT)} · ${size}`);
    expect(compare.choices()).toEqual(words);
    await compare.choose(words[1]!);
    expect(compare.read).toEqual(["b"]);
    expect(compare.sides()).toEqual([
      `− ${name} · 2 of 3, sent ${stampTime(AT)}`,
      `+ ${name} · open file, sent ${stampTime(AT)}`,
    ]);
  });
});
