// F-639: a flowchart written in Markdown is read and laid out by the app's own code, in a worker.
// Covered here: what the parser takes and refuses; the layout's invariants over charts a person
// writes (no edge through a box, no label on a label or a box, nothing outside the picture, every
// node inside its subgraphs); the gate that refuses a picture failing them; every bound; hostile
// labels; and the guards on the page: the worker's picture cap, the page's picture check, the
// source cap and the diagram count. The measure is a stand-in that makes bold wider, as a canvas
// does. The worker's own measure is a canvas.
import {
  MAX_MERMAID_DIAGRAMS,
  MAX_MERMAID_EDGES,
  MAX_MERMAID_NESTING,
  MAX_MERMAID_NODES,
  MAX_MERMAID_PICTURE_PX,
  MAX_MERMAID_READ_MS,
  MAX_MERMAID_SOURCE_CHARS,
  MAX_MERMAID_SVG_CHARS,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@clawtrate/core";
import type * as Flowcharts from "../src/work/mermaid/flowchart.ts";
import { numberDiagrams } from "../src/Markdown.tsx";
import type { OfficeWorker } from "../src/work/docx/worker.ts";
import { drawDiagram, type DiagramAnswer } from "../src/work/mermaid/diagram.ts";
import {
  layoutFlowchart,
  parseFlowchart,
  problemsOf,
  type Box,
  type FlowLayout,
} from "../src/work/mermaid/flowchart.ts";
import { drawInWorker, refusedEarly } from "../src/work/mermaid/MermaidBlock.tsx";
import { DiagramRefused } from "../src/work/mermaid/sequence.ts";
import { MERMAID_WORDS } from "../src/work/mermaid/words.ts";

const measure = (text: string, bold?: boolean) => text.length * (bold ? 8 : 7);
const refused = (source: string) => {
  try {
    parseFlowchart(source);
  } catch (error) {
    if (error instanceof DiagramRefused) return { why: error.why, line: error.line };
    throw error;
  }
  return null;
};

/** The three flowcharts the scenes show, as a bot writes them. */
const DECISION = `flowchart TD
    A[Disk almost full] --> B{Over 90%?}
    B -->|Yes| C[Rotate the logs]
    B -->|No| D[Wait an hour]
    C --> E([Done])
    D --> E`;
const PIPELINE = `flowchart LR
    subgraph Build
        S[Source] --> T[Tests] --> I[(Image)]
    end
    subgraph Deploy
        R[Registry] --> H[Server]
    end
    I --> R
    H -.->|ping| M((Monitor))`;
const WORKERS = `flowchart TD
    Q[Queue] --> W1[Worker 1] & W2[Worker 2]
    W1 --> D{Done?}
    W2 --> D
    D -->|No| Q
    D ==>|Yes| S[[Store result]]
    S --> N>Notify]
    S --- L[/Log/]
    N --x X{{Alert}}`;

/** A labelled edge inside a subgraph, its label wider than the boxes it joins. */
const LABEL_IN_FRAME =
  "flowchart TD\nsubgraph S [Build]\nA -->|Review the release before deployment| B\nend";
/** A subgraph's title of three lines. */
const TALL_TITLE = "flowchart TD\nsubgraph Workflow [Daily<br>Build<br>Check]\nA[Compile]\nend";
/** A diamond of five long lines. */
const LONG_LINES = Array(5)
  .fill("Check that all of the release assets were generated")
  .join("<br>");
const BIG_DIAMOND = `flowchart TD\nA{${LONG_LINES}}`;
/** Every shape that isn't a plain box, each with a long label of many lines. */
const SHAPES = [
  "flowchart TD",
  "A(Rounded box<br>with a long second line<br>and a third)",
  "B([A stadium whose first line is much the longest<br>a<br>b<br>c<br>d])",
  "C[[A subroutine<br>with lines]]",
  "D[(A drum<br>with a long line under the first)]",
  "E((A round one<br>of five lines<br>every one of<br>them as long<br>as the first))",
  "F{{A hexagon<br>with three lines<br>of text in it}}",
  "G[/Leaning forward<br>with a long second line/]",
  "H[\\Leaning back<br>with a long second line\\]",
  "I>A flag<br>with a long second line<br>and a third line too]",
  "J{Short<br>A diamond's much longer middle line<br>x}",
  "A --> B --> C --> D --> E",
  "F --> G --> H --> I --> J",
].join("\n");

describe("a flowchart's source", () => {
  it("F-639: it takes every common shape, by its brackets", () => {
    const chart = parseFlowchart(
      [
        "flowchart TD",
        "A[Box]",
        "B(Round)",
        "C([Stadium])",
        "D[[Subroutine]]",
        "E[(Drum)]",
        "F((Circle))",
        "G{Choice}",
        "H{{Hexagon}}",
        "I[/Lean/]",
        "J[\\Back\\]",
        "K>Flag]",
        "L",
      ].join("\n"),
    );
    expect(chart.nodes.map((each) => [each.id, each.shape, each.label.join(" ")])).toEqual([
      ["A", "rect", "Box"],
      ["B", "round", "Round"],
      ["C", "stadium", "Stadium"],
      ["D", "subroutine", "Subroutine"],
      ["E", "cylinder", "Drum"],
      ["F", "circle", "Circle"],
      ["G", "diamond", "Choice"],
      ["H", "hexagon", "Hexagon"],
      ["I", "lean", "Lean"],
      ["J", "lean", "Back"],
      ["K", "flag", "Flag"],
      ["L", "rect", "L"],
    ]);
  });

  it("F-639: it takes every common line and end, both ways too, and labels in either form", () => {
    const chart = parseFlowchart(
      [
        "graph",
        "A --> B",
        "A --- B",
        "A -.-> B",
        "A -.- B",
        "A ==> B",
        "A === B",
        "A --o B",
        "A --x B",
        "A <--> B",
        "A <-.-> B",
        "A <==> B",
        "A -->|Yes| B",
        "A -- No --> B",
        "A -. Maybe .-> B",
        "A == Sure ==> B",
      ].join("\n"),
    );
    expect(chart.direction).toBe("TB");
    expect(chart.edges.map(({ line, head, both }) => `${line} ${head} ${both}`)).toEqual([
      "solid arrow false",
      "solid none false",
      "dotted arrow false",
      "dotted none false",
      "thick arrow false",
      "thick none false",
      "solid circle false",
      "solid cross false",
      "solid arrow true",
      "dotted arrow true",
      "thick arrow true",
      "solid arrow false",
      "solid arrow false",
      "dotted arrow false",
      "thick arrow false",
    ]);
    expect(chart.edges.map((each) => each.label?.join(" ") ?? null).slice(10)).toEqual([
      null,
      "Yes",
      "No",
      "Maybe",
      "Sure",
    ]);
  });

  it("F-639: it takes circles and crosses at both ends too, and a name starting with o or x stays a name", () => {
    const chart = parseFlowchart(
      [
        "flowchart LR",
        "A o--o B",
        "A x--x B",
        "A o--o|Paired| B",
        "ops o--o xray",
        "ops --o oven",
        "xray --x exit",
        "o --> x",
        "x x--x o",
      ].join("\n"),
    );
    const names = (at: number) => chart.nodes[at]!.id;
    expect(
      chart.edges.map(
        (each) => `${names(each.from)} ${each.line} ${each.head} ${each.both} ${names(each.to)}`,
      ),
    ).toEqual([
      "A solid circle true B",
      "A solid cross true B",
      "A solid circle true B",
      "ops solid circle true xray",
      "ops solid circle false oven",
      "xray solid cross false exit",
      "o solid arrow false x",
      "x solid cross true o",
    ]);
    expect(chart.edges[2]!.label).toEqual(["Paired"]);
    expect(chart.nodes.map((each) => each.id)).toEqual([
      "A",
      "B",
      "ops",
      "xray",
      "oven",
      "exit",
      "o",
      "x",
    ]);
    // Ends that differ, or a circle or a cross apart from its line, are still refused.
    for (const statement of [
      "A o--x B",
      "A x--o B",
      "A o--> B",
      "A <--o B",
      "A o-- B",
      "A o --o B",
    ])
      expect(refused(`flowchart LR\n${statement}`), statement).toEqual({ why: "parse", line: 2 });
  });

  it("F-639: a chain, a fan with &, a quoted label holding a bracket, and lines with <br>", () => {
    const chart = parseFlowchart(
      'flowchart LR\nA --> B --> C\nA & B --> D & E\nF["Wait ] here"] -->|One<br/>two| G;',
    );
    const names = (at: number) => chart.nodes[at]!.id;
    expect(chart.edges.map((each) => `${names(each.from)}${names(each.to)}`)).toEqual([
      "AB",
      "BC",
      "AD",
      "AE",
      "BD",
      "BE",
      "FG",
    ]);
    expect(chart.nodes.find((each) => each.id === "F")!.label).toEqual(["Wait ] here"]);
    expect(chart.edges.at(-1)!.label).toEqual(["One", "two"]);
  });

  it("F-639: subgraphs, nested, with a title or without; a node keeps the subgraph it was first named in", () => {
    const chart = parseFlowchart(
      [
        "flowchart TB",
        "subgraph Outer [The outside]",
        "  A --> B",
        "  subgraph Inner",
        "    C --> A",
        "  end",
        "end",
        "subgraph Two words here",
        "  D",
        "end",
        "D --> C",
      ].join("\n"),
    );
    expect(chart.groups).toEqual([
      { id: "Outer", label: ["The outside"], parent: null },
      { id: "Inner", label: ["Inner"], parent: 0 },
      { id: "Two words here", label: ["Two words here"], parent: null },
    ]);
    expect(chart.nodes.map((each) => [each.id, each.group])).toEqual([
      ["A", 0],
      ["B", 0],
      ["C", 1],
      ["D", 2],
    ]);
  });

  it("F-639: colours, classes, clicks and a subgraph's own direction are not drawn and never refuse it", () => {
    const chart = parseFlowchart(
      [
        "flowchart RL",
        "classDef hot fill:#f00",
        "class A hot",
        "style A fill:url(#x)",
        "linkStyle 0 stroke:red",
        'click A "https://elsewhere.example.com"',
        "direction TB",
        "%% a comment",
        "A --> B",
      ].join("\n"),
    );
    expect(chart.direction).toBe("RL");
    expect(chart.nodes.map((each) => each.id)).toEqual(["A", "B"]);
  });

  it("F-639: what it doesn't read is refused at its line", () => {
    expect(refused("flowchart XY\nA --> B")).toEqual({ why: "parse", line: 1 });
    expect(refused("flowchart TD\nA --> B\nA ~> B")).toEqual({ why: "parse", line: 3 });
    expect(refused("flowchart TD\nA[open --> B")).toEqual({ why: "parse", line: 2 });
    expect(refused('flowchart TD\nA["open] --> B')).toEqual({ why: "parse", line: 2 });
    expect(refused("flowchart TD\nA --> B\nend")).toEqual({ why: "parse", line: 3 });
    expect(refused("flowchart TD\nsubgraph S\nA --> B")).toEqual({ why: "parse", line: 3 });
    expect(refused("flowchart TD\n-->")).toEqual({ why: "parse", line: 2 });
    expect(refused("flowchart TD")).toEqual({ why: "parse", line: 1 });
    // A subgraph and a node by one name: no picture would show which is meant.
    expect(refused("flowchart TD\nsubgraph S\nA\nend\nS --> A")?.why).toBe("layout");
    expect(refused("flowchart TD\nA --> B\nsubgraph A\nB\nend")?.why).toBe("layout");
  });
});

describe("everything a flowchart draws", () => {
  /** What a person would see wrong, as well as `problemsOf`: anything outside the picture, a node outside its subgraphs' frames, a title outside its frame, an edge's end off its box. */
  function wrongIn(layout: FlowLayout, source: string): string[] {
    const chart = parseFlowchart(source);
    const out = [...problemsOf(layout, chart)];
    const within = (box: Box, outer: Box) =>
      box.x >= outer.x - 0.01 &&
      box.y >= outer.y - 0.01 &&
      box.x + box.w <= outer.x + outer.w + 0.01 &&
      box.y + box.h <= outer.y + outer.h + 0.01;
    const picture = { x: 0, y: 0, w: layout.width, h: layout.height };
    layout.nodes.forEach((node, n) => {
      if (!within(node, picture)) out.push(`box ${n} outside the picture`);
      for (let g = chart.nodes[n]!.group; g !== null; g = chart.groups[g]!.parent)
        if (!within(node, layout.groups[g]!)) out.push(`box ${n} outside subgraph ${g}`);
    });
    layout.groups.forEach((group, g) => {
      if (!within(group, picture)) out.push(`subgraph ${g} outside the picture`);
      if (!within(group.title, group)) out.push(`subgraph ${g}'s title outside its frame`);
      const parent = chart.groups[g]!.parent;
      if (parent !== null && !within(group, layout.groups[parent]!))
        out.push(`subgraph ${g} outside subgraph ${parent}`);
    });
    layout.edges.forEach((edge, at) => {
      if (edge.label && !within(edge.label, picture)) out.push(`label of edge ${at} outside`);
      for (const [x, y] of edge.points)
        if (x < 0 || y < 0 || x > layout.width || y > layout.height)
          out.push(`edge ${at} outside the picture`);
      if (edge.from === edge.to) return;
      const onBox = (box: Box, [x, y]: [number, number]) =>
        x >= box.x - 1 && x <= box.x + box.w + 1 && y >= box.y - 1 && y <= box.y + box.h + 1;
      if (!onBox(layout.nodes[edge.from]!, edge.points[0]!))
        out.push(`edge ${at} doesn't start at its box`);
      if (!onBox(layout.nodes[edge.to]!, edge.points.at(-1)!))
        out.push(`edge ${at} doesn't end at its box`);
    });
    return out;
  }
  const laidOut = (source: string) => layoutFlowchart(parseFlowchart(source), measure);

  const cases: Record<string, string> = {
    "a labelled edge inside a subgraph": LABEL_IN_FRAME,
    "a subgraph's title of three lines": TALL_TITLE,
    "a diamond of five long lines": BIG_DIAMOND,
    "every shape that isn't a box, with long labels of many lines": SHAPES,
    "a lone box in a subgraph beside a larger one":
      "flowchart TD\nsubgraph G0 [Part 0]\nN7[Ok]\nend\nsubgraph G1 [Part 1]\nN0[Retry]\nN1[Ok]\nN2[Build the image]\nN3[Send the report]\nN4[Send the report]\nN8[Send the report]\nend\nN5[Ok]\nN6[Retry]\nN0 --> N1\nN0 --> N2\nN2 --> N3\nN1 --> N4\nN0 --> N5\nN1 --> N6\nN0 --> N7\nN3 --> N8\nN4 -->|Ok| N4",
    "three subgraphs with boxes of none between":
      "flowchart TD\nsubgraph G0 [Part 0]\nN1[Send the report]\nN2[Ok]\nN3[Build the image]\nN6[Ok]\nend\nsubgraph G1 [Part 1]\nN4[Build the image]\nN5[Send the report]\nN7[Send the report]\nend\nsubgraph G2 [Part 2]\nN0[Send the report]\nN8[Ok]\nend\nN0 --> N1\nN0 --> N2\nN2 --> N3\nN3 --> N4\nN0 --> N5\nN5 --> N6\nN6 --> N7\nN2 --> N8",
    "a labelled loop among its neighbours":
      "flowchart TD\nsubgraph G0 [Part 0]\nN1[Send the report]\nN4[Ok]\nN8[Build the image]\nend\nN0[Send the report]\nN2[Retry]\nN3[Build the image]\nN5[Build the image]\nN6[Send the report]\nN7[Send the report]\nN0 --> N1\nN1 --> N2\nN2 --> N3\nN0 --> N4\nN0 --> N5\nN2 --> N6\nN5 --> N7\nN6 --> N8\nN3 -->|Ok| N3",
    "a loop's label longer than its box":
      "flowchart LR\nsubgraph G0 [Part 0]\nN3[Send the report]\nN4[Build the image]\nN5[Ok]\nN6[Ok]\nN7[Ok]\nN8[Ok]\nN9[Retry]\nend\nN0[Retry]\nN1[Retry]\nN2[Retry]\nN0 --> N1\nN1 --> N2\nN1 --> N3\nN2 --> N4\nN0 --> N5\nN3 --> N6\nN6 --> N7\nN5 --> N8\nN7 --> N9\nN0 -->|Build the image| N0",
    "the decision": DECISION,
    "the pipeline": PIPELINE,
    "the workers": WORKERS,
    "a loop to itself, labelled": "flowchart TD\nA[Poll] -->|Not yet| A\nA --> B[Done]\nC --> A",
    "a loop to itself, across": "flowchart LR\nA[Poll] -->|Not yet| A\nA --> B[Done]\nC --> A",
    "a fan of six": "flowchart TD\nA[Start] --> B & C & D & E & F & G\nB & C & D & E & F & G --> H",
    "lines of a label": "flowchart TD\nA -->|First line<br/>and a much longer second| B\nA --> C",
    "nested subgraphs":
      "flowchart TB\nsubgraph Outer [The whole job]\nA[Fetch] --> B[Check]\nsubgraph Inner [The careful part]\nB --> C[Write]\nend\nend\nC --> D[Report]\nX[Alarm] --> B",
    "a cycle through two subgraphs":
      "flowchart TD\nsubgraph One [First part]\nN0 --> N1\nN1 --> N2\nend\nsubgraph Two [Second part]\nN3 --> N4\nN3 --> N5\nend\nN1 --> N3\nN4 --> N0",
    "subgraphs side by side, across":
      "flowchart LR\nsubgraph Left [Front end]\nA[Page] --> B[Form]\nend\nsubgraph Right [Back end]\nC[Server] --> D[(Store)]\nend\nB -->|Post| C\nD -.->|Saved| A",
  };
  // Each, in every direction it can be drawn.
  for (const [name, source] of Object.entries(cases))
    for (const direction of ["TB", "BT", "LR", "RL"])
      it(`F-639: no edge through a box, no label on a label, nothing outside the picture: ${name}, ${direction}`, () => {
        const turned = source.replace(/^(flowchart|graph) \w+/, `flowchart ${direction}`);
        expect(wrongIn(laidOut(turned), turned)).toEqual([]);
      });

  it("F-639: so too for charts of every common form, made from a seed: trees, branches that meet, loops back, and subgraphs", () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const words = ["Check", "Build the image", "Retry", "Send the report", "Done", "Wait an hour"];
    const pick = () => words[Math.floor(random() * words.length)]!;
    const label = () => (random() < 0.3 ? `|${pick()}|` : "");
    const forms: Record<string, (n: number) => string[]> = {
      tree: (n) =>
        Array.from(
          { length: n - 1 },
          (_, at) => `N${Math.floor(random() * (at + 1))} -->${label()} N${at + 1}[${pick()}]`,
        ),
      branches: (n) =>
        Array.from({ length: n - 1 }, (_, at) => [
          `N${Math.floor(random() * (at + 1))} -->${label()} N${at + 1}[${pick()}]`,
          ...(random() < 0.5
            ? [`N${Math.floor(random() * (at + 1))} -->${label()} N${at + 1}`]
            : []),
        ]).flat(),
      loops: (n) => [
        ...Array.from({ length: n - 1 }, (_, at) => `N${at}[${pick()}] -->${label()} N${at + 1}`),
        ...[0, 1].map(() => {
          const from = 1 + Math.floor(random() * (n - 1));
          return `N${from} -->${label()} N${Math.floor(random() * from)}`;
        }),
      ],
      subgraphs: (n) => {
        const half = Math.floor(n / 2);
        return [
          "subgraph One [First part]",
          ...Array.from(
            { length: half - 1 },
            (_, at) => `N${Math.floor(random() * (at + 1))} -->${label()} N${at + 1}`,
          ),
          "end",
          "subgraph Two [Second part]",
          ...Array.from(
            { length: n - half - 1 },
            (_, at) => `N${half + Math.floor(random() * (at + 1))} -->${label()} N${half + at + 1}`,
          ),
          "end",
          `N${Math.floor(random() * half)} -->${label()} N${half}`,
          ...(random() < 0.5 ? [`N${half + 1} -->${label()} N0`] : []),
        ];
      },
    };
    const wrong: string[] = [];
    for (const [name, form] of Object.entries(forms))
      for (let trial = 0; trial < 60; trial += 1) {
        const header = random() < 0.6 ? "flowchart TD" : "flowchart LR";
        const source = [header, ...form(4 + Math.floor(random() * 9))].join("\n");
        const found = wrongIn(laidOut(source), source);
        if (found.length) wrong.push(`${name}: ${found[0]}\n${source}`);
      }
    expect(wrong).toEqual([]);
  });

  it("F-639: edges between the same boxes, either way, are drawn apart, never one on another", () => {
    for (const source of [
      "flowchart TD\nA[Ask] --> B[Answer]\nA -.-> B\nB --> A",
      "flowchart LR\nA[Ask] --> B[Answer]\nA -.-> B\nB --> A",
    ]) {
      const paths = laidOut(source).edges.map((edge) => JSON.stringify(edge.points));
      expect(new Set(paths).size).toBe(paths.length);
      // Nor do they meet a box at one point.
      const ends = laidOut(source).edges.flatMap((edge) => [edge.points[0], edge.points.at(-1)]);
      expect(new Set(ends.map((each) => JSON.stringify(each))).size).toBe(ends.length);
    }
  });

  it("F-639: every edge's end has a direction, so its arrow points along it", () => {
    for (const source of [DECISION, PIPELINE, WORKERS])
      for (const direction of ["TB", "BT", "LR", "RL"]) {
        const turned = source.replace(/^flowchart \w+/, `flowchart ${direction}`);
        for (const edge of laidOut(turned).edges) {
          const [a, b] = [edge.points.at(-1)!, edge.points.at(-2)!];
          expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(4);
          const [c, d] = [edge.points[0]!, edge.points[1]!];
          expect(Math.hypot(c[0] - d[0], c[1] - d[1])).toBeGreaterThan(4);
        }
      }
  });

  it("F-639: circles or crosses at both ends draw one at each box the edge joins, and one end draws one, at the box it points to", () => {
    /** Each end the picture draws, by the box it touches, read from its SVG. Every box is a rectangle. */
    const endsDrawn = (source: string): string[] => {
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error(`refused: ${answer.why}`);
      const tags = (name: string) =>
        [...answer.svg.matchAll(new RegExp(`<${name} [^>]*/>`, "g"))].map(
          ([tag]) =>
            Object.fromEntries(
              [...tag.matchAll(/ ([a-z][a-z0-9-]*)="([^"]*)"/g)].map(([, key, value]) => [
                key!,
                value!,
              ]),
            ) as Record<string, string>,
        );
      const ids = parseFlowchart(source).nodes.map((each) => each.id);
      const boxes = tags("rect").filter((each) => each["stroke-width"] === "1.2");
      expect(boxes).toHaveLength(ids.length);
      /** The box nearest a point, and how far outside its outline the point lies. */
      const nearest = (x: number, y: number) =>
        boxes
          .map((box, at) => {
            const [bx, by] = [Number(box.x), Number(box.y)];
            const [bw, bh] = [Number(box.width), Number(box.height)];
            const dx = Math.max(bx - x, 0, x - bx - bw);
            const dy = Math.max(by - y, 0, y - by - bh);
            return { id: ids[at]!, apart: Math.hypot(dx, dy) };
          })
          .sort((a, b) => a.apart - b.apart)[0]!;
      // Each line's two ends, each with the point after it: on a box's outline, or short of it
      // under an arrowhead.
      type Point = [number, number];
      const lineEnds = tags("polyline").flatMap(({ points }): Array<[Point, Point]> => {
        const all = points!.split(" ").map((pair) => pair.split(",").map(Number) as Point);
        return [
          [all[0]!, all[1]!],
          [all.at(-1)!, all.at(-2)!],
        ];
      });
      /** The box of the line end nearest a mark, and where the mark lies along that line and off it. */
      const atEnd = (x: number, y: number) => {
        const away = ([ex, ey]: Point) => Math.hypot(ex - x, ey - y);
        const [[ex, ey], [nx, ny]] = [...lineEnds].sort((a, b) => away(a[0]) - away(b[0]))[0]!;
        const box = nearest(ex, ey);
        expect(box.apart).toBeLessThan(0.2);
        const [dx, dy] = [nx - ex, ny - ey];
        const length = Math.hypot(dx, dy);
        return {
          id: box.id,
          along: ((x - ex) * dx + (y - ey) * dy) / length,
          off: Math.abs((x - ex) * dy - (y - ey) * dx) / length,
        };
      };
      const ends: string[] = [];
      // A circle of radius 4 on its line, its rim at the line's end.
      for (const each of tags("circle")) {
        expect(each.r).toBe("4");
        const { id, along, off } = atEnd(Number(each.cx), Number(each.cy));
        expect(
          [Math.abs(along - 4), off].every((each) => each < 0.2),
          `circle at ${id}: ${along} along, ${off} off`,
        ).toBe(true);
        ends.push(`circle at ${id}`);
      }
      // A cross: two strokes 8 by 8 through one middle, on its line 5 from the line's end.
      const strokes = tags("line").map((each) =>
        ["x1", "y1", "x2", "y2"].map((key) => Number(each[key])),
      );
      expect(strokes.length % 2).toBe(0);
      for (let at = 0; at < strokes.length; at += 2) {
        const [[ax1, ay1, ax2, ay2], [bx1, by1, bx2, by2]] = [strokes[at]!, strokes[at + 1]!];
        const [mx, my] = [(ax1! + ax2!) / 2, (ay1! + ay2!) / 2];
        expect([(bx1! + bx2!) / 2, (by1! + by2!) / 2]).toEqual([mx, my]);
        expect(
          [ax2! - ax1!, ay2! - ay1!, bx2! - bx1!, by2! - by1!].map((each) => Math.round(each)),
        ).toEqual([8, 8, 8, -8]);
        const { id, along, off } = atEnd(mx, my);
        expect(
          [Math.abs(along - 5), off].every((each) => each < 0.2),
          `cross at ${id}: ${along} along, ${off} off`,
        ).toBe(true);
        ends.push(`cross at ${id}`);
      }
      // An arrowhead: its point, the middle of its three, on the box's outline.
      for (const each of tags("polygon")) {
        const tip = each.points!.split(" ")[1]!.split(",").map(Number);
        const { id, apart } = nearest(tip[0]!, tip[1]!);
        expect(apart).toBeLessThan(0.2);
        ends.push(`arrow at ${id}`);
      }
      return ends.sort();
    };
    const charts: Array<[string, string[]]> = [
      ["A[Sensor] o--o B[Hub]", ["circle at A", "circle at B"]],
      ["A[Sensor] x--x B[Hub]", ["cross at A", "cross at B"]],
      [
        "A[Poll] o--o A\nA x--x B[Done]",
        ["circle at A", "circle at A", "cross at A", "cross at B"],
      ],
      ["A[Sensor] --o B[Hub]\nB --x C[Store]", ["circle at B", "cross at C"]],
      // Drawn against its direction, from a loop back: its one end still at the box it points to.
      [
        "A[Start] --> B[Check]\nB --o A\nB x--x C[Stop]",
        ["arrow at B", "circle at A", "cross at B", "cross at C"],
      ],
      ["A[Sensor] <--> B[Hub]", ["arrow at A", "arrow at B"]],
    ];
    for (const direction of ["TB", "BT", "LR", "RL"])
      for (const [chart, ends] of charts)
        expect(endsDrawn(`flowchart ${direction}\n${chart}`), `${direction}: ${chart}`).toEqual(
          ends,
        );
  });

  it("F-639: an edge with a clear way is one straight line, and a label sits on its own line", () => {
    const layout = laidOut(WORKERS);
    // Queue to each worker, each worker to Done?, Store result to Notify and to Log.
    for (const at of [0, 1, 2, 3, 6, 7]) expect(layout.edges[at]!.points).toHaveLength(2);
    for (const edge of layout.edges) {
      if (!edge.label) continue;
      const { x, y, w, h } = edge.label;
      const centre: [number, number] = [x + w / 2, y + h / 2];
      expect(edge.points.some((p) => Math.hypot(p[0] - centre[0], p[1] - centre[1]) < 0.5)).toBe(
        true,
      );
    }
  });

  it("F-639: the same source draws the same picture", () => {
    for (const source of [DECISION, PIPELINE, WORKERS]) {
      const first = drawDiagram(source, {}, measure);
      expect(first.drawn).toBe(true);
      expect(drawDiagram(source, {}, measure)).toEqual(first);
    }
  });

  it("F-639: a picture a person would see wrong is refused: boxes on boxes, an edge through a box, labels on labels, a subgraph holding another's node", () => {
    const chart = parseFlowchart(WORKERS);
    const good = layoutFlowchart(chart, measure);
    expect(problemsOf(good, chart)).toEqual([]);
    const copy = (): FlowLayout => structuredClone(good);
    const onTop = copy();
    onTop.nodes[1] = { ...onTop.nodes[1]!, x: onTop.nodes[0]!.x, y: onTop.nodes[0]!.y };
    expect(problemsOf(onTop, chart)).toContain("boxes 0 and 1 overlap");
    const through = copy();
    const alert = through.nodes[7]!;
    // Queue's edge to Worker 1 sent on through Alert's box.
    through.edges[0]!.points.splice(
      1,
      0,
      [alert.x + alert.w / 2, alert.y - 10],
      [alert.x + alert.w / 2, alert.y + alert.h + 10],
    );
    expect(problemsOf(through, chart)).toContain("edge 0 runs through box 7");
    const labels = copy();
    const [no, yes] = [labels.edges[4]!, labels.edges[5]!];
    yes.label = { ...yes.label!, x: no.label!.x, y: no.label!.y };
    expect(problemsOf(labels, chart)).toContain("labels of edges 4 and 5 collide");
    const pipeline = parseFlowchart(PIPELINE);
    const held = layoutFlowchart(pipeline, measure);
    const monitor = held.nodes[5]!;
    held.groups[0] = { ...held.groups[0]!, w: monitor.x + monitor.w - held.groups[0]!.x };
    expect(problemsOf(held, pipeline)).toContain("subgraph 0 holds box 5");
  });

  it("F-639: a picture with a frame across a label, a title under a box or a label across its outline is refused", () => {
    // A frame made narrower than the label of an edge between its boxes.
    const inFrame = parseFlowchart(LABEL_IN_FRAME);
    const narrow = layoutFlowchart(inFrame, measure);
    expect(problemsOf(narrow, inFrame)).toEqual([]);
    const label = narrow.edges[0]!.label!;
    narrow.groups[0] = { ...narrow.groups[0]!, x: label.x + 10, w: label.w - 20 };
    expect(problemsOf(narrow, inFrame)).toContain("subgraph 0's frame through label of edge 0");
    // A frame over the label of an edge from outside it.
    const outside = parseFlowchart(
      "flowchart TD\nsubgraph S [Kept]\nA\nend\nB -->|From outside| A",
    );
    const over = layoutFlowchart(outside, measure);
    expect(problemsOf(over, outside)).toEqual([]);
    const from = over.edges[0]!.label!;
    const frame = over.groups[0]!;
    over.groups[0] = {
      ...frame,
      y: Math.min(frame.y, from.y),
      h: frame.y + frame.h - Math.min(frame.y, from.y),
      x: Math.min(frame.x, from.x),
      w: Math.max(frame.x + frame.w, from.x + from.w) - Math.min(frame.x, from.x),
    };
    expect(problemsOf(over, outside)).toContain("subgraph 0's frame through label of edge 0");
    // A title band too shallow for its lines, over its first box.
    const titled = parseFlowchart(TALL_TITLE);
    const shallow = layoutFlowchart(titled, measure);
    expect(problemsOf(shallow, titled)).toEqual([]);
    const node = shallow.nodes[0]!;
    shallow.groups[0] = {
      ...shallow.groups[0]!,
      title: { ...shallow.groups[0]!.title, h: node.y - shallow.groups[0]!.y + 4 },
    };
    expect(problemsOf(shallow, titled)).toContain("subgraph 0's title on box 0");
    // Every shape drawn smaller about its label, the label's lines where they were.
    const shapes = parseFlowchart(SHAPES);
    const small = layoutFlowchart(shapes, measure);
    expect(problemsOf(small, shapes)).toEqual([]);
    small.nodes.forEach((box, n) => {
      const shrunk = structuredClone(small);
      shrunk.nodes[n] = {
        ...box,
        x: box.x + box.w * 0.15,
        y: box.y + box.h * 0.1,
        w: box.w * 0.7,
        h: box.h * 0.8,
      };
      expect(problemsOf(shrunk, shapes), box.shape).toContain(
        `label of box ${n} crosses its outline`,
      );
    });
  });

  it("F-639: a chart the layout can't draw well shows its source and says so", () => {
    for (const source of [
      // Two loops from one box to itself.
      "flowchart TD\nA -->|Again| A\nA -->|Once more| A",
      // A subgraph with nothing in it.
      "flowchart TD\nA --> B\nsubgraph Empty\nend",
    ])
      expect(drawDiagram(source, {}, measure)).toEqual({ drawn: false, why: "layout", line: null });
  });

  it("F-639: a laid-out chart the check finds anything wrong in is refused, not drawn", async () => {
    // No chart a person writes reaches the check wrong (above); here the check finds one thing.
    vi.doMock("../src/work/mermaid/flowchart.ts", async (original) => ({
      ...(await original<typeof Flowcharts>()),
      problemsOf: () => ["boxes 0 and 1 overlap"],
    }));
    vi.resetModules();
    try {
      const checked = await import("../src/work/mermaid/diagram.ts");
      expect(checked.drawDiagram(DECISION, {}, measure)).toEqual({
        drawn: false,
        why: "layout",
        line: null,
      });
    } finally {
      vi.doUnmock("../src/work/mermaid/flowchart.ts");
      vi.resetModules();
    }
  });
});

