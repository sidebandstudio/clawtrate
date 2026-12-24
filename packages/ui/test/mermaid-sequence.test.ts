// F-639: a sequence diagram written in Markdown is read and drawn by the app's own code, in a
// worker: what the parser takes and refuses, the layout's invariants, every bound, the deadline,
// and hostile sources giving text or the fall-back. The measure is a stand-in (seven pixels a
// character); the worker's is a canvas.
import {
  MAX_MERMAID_MESSAGES,
  MAX_MERMAID_NESTING,
  MAX_MERMAID_PARTICIPANTS,
  MAX_MERMAID_SOURCE_CHARS,
  MAX_MERMAID_SVG_CHARS,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficeWorker } from "../src/work/docx/worker.ts";
import { drawDiagram, kindOf, type DiagramAnswer } from "../src/work/mermaid/diagram.ts";
import { drawInWorker } from "../src/work/mermaid/MermaidBlock.tsx";
import {
  DiagramRefused,
  type Item,
  layoutSequence,
  parseSequence,
  type SequenceLayout,
} from "../src/work/mermaid/sequence.ts";
import { checkedColours, escapeText, FALLBACK_COLOURS } from "../src/work/mermaid/svg.ts";
import { MERMAID_WORDS } from "../src/work/mermaid/words.ts";

const measure = (text: string) => text.length * 7;
const refused = (source: string) => {
  try {
    parseSequence(source);
  } catch (error) {
    if (error instanceof DiagramRefused) return { why: error.why, line: error.line };
    throw error;
  }
  return null;
};

/** A checkout: a loop, an alternative with an else, a note, activations and autonumber. */
const CHECKOUT = `sequenceDiagram
    autonumber
    actor C as Customer
    participant S as Shop
    participant P as Payments
    C->>+S: Place order
    loop Every item
        S->>S: Check stock
    end
    S->>P: Charge card
    alt Card accepted
        P-->>S: Paid in full, the receipt sent by email
        S-->>C: Order confirmed
    else Card declined
        P--xS: Declined
        S-->>C: Try another card
    end
    Note over S,P: Receipts are kept<br/>for a year
    S-->>-C: Done`;

describe("a sequence diagram's source", () => {
  it("F-639: it takes participants and actors with aliases, every common arrow, activations, notes, blocks and numbers", () => {
    const sequence = parseSequence(CHECKOUT);
    expect(sequence.participants).toEqual([
      { id: "C", label: ["Customer"], actor: true },
      { id: "S", label: ["Shop"], actor: false },
      { id: "P", label: ["Payments"], actor: false },
    ]);
    const kinds = sequence.items.map((item) => item.kind);
    expect(kinds).toEqual(["message", "block", "message", "block", "note", "message"]);
    const first = sequence.items[0]!;
    expect(first.kind === "message" && first).toMatchObject({ number: 1, activate: true });
    const alt = sequence.items[3]!;
    expect(alt.kind === "block" && alt.sections.map((each) => each.label)).toEqual([
      ["Card accepted"],
      ["Card declined"],
    ]);
    const note = sequence.items[4]!;
    expect(note.kind === "note" && note).toMatchObject({
      side: "over",
      from: 1,
      to: 2,
      text: ["Receipts are kept", "for a year"],
    });
    // Each arrow, and a participant named only by a message.
    const arrows = parseSequence(
      [
        "sequenceDiagram",
        "A->B: a",
        "A-->B: b",
        "A->>B: c",
        "A-->>B: d",
        "A-xB: e",
        "A--xB: f",
        "A-)B: g",
        "A--)B: h",
        "A<<->>B: i",
        "A->>New: j",
      ].join("\n"),
    );
    expect(arrows.items.map((item) => (item.kind === "message" ? item.arrow : null))).toEqual([
      { dotted: false, head: "none", both: false },
      { dotted: true, head: "none", both: false },
      { dotted: false, head: "arrow", both: false },
      { dotted: true, head: "arrow", both: false },
      { dotted: false, head: "cross", both: false },
      { dotted: true, head: "cross", both: false },
      { dotted: false, head: "open", both: false },
      { dotted: true, head: "open", both: false },
      { dotted: false, head: "arrow", both: true },
      { dotted: false, head: "arrow", both: false },
    ]);
    expect(arrows.participants.map((each) => each.id)).toEqual(["A", "B", "New"]);
    // `opt`, `par` with `and`, a title, comments and explicit activations.
    const rest = parseSequence(
      "sequenceDiagram\n%% a comment\ntitle: Nightly backup\nopt Disk is full\nA->>B: warn\nend\npar North\nA->>B: one\nand South\nA->>C: two\nend\nactivate B\ndeactivate B",
    );
    expect(rest.title).toEqual(["Nightly backup"]);
    expect(rest.items.map((item) => item.kind)).toEqual([
      "block",
      "block",
      "activate",
      "deactivate",
    ]);
  });

  it("F-639: a semicolon ends a statement; `title` is a keyword only before a space or a colon", () => {
    const two = parseSequence("sequenceDiagram\nA->>B: Call; B-->>A: Reply");
    expect(two.items.map((item) => (item.kind === "message" ? item.text : null))).toEqual([
      ["Call"],
      ["Reply"],
    ]);
    const named = parseSequence("sequenceDiagram\nparticipant B\ntitleService->>B: Send");
    expect(named.title).toBeNull();
    expect(named.participants.map((each) => each.id)).toEqual(["B", "titleService"]);
    expect(parseSequence("sequenceDiagram\ntitle: Nightly backup\nA->>B: x").title).toEqual([
      "Nightly backup",
    ]);
  });

  it("F-639: a block or section keyword is one only where no name goes on past it, so `loop.job` and `else.job` are participants", () => {
    // Each keyword with a dotted name after it: one message between its two participants.
    for (const word of ["loop", "alt", "opt", "par", "else", "and"]) {
      const sequence = parseSequence(`sequenceDiagram\n${word}.job->>B: check`);
      expect(
        sequence.participants.map((each) => each.id),
        word,
      ).toEqual([`${word}.job`, "B"]);
      expect(sequence.items, word).toEqual([
        expect.objectContaining({ kind: "message", from: 0, to: 1, text: ["check"] }),
      ]);
    }
    // In capitals, or going on in a letter past ASCII, it is still a name.
    const other = parseSequence(
      "sequenceDiagram\nLoop.Job->>B: check\nELSE.job->>B: check\naltér->>B: check",
    );
    expect(other.participants.map((each) => each.id)).toEqual([
      "Loop.Job",
      "B",
      "ELSE.job",
      "altér",
    ]);
    expect(other.items.map((item) => item.kind)).toEqual(["message", "message", "message"]);
    // Inside the blocks they would have opened or divided: a message in that block's section.
    type Shape = [number, number] | string | { type: string; sections: unknown[] };
    const shape = (items: Item[]): Shape[] =>
      items.map((item) =>
        item.kind === "message"
          ? [item.from, item.to]
          : item.kind === "block"
            ? {
                type: item.type,
                sections: item.sections.map((each) => [each.label, ...shape(each.items)]),
              }
            : item.kind,
      );
    const inside = parseSequence(
      [
        "sequenceDiagram",
        "alt Backup due",
        "A->>else.job: start",
        "else.job->>B: check",
        "else Not due",
        "A->>A: wait",
        "end",
        "par North",
        "and.job->>B: one",
        "and South",
        "opt.job->>B: two",
        "end",
        "loop Every hour",
        "loop.job->>B: check",
        "end",
      ].join("\n"),
    );
    expect(inside.participants.map((each) => each.id)).toEqual([
      "A",
      "else.job",
      "B",
      "and.job",
      "opt.job",
      "loop.job",
    ]);
    expect(shape(inside.items)).toEqual([
      {
        type: "alt",
        sections: [
          [["Backup due"], [0, 1], [1, 2]],
          [["Not due"], [0, 0]],
        ],
      },
      {
        type: "par",
        sections: [
          [["North"], [3, 2]],
          [["South"], [4, 2]],
        ],
      },
      { type: "loop", sections: [[["Every hour"], [5, 2]]] },
    ]);
    // Before a space, a tab, a mark no name holds or nothing, each is still a keyword, nested too.
    const kept = parseSequence(
      "sequenceDiagram\nloop\tEvery minute\nalt\nA->>B: x\nelse\nA->>B: y\nend\nend\nopt(retry)\nA->>B: z\nend\npar\nA->>B: one\nand\nA->>C: two\nend",
    );
    expect(shape(kept.items)).toEqual([
      {
        type: "loop",
        sections: [
          [
            ["Every minute"],
            {
              type: "alt",
              sections: [
                [[""], [0, 1]],
                [[""], [0, 1]],
              ],
            },
          ],
        ],
      },
      { type: "opt", sections: [[["(retry)"], [0, 1]]] },
      {
        type: "par",
        sections: [
          [[""], [0, 1]],
          [[""], [0, 2]],
        ],
      },
    ]);
    // A keyword alone is a name after an arrow and in a declaration, and at a statement's start
    // still the keyword, as Mermaid reads it: there it opens a loop that never ends.
    const bare = parseSequence("sequenceDiagram\nparticipant alt\nA->>loop: hi\nloop.x->>else: ok");
    expect(bare.participants.map((each) => each.id)).toEqual([
      "alt",
      "A",
      "loop",
      "loop.x",
      "else",
    ]);
    expect(refused("sequenceDiagram\nparticipant loop\nloop->>B: check")).toEqual({
      why: "parse",
      line: 3,
    });
    // A dotted name that isn't a whole statement is refused at its own line.
    expect(refused("sequenceDiagram\nloop.\nA->>B: hi")).toEqual({ why: "parse", line: 2 });
    expect(refused("sequenceDiagram\nloop.job->>B check\nA->>B: hi")).toEqual({
      why: "parse",
      line: 2,
    });
    expect(refused("sequenceDiagram\nalt ok\nA->>B: hi\nelse.job\nend")).toEqual({
      why: "parse",
      line: 4,
    });
    // Each counts as a message, never as a block toward the nesting bound.
    const many = (count: number) =>
      ["sequenceDiagram", ...Array(count).fill("loop.job->>B: x")].join("\n");
    expect(refused(many(MAX_MERMAID_MESSAGES))).toBeNull();
    expect(refused(many(MAX_MERMAID_MESSAGES + 1))?.why).toBe("bound");
  });

  it("F-639: a block or section keyword is read in ASCII letters only, so `else` spelled with a long s is a participant and `ELSE` a section", () => {
    // `el`, U+017F LATIN SMALL LETTER LONG S, `e`: a name, kept as written.
    const longS = `el${String.fromCodePoint(0x17f)}e`;
    const message = (from: number, to: number, text: string) =>
      expect.objectContaining({ kind: "message", from, to, text: [text] });
    const top = parseSequence(`sequenceDiagram\n${longS}->>B: ping`);
    expect(top.participants.map((each) => each.id)).toEqual([longS, "B"]);
    expect(top.items).toEqual([message(0, 1, "ping")]);
    // Inside a loop: both messages in its one section, and no second section.
    const inLoop = parseSequence(
      `sequenceDiagram\nloop retry\nA->>B: ready\n${longS}->>B: ping\nend`,
    );
    expect(inLoop.participants.map((each) => each.id)).toEqual(["A", "B", longS]);
    expect(inLoop.items).toEqual([
      {
        kind: "block",
        type: "loop",
        sections: [{ label: ["retry"], items: [message(0, 1, "ready"), message(2, 1, "ping")] }],
      },
    ]);
    // Dotted, or where a section's label would follow, it is never a keyword either.
    const dotted = parseSequence(`sequenceDiagram\n${longS}.job->>B: ping`);
    expect(dotted.participants.map((each) => each.id)).toEqual([`${longS}.job`, "B"]);
    expect(dotted.items).toEqual([message(0, 1, "ping")]);
    expect(refused(`sequenceDiagram\nalt ok\nA->>B: x\n${longS} no\nend`)).toEqual({
      why: "parse",
      line: 4,
    });
    // In ASCII capitals or mixed case each is still a keyword, after a space, a tab, a mark or
    // nothing, with a real alternative nested in a loop.
    const caps = parseSequence(
      "sequenceDiagram\nLOOP retry\nAlt ok\nA->>B: x\nELSE no\nA->>B: y\neLsE\nA->>B: z\nEnd\nend\nPAR\tone\nA->>B: a\nAND two\nA->>B: b\nend\nOPT(late)\nA->>B: c\nend",
    );
    expect(caps.items).toEqual([
      {
        kind: "block",
        type: "loop",
        sections: [
          {
            label: ["retry"],
            items: [
              {
                kind: "block",
                type: "alt",
                sections: [
                  { label: ["ok"], items: [message(0, 1, "x")] },
                  { label: ["no"], items: [message(0, 1, "y")] },
                  { label: [""], items: [message(0, 1, "z")] },
                ],
              },
            ],
          },
        ],
      },
      {
        kind: "block",
        type: "par",
        sections: [
          { label: ["one"], items: [message(0, 1, "a")] },
          { label: ["two"], items: [message(0, 1, "b")] },
        ],
      },
      {
        kind: "block",
        type: "opt",
        sections: [{ label: ["(late)"], items: [message(0, 1, "c")] }],
      },
    ]);
  });

  it("F-639: a front matter block's title is the diagram's, as plain text; its other keys are never read", () => {
    const answer = drawDiagram(
      '---\ntitle: "Nightly <b>deploy</b>"\nconfig:\n  theme: forest\n---\nsequenceDiagram\nA->>B: hi',
      {},
      measure,
    );
    if (!answer.drawn) throw new Error("drawn");
    expect(answer.label).toBe("Sequence diagram: Nightly <b>deploy</b>");
    expect(answer.svg).toContain("Nightly &lt;b&gt;deploy&lt;/b&gt;");
    expect(answer.svg).not.toContain("forest");
  });

  it("#1580: a title inside another key of the front matter is not the diagram's", () => {
    const label = (front: string) => {
      const answer = drawDiagram(`---\n${front}\n---\nsequenceDiagram\nA->>B: hi`, {}, measure);
      return answer.drawn && answer.label;
    };
    expect(label("config:\n  title: Not this\ntitle: Nightly deploy")).toContain("Nightly deploy");
    expect(label("config:\n  title: Not this")).not.toContain("Not this");
  });

  it("#1582: a character written as its code is that character, and its semicolon ends no statement", () => {
    const messages = (source: string) =>
      parseSequence(`sequenceDiagram\n${source}`).items.map((each) =>
        each.kind === "message" ? each.text.join("|") : each.kind,
      );
    expect(messages("A->>B: wait#59; then #quot;go#quot;; B->>A: ok")).toEqual([
      'wait; then "go"',
      "ok",
    ]);
    // A `#` that starts no code is text, and the semicolon after it ends the statement.
    expect(messages("A->>B: see #7; B->>A: ok")).toEqual(["see #7", "ok"]);
    // Past the first 65,536 too; a code that is no character's stays as it is written.
    expect(messages("A->>B: ship #128640;")).toEqual(["ship \u{1F680}"]);
    expect(messages("A->>B: #55357; #9999999; #000;")).toEqual(["#55357; #9999999; #000;"]);
  });

  it("#1580: a message to itself with heads at both ends draws both", () => {
    const heads = (arrow: string) => {
      const answer = drawDiagram(`sequenceDiagram\nA${arrow}A: again`, {}, measure);
      return answer.drawn && answer.svg.match(/<polygon /g)?.length;
    };
    expect(heads("->>")).toBe(1);
    expect(heads("<<->>")).toBe(2);
  });

  it("#1580: a message to itself has its number's badge past the head at its start, and before its bend", () => {
    for (const [arrow, number, past] of [
      ["<<->>", 1, 9],
      ["<<->>", 999999, 9],
      ["->>", 999999, 0],
    ] as const) {
      const source = `sequenceDiagram\nautonumber ${number}\nA${arrow}A: again`;
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error("drawn");
      const [x, , bend] = /<polyline points="([\d.]+),([\d.]+) ([\d.]+),/
        .exec(answer.svg)!
        .slice(1)
        .map(Number);
      const badge = /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="18" rx="9"/.exec(
        answer.svg,
      )!;
      const [left, width] = [Number(badge[1]), Number(badge[2])];
      expect(left, `${arrow} ${number}`).toBeGreaterThan(x! + past);
      expect(left + width, `${arrow} ${number}`).toBeLessThan(bend!);
      expect(bend!).toBeLessThan(answer.width);
    }
  });

  it("#1582: a number's badge is at the end its message starts from, past the head there if it has one", () => {
    for (const [message, past] of [
      ["A->>B", 0],
      ["B->>A", 0],
      ["A<<->>B", 9],
      ["B<<->>A", 9],
    ] as const) {
      const source = `sequenceDiagram\nautonumber\nparticipant A\nparticipant B\n${message}: hi`;
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error("drawn");
      const { x1, x2 } = layoutSequence(parseSequence(source), measure).messages[0]!;
      const badge = /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="18" rx="9"/
        .exec(answer.svg)!
        .slice(1)
        .map(Number);
      const middle = badge[0]! + badge[1]! / 2;
      expect(Math.abs(middle - x1) - badge[1]! / 2, message).toBeGreaterThan(past);
      expect(Math.abs(middle - x1), message).toBeLessThan(Math.abs(middle - x2));
    }
  });

  it("#1580: a block's frame holds an activation written on its own line", () => {
    const layout = layoutSequence(
      parseSequence(
        "sequenceDiagram\nparticipant A\nparticipant B\nparticipant C\nloop Wait\nA->>B: ask\nactivate C\ndeactivate C\nend",
      ),
      measure,
    );
    const [frame] = layout.frames;
    expect(frame!.x + frame!.w).toBeGreaterThan(layout.activations[0]!.x + 10);
  });

  it("F-639: activations start on the arrow that starts them, and stacked past the bound are refused so no arrow turns around", () => {
    const started = layoutSequence(
      parseSequence("sequenceDiagram\nA->>+B: call\nB-->>-A: done"),
      measure,
    );
    expect(started.activations[0]!.top).toBe(started.messages[0]!.y);
    expect(started.activations[0]!.bottom).toBe(started.messages[1]!.y);
    const stacked = (count: number) =>
      [
        "sequenceDiagram",
        "participant A",
        "participant B",
        ...Array(count).fill("activate A"),
        "A->>B: x",
      ].join("\n");
    const deepest = layoutSequence(parseSequence(stacked(MAX_MERMAID_NESTING)), measure);
    expect(deepest.messages[0]!.x2).toBeGreaterThan(deepest.messages[0]!.x1);
    expect(refused(stacked(MAX_MERMAID_NESTING + 1))?.why).toBe("bound");
  });

  it("F-639: it refuses what it doesn't read, with the line it stopped at", () => {
    expect(refused("flowchart LR\nA-->B")).toEqual({ why: "parse", line: 1 });
    expect(refused("sequenceDiagram\nA->>B: hi\nrect rgb(0,0,0)\nend")).toEqual({
      why: "parse",
      line: 3,
    });
    expect(refused("sequenceDiagram\nA->>B: hi\nelse no")).toEqual({ why: "parse", line: 3 });
    expect(refused("sequenceDiagram\nloop x\nA->>B: hi\nand y\nend")).toEqual({
      why: "parse",
      line: 4,
    });
    expect(refused("sequenceDiagram\nA->>B: hi\nend")).toEqual({ why: "parse", line: 3 });
    expect(refused("sequenceDiagram\nloop x\nA->>B: hi")).toEqual({ why: "parse", line: 3 });
    expect(refused("sequenceDiagram\nNote right of A,B: two")).toEqual({ why: "parse", line: 2 });
    expect(refused("sequenceDiagram")).toEqual({ why: "parse", line: 1 });
  });

  it("F-639: its kind is its first statement, past a front matter block; a kind the app doesn't draw shows its source", () => {
    expect(kindOf("---\ntitle: x\n---\n\nsequenceDiagram\nA->>B: hi")).toBe("sequenceDiagram");
    expect(kindOf("%% notes\nflowchart TD\nA-->B")).toBe("flowchart");
    const front = drawDiagram("---\ntitle: x\n---\nsequenceDiagram\nA->>B: hi", {}, measure);
    expect(front.drawn).toBe(true);
    expect(drawDiagram("classDiagram\n  Registry <|-- Server", {}, measure)).toEqual({
      drawn: false,
      why: "kind",
      line: null,
    });
    expect(drawDiagram("sequenceDiagram\nA=>B: hi", {}, measure)).toEqual({
      drawn: false,
      why: "parse",
      line: 2,
    });
  });
});