describe("a flowchart's bounds", () => {
  it("F-639: past its boxes, its edges or its nesting, a chart shows its source", () => {
    const nodes = (count: number) =>
      ["flowchart TD", ...Array.from({ length: count }, (_, at) => `N${at}`)].join("\n");
    expect(refused(nodes(MAX_MERMAID_NODES))).toBeNull();
    expect(refused(nodes(MAX_MERMAID_NODES + 1))).toEqual({
      why: "bound",
      line: MAX_MERMAID_NODES + 2,
    });
    const edges = (count: number) =>
      ["flowchart TD", ...Array.from({ length: count }, () => "A --> B")].join("\n");
    expect(refused(edges(MAX_MERMAID_EDGES))).toBeNull();
    expect(refused(edges(MAX_MERMAID_EDGES + 1))?.why).toBe("bound");
    // A fan counts each of its edges: fifteen to fifteen is 225.
    const fifteen = (name: string) =>
      Array.from({ length: 15 }, (_, at) => `${name}${at}`).join(" & ");
    expect(refused(`flowchart TD\n${fifteen("A")} --> ${fifteen("B")}`)?.why).toBe("bound");
    const nest = (depth: number) =>
      [
        "flowchart TD",
        ...Array.from({ length: depth }, (_, at) => `subgraph S${at}`),
        "A --> B",
        ...Array(depth).fill("end"),
      ].join("\n");
    expect(refused(nest(MAX_MERMAID_NESTING))).toBeNull();
    expect(refused(nest(MAX_MERMAID_NESTING + 1))).toEqual({
      why: "bound",
      line: MAX_MERMAID_NESTING + 2,
    });
    const long = `flowchart TD\nA[${"x".repeat(MAX_MERMAID_SOURCE_CHARS)}] --> B`;
    expect(drawDiagram(long, {}, measure)).toEqual({ drawn: false, why: "bound", line: null });
  });

  it("F-639: a picture wider or taller than the worker draws shows its source", () => {
    const long = "x".repeat(50);
    const boxes = (count: number, direction: string) =>
      [
        `flowchart ${direction}`,
        Array.from({ length: count }, (_, at) => `N${at}[${long}]`).join(" --> "),
      ].join("\n");
    expect(drawDiagram(boxes(60, "LR"), {}, measure)).toEqual({
      drawn: false,
      why: "bound",
      line: null,
    });
    expect(drawDiagram(boxes(60, "TB"), {}, measure).drawn).toBe(true);
    expect(layoutFlowchart(parseFlowchart(boxes(60, "LR")), measure).width).toBeGreaterThan(
      MAX_MERMAID_PICTURE_PX,
    );
    expect(layoutFlowchart(parseFlowchart(boxes(40, "LR")), measure).width).toBeLessThan(
      MAX_MERMAID_PICTURE_PX,
    );
    expect(drawDiagram(boxes(40, "LR"), {}, measure).drawn).toBe(true);
    // A sequence diagram too.
    const wide = [
      "sequenceDiagram",
      ...Array.from({ length: 30 }, (_, at) => `participant P${at} as ${"y".repeat(100)}`),
    ].join("\n");
    expect(drawDiagram(wide, {}, measure)).toEqual({ drawn: false, why: "bound", line: null });
  });

  it("F-639: edges so long that the layout would hold too many points are refused before it is laid out", () => {
    const chain = Array.from({ length: MAX_MERMAID_NODES - 1 }, (_, at) => `N${at} --> N${at + 1}`);
    const across = Array.from({ length: 20 }, () => `N0 --> N${MAX_MERMAID_NODES - 1}`);
    const source = ["flowchart TD", ...chain, ...across].join("\n");
    expect(drawDiagram(source, {}, measure)).toEqual({ drawn: false, why: "bound", line: null });
  });

  it("F-639: the largest chart it takes is laid out well inside the worker's deadline", () => {
    let seed = 5;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const lines = ["flowchart TD", "subgraph One [First part]"];
    for (let at = 1; at < MAX_MERMAID_NODES; at += 1) {
      if (at === MAX_MERMAID_NODES / 2) lines.push("end", "subgraph Two [Second part]");
      lines.push(
        `N${Math.max(0, at - 1 - Math.floor(random() * 3))} -->|Step ${at}| N${at}[Box ${at}]`,
      );
      lines.push(`N${Math.max(0, at - 1 - Math.floor(random() * 3))} --> N${at}`);
    }
    lines.push("end");
    const source = lines.join("\n");
    expect(parseFlowchart(source).edges.length).toBeLessThanOrEqual(MAX_MERMAID_EDGES);
    const started = performance.now();
    const answer = drawDiagram(source, {}, measure);
    expect(performance.now() - started).toBeLessThan(MAX_MERMAID_READ_MS / 2);
    expect(["drawn", "layout", "bound"]).toContain(answer.drawn ? "drawn" : answer.why);
  });
});