describe("a sequence diagram's layout", () => {
  const layout = layoutSequence(parseSequence(CHECKOUT), measure);
  const top = (each: SequenceLayout["boxes"][number]) => each.y === layout.boxes[0]!.y;

  it("F-639: no two participants' boxes overlap, and every label fits between its lifelines", () => {
    const boxes = layout.boxes.filter(top);
    for (let at = 1; at < boxes.length; at += 1)
      expect(boxes[at]!.x).toBeGreaterThanOrEqual(boxes[at - 1]!.x + boxes[at - 1]!.w);
    for (const message of layout.messages.filter((each) => !each.self)) {
      const lo = Math.min(layout.lifelines[message.from]!.x, layout.lifelines[message.to]!.x);
      const hi = Math.max(layout.lifelines[message.from]!.x, layout.lifelines[message.to]!.x);
      expect(message.label.w).toBeLessThanOrEqual(hi - lo);
      expect(message.label.x - message.label.w / 2).toBeGreaterThanOrEqual(lo);
      expect(message.label.x + message.label.w / 2).toBeLessThanOrEqual(hi);
    }
  });

  it("F-639: every message runs between its own lifelines, in the order written, inside the picture", () => {
    let last = -Infinity;
    for (const message of layout.messages) {
      const from = layout.lifelines[message.from]!.x;
      const to = layout.lifelines[message.to]!.x;
      // At its lifeline, or at the side of an activation on it (ten pixels wide).
      expect(Math.abs(message.x1 - from)).toBeLessThanOrEqual(10);
      expect(Math.abs(message.x2 - to)).toBeLessThanOrEqual(10);
      expect(message.y).toBeGreaterThan(last);
      last = message.y;
      expect(message.y).toBeGreaterThan(layout.lifelines[message.from]!.top);
      expect(message.y).toBeLessThan(layout.lifelines[message.from]!.bottom);
      expect(Math.max(message.x1, message.x2, message.label.x)).toBeLessThan(layout.width);
    }
  });

  it("F-639: a block's frame holds its messages, a nested frame inside its parent, and its else below its first section", () => {
    const [loop, alt] = layout.frames;
    const inside = (frame: NonNullable<typeof loop>, x: number, y: number) =>
      x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h;
    // The loop holds the stock check, the alternative its four answers.
    expect(inside(loop!, layout.messages[1]!.x1, layout.messages[1]!.y)).toBe(true);
    for (const message of layout.messages.slice(3, 7)) {
      expect(inside(alt!, message.x1, message.y)).toBe(true);
      expect(inside(alt!, message.x2, message.y)).toBe(true);
    }
    expect(alt!.dividers).toHaveLength(1);
    expect(alt!.dividers[0]!.y).toBeGreaterThan(layout.messages[4]!.y);
    expect(alt!.dividers[0]!.y).toBeLessThan(layout.messages[5]!.y);
    // A block over one participant is still as wide as its tag and its label side by side.
    const narrow = layoutSequence(
      parseSequence("sequenceDiagram\nopt A health check that fails\nA->>A: roll back\nend"),
      measure,
    );
    const [only] = narrow.frames;
    expect(only!.w).toBeGreaterThanOrEqual(only!.tagW + measure("[A health check that fails]"));
    expect(only!.x + only!.w).toBeLessThanOrEqual(narrow.width);
    // Nested: an inner frame inside its outer one.
    const nested = layoutSequence(
      parseSequence("sequenceDiagram\nloop outer\nalt inner\nA->>B: x\nend\nend"),
      measure,
    );
    const [outer, inner] = nested.frames;
    expect(inner!.x).toBeGreaterThan(outer!.x);
    expect(inner!.x + inner!.w).toBeLessThan(outer!.x + outer!.w);
    expect(inner!.y).toBeGreaterThan(outer!.y);
    expect(inner!.y + inner!.h).toBeLessThan(outer!.y + outer!.h);
  });

  it("F-639: a block's label lies on the diagram's own ground, drawn after every lifeline and activation", () => {
    const source =
      "sequenceDiagram\nparticipant H as Home server\nH->>+H: Deploy\nopt Health check fails\nH->>H: Roll back\nend\nH-->>-H: Running";
    const answer = drawDiagram(source, FALLBACK_COLOURS, measure);
    if (!answer.drawn) throw new Error("drawn");
    const label = answer.svg.indexOf(">[Health check fails]<");
    expect(label).toBeGreaterThan(0);
    // Right before its text: a rect of the ground's colour, as wide as the label.
    const before = answer.svg.slice(0, answer.svg.lastIndexOf("<text", label));
    const ground =
      /<rect x="[^"]+" y="[^"]+" width="([^"]+)" height="[^"]+" fill="([^"]+)"\/>$/.exec(before);
    expect(ground?.[2]).toBe(FALLBACK_COLOURS.ground);
    expect(Number(ground?.[1])).toBeGreaterThanOrEqual(measure("[Health check fails]"));
    // Every lifeline and activation is drawn before it, so none strikes its text.
    const lastLifeline = answer.svg.lastIndexOf('stroke-dasharray="3 3"');
    const lastActivation = answer.svg.lastIndexOf('width="10"');
    expect(lastLifeline).toBeLessThan(label);
    expect(lastActivation).toBeLessThan(label);
  });

  it("F-639: the same diagram always gives the same picture", () => {
    const one = drawDiagram(CHECKOUT, FALLBACK_COLOURS, measure);
    const two = drawDiagram(CHECKOUT, FALLBACK_COLOURS, measure);
    expect(one.drawn).toBe(true);
    expect(one).toEqual(two);
  });
});

describe("everything a sequence diagram draws", () => {
  /** A stand-in that measures bold a little wider, as a canvas does. */
  const heavy = (text: string, bold?: boolean) => text.length * (bold ? 8 : 7);
  type Bounds = { lo: number; hi: number; top: number; bottom: number };
  /** Each thing drawn, as far as it reaches, with the frames it lies in. */
  function drawnOf(layout: SequenceLayout) {
    const out: Array<{ what: string; at: Bounds; within: number[] }> = [];
    if (layout.title)
      out.push({
        what: "title",
        at: {
          lo: layout.title.x - layout.title.w / 2,
          hi: layout.title.x + layout.title.w / 2,
          top: 0,
          bottom: layout.title.y,
        },
        within: [],
      });
    for (const box of layout.boxes)
      out.push({
        what: "box",
        at: { lo: box.x, hi: box.x + box.w, top: box.y, bottom: box.y + box.h },
        within: [],
      });
    for (const note of layout.notes)
      out.push({
        what: `note ${note.lines.join(" ")}`,
        at: { lo: note.x, hi: note.x + note.w, top: note.y, bottom: note.y + note.h },
        within: note.within,
      });
    for (const message of layout.messages) {
      const { label } = message;
      const lo = message.self
        ? message.x1
        : Math.min(message.x1, message.x2, label.x - label.w / 2);
      const hi = message.self
        ? Math.max(message.x1 + 34, label.x + label.w)
        : Math.max(message.x1, message.x2, label.x + label.w / 2);
      out.push({
        what: `message ${label.lines.join(" ")}`,
        at: { lo, hi, top: label.y - 14, bottom: message.y + (message.self ? 20 : 0) },
        within: message.within,
      });
      if (message.number !== null)
        out.push({
          what: "badge",
          at: {
            lo: lo - message.badgeW,
            hi: lo + message.badgeW,
            top: message.y - 9,
            bottom: message.y + 9,
          },
          within: message.within,
        });
    }
    layout.frames.forEach((frame, at) =>
      out.push({
        what: `frame ${at}`,
        at: { lo: frame.x, hi: frame.x + frame.w, top: frame.y, bottom: frame.y + frame.h },
        within: frame.within,
      }),
    );
    return out;
  }
  const cases: Record<string, string> = {
    checkout: CHECKOUT,
    "a title wider than the diagram":
      "sequenceDiagram\ntitle Nightly deploy across all production regions\nparticipant A\nA->>A: Check",
    "a note left of the first participant, in a loop":
      "sequenceDiagram\nloop Retry\nNote left of A: Wait until the registry is reachable\nA->>A: Poll\nend",
    "a long message to itself, in a loop":
      "sequenceDiagram\nloop Retry\nA->>A: Wait until the registry is reachable\nend",
    "long numbers": "sequenceDiagram\nautonumber 999999\nA->>B: Request\nB-->>A: Reply",
    "nested blocks around notes":
      "sequenceDiagram\nparticipant A\nparticipant B\npar North\nloop Every hour\nNote right of B: A long note to the right of B\nA->>B: x\nend\nand South\nB->>B: A long message to itself here\nend",
    "the sign-in":
      "sequenceDiagram\nactor P as Person\nparticipant A as App\nparticipant G as Gateway\nP->>A: Open the task\nA->>+G: Ask for the task\nloop Every 30 seconds\nA->>G: Keep the session alive\nend\nalt Signed in\nG-->>A: The task and its files\nelse Signed out\nG--xA: Sign in again\nA-->>P: Ask to sign in\nend\nG-->>-A: Done",
    "the deploy":
      "sequenceDiagram\nautonumber\nparticipant CI as Build server\nparticipant R as Registry\nparticipant H as Home server\nCI->>R: Push the image\nR-->>CI: Stored\nCI->>+H: Deploy the new image\nNote right of H: Old one kept<br/>for a rollback\nopt Health check fails\nH->>H: Roll back\nend\nH-->>-CI: Running",
  };

  for (const [name, source] of Object.entries(cases))
    it(`F-639: nothing drawn lies outside the picture, and every frame holds what it holds: ${name}`, () => {
      const layout = layoutSequence(parseSequence(source), heavy);
      const drawn = drawnOf(layout);
      for (const each of drawn) {
        expect(each.at.lo, each.what).toBeGreaterThanOrEqual(0);
        expect(each.at.hi, each.what).toBeLessThanOrEqual(layout.width);
        expect(each.at.top, each.what).toBeGreaterThanOrEqual(0);
        expect(each.at.bottom, each.what).toBeLessThanOrEqual(layout.height);
        for (const frame of each.within.map((at) => layout.frames[at]!)) {
          expect(each.at.lo, `${each.what} inside its frame`).toBeGreaterThanOrEqual(frame.x);
          expect(each.at.hi, `${each.what} inside its frame`).toBeLessThanOrEqual(
            frame.x + frame.w,
          );
        }
      }
    });

  it("F-639: a number's badge is as wide as its digits", () => {
    const layout = layoutSequence(
      parseSequence("sequenceDiagram\nautonumber 999999\nA->>B: Request"),
      heavy,
    );
    expect(layout.messages[0]!.badgeW).toBeGreaterThanOrEqual((heavy("999999") * 11) / 14 + 8);
  });
});