describe("a hostile flowchart", () => {
  it("F-639: markup, an address or a style in a label is text in the picture, which holds only the app's own elements", () => {
    const source = [
      "flowchart TD",
      'subgraph S ["<style>@import url(https://elsewhere.example.com/a.css)</style>"]',
      'A["<script>alert(1)</script>"] -->|"<img src=x onerror=alert(1)>"| B["<a href=javascript:alert(1)>x</a>"]',
      "end",
      'B --> C["<foreignObject><div>x</div></foreignObject>"]',
      'click A "javascript:alert(1)"',
      "style B fill:url(#x)",
    ].join("\n");
    const answer = drawDiagram(source, {}, measure);
    if (!answer.drawn) throw new Error(`refused: ${answer.why}`);
    expect(answer.svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    const elements = new Set([...answer.svg.matchAll(/<([a-zA-Z]+)/g)].map((match) => match[1]));
    const allowed = [
      "circle",
      "line",
      "polygon",
      "polyline",
      "rect",
      "svg",
      "text",
      "title",
      "tspan",
    ];
    expect([...elements].filter((name) => !allowed.includes(name!))).toEqual([]);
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
    const values = [...answer.svg.matchAll(/<[a-zA-Z]+([^>]*)>/g)].flatMap((tag) =>
      [...tag[1]!.matchAll(/="([^"]*)"/g)].map((value) => value[1]!),
    );
    expect(values.filter((value) => /url\(|:|#/.test(value))).toEqual([
      "http://www.w3.org/2000/svg",
    ]);
  });
});

describe("the guards around a diagram", () => {
  afterEach(() => {
    vi.doUnmock("@clawtrate/core");
    vi.resetModules();
  });

  /** A stand-in worker that answers `answer`. */
  const standIn = (answer: unknown): OfficeWorker<DiagramAnswer> => {
    const worker: OfficeWorker<DiagramAnswer> = {
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      postMessage() {
        queueMicrotask(() =>
          worker.onmessage?.({ data: { ok: true, doc: answer } } as MessageEvent<{
            ok: boolean;
            doc?: DiagramAnswer;
          }>),
        );
      },
      terminate() {},
    };
    return worker;
  };

  it("F-639: the worker refuses a picture past its length, a flowchart's as a sequence diagram's", async () => {
    vi.doMock("@clawtrate/core", async (original) => ({
      ...(await original<typeof Core>()),
      MAX_MERMAID_SVG_CHARS: 2_000,
    }));
    vi.resetModules();
    const capped = await import("../src/work/mermaid/diagram.ts");
    const bound = { drawn: false, why: "bound", line: null };
    expect(capped.drawDiagram(WORKERS, {}, measure)).toEqual(bound);
    expect(capped.drawDiagram("sequenceDiagram\n" + "A->>B: hi\n".repeat(20), {}, measure)).toEqual(
      bound,
    );
    // Under the real bound, both are drawn.
    const workers = drawDiagram(WORKERS, {}, measure);
    expect(workers.drawn && workers.svg.length).toBeGreaterThan(2_000);
    expect(workers.drawn && workers.svg.length).toBeLessThan(MAX_MERMAID_SVG_CHARS);
  });

  it("F-639: the page takes only a picture that starts as the app's own SVG and fits the bound, and says why a chart is refused", async () => {
    const ask = (answer: unknown) =>
      drawInWorker(
        "s",
        "{}",
        () => true,
        () => standIn(answer),
      );
    const shaped = { drawn: true, width: 1, height: 1, label: "x" };
    for (const svg of [
      `<svg ${"x".repeat(MAX_MERMAID_SVG_CHARS)}`,
      "<script>alert(1)</script>",
      "<svgx/>",
      " <svg />",
      42,
      null,
    ])
      expect(await ask({ ...shaped, svg })).toEqual({
        status: "refused",
        why: MERMAID_WORDS.why.bound,
      });
    expect(await ask({ drawn: false, why: "layout", line: null })).toEqual({
      status: "refused",
      why: MERMAID_WORDS.why.layout,
    });
    expect(await ask({ ...shaped, svg: "<svg x/>" })).toMatchObject({ status: "drawn" });
  });

  it("F-639: a source past its length is refused on the page before any worker starts", () => {
    const at = MAX_MERMAID_SOURCE_CHARS;
    expect(refusedEarly("x".repeat(at), 0)).toBeNull();
    expect(refusedEarly("x".repeat(at + 1), 0)).toBe(MERMAID_WORDS.why.bound);
  });

  it("F-639: a document's diagrams are counted in order, and those past the count show their source", () => {
    type Node = {
      type: string;
      tagName?: string;
      properties?: Record<string, unknown>;
      children?: Node[];
    };
    const code = (language: string): Node => ({
      type: "element",
      tagName: "code",
      properties: { className: [`language-${language}`] },
      children: [],
    });
    const blocks = Array.from({ length: MAX_MERMAID_DIAGRAMS + 2 }, () => code("mermaid"));
    const tree: Node = {
      type: "root",
      children: [
        { type: "element", tagName: "pre", children: [code("ts")] },
        ...blocks.map((each) => ({ type: "element", tagName: "pre", children: [each] })),
        // One in a quote, after them all, is counted too.
        {
          type: "element",
          tagName: "blockquote",
          children: [{ type: "element", tagName: "pre", children: [code("mermaid")] }],
        },
      ],
    };
    numberDiagrams()(tree as never);
    expect(blocks.map((each) => each.properties!.dataDiagram)).toEqual(blocks.map((_, at) => at));
    const quoted = tree.children!.at(-1)!.children![0]!.children![0]!;
    expect(quoted.properties!.dataDiagram).toBe(MAX_MERMAID_DIAGRAMS + 2);
    expect(tree.children![0]!.children![0]!.properties!.dataDiagram).toBeUndefined();
    expect(refusedEarly("flowchart TD\nA --> B", MAX_MERMAID_DIAGRAMS - 1)).toBeNull();
    expect(refusedEarly("flowchart TD\nA --> B", MAX_MERMAID_DIAGRAMS)).toBe(
      MERMAID_WORDS.why.many,
    );
  });
});