describe("a sequence diagram's bounds", () => {
  const many = (count: number, line: (at: number) => string) =>
    ["sequenceDiagram", ...Array.from({ length: count }, (_, at) => line(at))].join("\n");

  it("F-639: past its participants, its messages, its nesting or its length, a diagram shows its source", () => {
    expect(refused(many(MAX_MERMAID_PARTICIPANTS, (at) => `participant P${at}`))).toBeNull();
    expect(refused(many(MAX_MERMAID_PARTICIPANTS + 1, (at) => `participant P${at}`))?.why).toBe(
      "bound",
    );
    expect(refused(many(MAX_MERMAID_MESSAGES, () => "A->>B: x"))).toBeNull();
    expect(refused(many(MAX_MERMAID_MESSAGES + 1, () => "A->>B: x"))?.why).toBe("bound");
    expect(refused(many(MAX_MERMAID_MESSAGES + 1, () => "Note over A: x"))?.why).toBe("bound");
    const nest = (depth: number) =>
      [
        "sequenceDiagram",
        ...Array(depth).fill("loop x"),
        "A->>B: x",
        ...Array(depth).fill("end"),
      ].join("\n");
    expect(refused(nest(MAX_MERMAID_NESTING))).toBeNull();
    expect(refused(nest(MAX_MERMAID_NESTING + 1))?.why).toBe("bound");
    const long = `sequenceDiagram\nA->>B: ${"x".repeat(MAX_MERMAID_SOURCE_CHARS)}`;
    expect(drawDiagram(long, {}, measure)).toEqual({ drawn: false, why: "bound", line: null });
  });
});

describe("a hostile sequence diagram", () => {
  it("F-639: markup, an address or a style in a label is text in the picture, which holds only the app's own elements", () => {
    const source = [
      "sequenceDiagram",
      'participant A as <img src="https://elsewhere.example/x.png" onerror="alert(1)">',
      'A->>B: <script>alert(1)</script><a href="javascript:alert(1)">x</a>',
      'Note over A: <style>@import url("https://elsewhere.example/a.css")</style>',
      'A->>B: <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
    ].join("\n");
    const answer = drawDiagram(source, {}, measure);
    if (!answer.drawn) throw new Error("drawn");
    expect(answer.svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // Only the app's own elements, and none of them a link, a script, a style or an outside one.
    const elements = new Set([...answer.svg.matchAll(/<([a-zA-Z]+)/g)].map((match) => match[1]));
    expect([...elements].sort()).toEqual(
      ["circle", "line", "polygon", "polyline", "rect", "svg", "text", "title", "tspan"].filter(
        (name) => elements.has(name),
      ),
    );
    expect(answer.svg).not.toMatch(/<(script|style|a|image|foreignObject|use)\b/i);
    // Every attribute in every tag is one of the app's own: none is an address, a handler or a style.
    const names = new Set(
      [...answer.svg.matchAll(/<[a-zA-Z]+([^>]*)>/g)].flatMap((tag) =>
        [...tag[1]!.matchAll(/\s([a-zA-Z:-]+)="/g)].map((attr) => attr[1]),
      ),
    );
    const own = [
      "xmlns",
      "width",
      "height",
      "viewBox",
      "role",
      "x",
      "y",
      "x1",
      "y1",
      "x2",
      "y2",
      "cx",
      "cy",
      "r",
      "rx",
      "points",
      "fill",
      "stroke",
      "stroke-width",
      "stroke-dasharray",
      "font-family",
      "font-size",
      "font-weight",
      "text-anchor",
    ];
    expect([...names].filter((name) => !own.includes(name!))).toEqual([]);
    // No attribute value is an address or refers to anything: the only one is the SVG namespace.
    const values = [...answer.svg.matchAll(/<[a-zA-Z]+([^>]*)>/g)].flatMap((tag) =>
      [...tag[1]!.matchAll(/="([^"]*)"/g)].map((value) => value[1]!),
    );
    expect(values.filter((value) => /url\(|:|#/.test(value))).toEqual([
      "http://www.w3.org/2000/svg",
    ]);
    expect(answer.svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
  });

  it("F-639: control characters are dropped and a colour that isn't an rgb() value is the app's own", () => {
    expect(escapeText("a\u0000b\u0007c<")).toBe("abc&lt;");
    expect(
      checkedColours({ text: 'red" onload="x', line: "rgb(1, 2, 3)", box: "url(#x)" }),
    ).toMatchObject({
      text: FALLBACK_COLOURS.text,
      line: "rgb(1, 2, 3)",
      box: FALLBACK_COLOURS.box,
    });
  });
});

describe("a diagram drawn in a worker", () => {
  afterEach(() => vi.useRealTimers());

  /** A stand-in worker that answers `answer`, or never when it is undefined. */
  const standIn = (answer?: unknown) => {
    const worker: OfficeWorker<DiagramAnswer> & { ended: boolean } = {
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      ended: false,
      postMessage() {
        if (answer !== undefined)
          queueMicrotask(() =>
            worker.onmessage?.({ data: { ok: true, doc: answer } } as MessageEvent<{
              ok: boolean;
              doc?: DiagramAnswer;
            }>),
          );
      },
      terminate() {
        worker.ended = true;
      },
    };
    return worker;
  };

  it("#1580: four are drawn at once over the whole window; the next starts, with its whole time, as one ends", async () => {
    vi.useFakeTimers();
    const made: Array<OfficeWorker<DiagramAnswer>> = [];
    const make = () => {
      const worker: OfficeWorker<DiagramAnswer> = {
        onmessage: null,
        onmessageerror: null,
        onerror: null,
        postMessage: () => {},
        terminate: () => {},
      };
      made.push(worker);
      return worker;
    };
    const colours = JSON.stringify(FALLBACK_COLOURS);
    let wanted = true;
    const all = Array.from({ length: 6 }, (_, at) =>
      drawInWorker("sequenceDiagram\nA->>B: hi", colours, () => at !== 4 || wanted, make),
    );
    expect(made).toHaveLength(4);
    // One no longer wanted gives its turn on without a worker.
    wanted = false;
    await vi.advanceTimersByTimeAsync(2_000);
    made[0]!.onmessage!({ data: { ok: false } } as MessageEvent<{ ok: boolean }>);
    await vi.advanceTimersByTimeAsync(0);
    expect(made).toHaveLength(5);
    // The others pass their deadline; the last still has two seconds of its own.
    await vi.advanceTimersByTimeAsync(1_500);
    let settled = false;
    void all[5]!.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await all[5]).toEqual({ status: "refused", why: MERMAID_WORDS.why.deadline });
  });

  it("F-639: one that never answers is ended at its deadline, and the block shows its source and why", async () => {
    vi.useFakeTimers();
    const worker = standIn();
    const drawing = drawInWorker(
      "sequenceDiagram\nA->>B: hi",
      "{}",
      () => true,
      () => worker,
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await drawing).toEqual({ status: "refused", why: MERMAID_WORDS.why.deadline });
    expect(worker.ended).toBe(true);
  });

  it("F-639: a picture past the bound is refused on the page too; a refusal says which it was", async () => {
    const big = `<svg ${"x".repeat(MAX_MERMAID_SVG_CHARS)}`;
    expect(
      await drawInWorker(
        "s",
        "{}",
        () => true,
        () => standIn({ drawn: true, svg: big, width: 1, height: 1, label: "x" }),
      ),
    ).toEqual({ status: "refused", why: MERMAID_WORDS.why.bound });
    expect(
      await drawInWorker(
        "s",
        "{}",
        () => true,
        () => standIn({ drawn: true, svg: "<div>", width: 1, height: 1, label: "x" }),
      ),
    ).toEqual({ status: "refused", why: MERMAID_WORDS.why.bound });
    expect(
      await drawInWorker(
        "s",
        "{}",
        () => true,
        () => standIn({ drawn: false, why: "parse", line: 4 }),
      ),
    ).toEqual({ status: "refused", why: MERMAID_WORDS.why.parse(4) });
    const drawn = await drawInWorker(
      "s",
      "{}",
      () => true,
      () => standIn({ drawn: true, svg: "<svg x/>", width: 120, height: 80, label: "A diagram" }),
    );
    expect(drawn).toMatchObject({ status: "drawn", width: 120, label: "A diagram" });
    expect(drawn.status === "drawn" && drawn.url).toMatch(/^data:image\/svg\+xml;base64,/);
  });
});
