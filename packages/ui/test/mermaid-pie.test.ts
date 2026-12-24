// F-639: a pie chart written in Markdown is read and drawn by the app's own code, in a worker:
// its grammar and each refusal, its bounds, the share arithmetic (the shares shown add up to
// exactly 100.0%), the picture's own check, hostile labels, the data the page is handed and the
// page's check of it, and the worker's caps holding for it. What a browser does with the picture
// (its keyboard reading, the outline, the pictures) is held by visual/diagrams.visual.spec.ts.
import type * as Core from "@clawtrate/core";
import {
  MAX_MERMAID_LABEL_CHARS,
  MAX_MERMAID_SLICES,
  MAX_MERMAID_SOURCE_CHARS,
} from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficeWorker } from "../src/work/docx/worker.ts";
import { drawDiagram, type DiagramAnswer } from "../src/work/mermaid/diagram.ts";
import { drawInWorker } from "../src/work/mermaid/MermaidBlock.tsx";
import { fitScale, offersLarger } from "../src/work/mermaid/fit.ts";
import {
  layoutPie,
  parsePie,
  pieData,
  pieProblems,
  shareText,
  sharesOf,
  wrap,
  type PieLayout,
} from "../src/work/mermaid/pie.ts";
import { checkedPie } from "../src/work/mermaid/PieInspect.tsx";
import { DiagramRefused } from "../src/work/mermaid/sequence.ts";
import { MERMAID_WORDS } from "../src/work/mermaid/words.ts";

const measure = (text: string, bold?: boolean) => text.length * (bold ? 8 : 7);
const refused = (source: string) => {
  try {
    parsePie(source);
  } catch (error) {
    if (error instanceof DiagramRefused) return { why: error.why, line: error.line };
    throw error;
  }
  return null;
};

/** The report's two slices, and its eight with long labels and a very thin one. */
const DISK = 'pie title Disk use\n    "Logs" : 40\n    "Images" : 35';
const FOLDERS = [
  "pie showData",
  "    title Where the space goes on the archive server, by folder and year",
  '    "Photos from the family archive, sorted by year" : 212',
  '    "Old system backups kept for a rollback" : 148',
  '    "Downloads" : 61',
  '    "Videos recorded on the doorbell camera" : 57.5',
  '    "Logs" : 40',
  '    "Music" : 23',
  '    "Mail attachments saved over the last three years" : 9',
  '    "Scratch" : 0.5',
].join("\n");

describe("a pie chart's source", () => {
  it("F-639: it takes the declaration's own shape: pie, showData, a title on its line or its own, and quoted labels with counts", () => {
    expect(parsePie(DISK)).toEqual({
      title: "Disk use",
      slices: [
        { label: "Logs", value: "40", amount: 40 },
        { label: "Images", value: "35", amount: 35 },
      ],
    });
    expect(parsePie(FOLDERS).title).toBe(
      "Where the space goes on the archive server, by folder and year",
    );
    expect(parsePie(FOLDERS).slices.map((each) => each.value)).toEqual([
      "212",
      "148",
      "61",
      "57.5",
      "40",
      "23",
      "9",
      "0.5",
    ]);
    expect(parsePie('pie showData title Mixed\n"A" : 1').title).toBe("Mixed");
    expect(parsePie('pie\n%% a comment\n"A" : 0\n"B" : 2\n').title).toBeNull();
    // A label keeps its own words, spaces inside it and all.
    expect(parsePie('pie\n  "  Old  backups " : 3').slices[0]!.label).toBe("Old  backups");
  });

  it("F-639: what it doesn't read is refused at its line, and the block shows its source", () => {
    expect(refused('pi\n"A" : 1')).toEqual({ why: "parse", line: 1 });
    expect(refused('pie title\n"A" : 1')).toEqual({ why: "parse", line: 1 });
    expect(refused('pie\n"A" : -5')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : 1e3')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : 0x10')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : Infinity')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : 1.')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : 1234567890123456')).toEqual({ why: "parse", line: 2 });
    expect(refused("pie\nA : 1")).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"" : 1')).toEqual({ why: "parse", line: 2 });
    expect(refused('pie\n"A" : 1\naccTitle: Disk')).toEqual({ why: "parse", line: 3 });
    expect(refused('pie\n"A" : 1\nstyle A fill:#f00')).toEqual({ why: "parse", line: 3 });
    expect(refused("pie title Nothing")).toEqual({ why: "parse", line: 1 });
    // Counts that come to nothing, or to more than a number holds.
    expect(refused('pie\n"A" : 0\n"B" : 0')).toEqual({ why: "parse", line: null });
    expect(drawDiagram('pie\n"A" : 0', {}, measure)).toEqual({
      drawn: false,
      why: "parse",
      line: null,
    });
  });

  it("F-639: past its slices or a label's length, a pie shows its source", () => {
    const slices = (count: number) =>
      ["pie", ...Array.from({ length: count }, (_, at) => `"S${at}" : ${at + 1}`)].join("\n");
    expect(refused(slices(MAX_MERMAID_SLICES))).toBeNull();
    expect(refused(slices(MAX_MERMAID_SLICES + 1))).toEqual({
      why: "bound",
      line: MAX_MERMAID_SLICES + 2,
    });
    const label = (length: number) => `pie\n"${"x".repeat(length)}" : 1`;
    expect(refused(label(MAX_MERMAID_LABEL_CHARS))).toBeNull();
    expect(refused(label(MAX_MERMAID_LABEL_CHARS + 1))).toEqual({ why: "bound", line: 2 });
    expect(drawDiagram(slices(MAX_MERMAID_SLICES + 1), {}, measure)).toMatchObject({
      drawn: false,
      why: "bound",
    });
    const long = `pie\n"A" : 1\n%% ${"x".repeat(MAX_MERMAID_SOURCE_CHARS)}`;
    expect(drawDiagram(long, {}, measure)).toEqual({ drawn: false, why: "bound", line: null });
  });
});

describe("a pie chart's shares", () => {
  const sum = (list: number[]) => list.reduce((total, each) => total + each, 0);

  it("F-639: the shares shown add up to exactly 100.0%, each within a tenth of its own, a thin slice never shown as nothing", () => {
    expect(sharesOf(["40", "35"])).toEqual([533, 467]);
    expect(sharesOf(["1", "1", "1"])).toEqual([334, 333, 333]);
    expect(sharesOf(["2", "0", "0"])).toEqual([1000, 0, 0]);
    // 0.5 of 551 is 0.09%: shown as 0.1%. 995 whole tenths; the five left go to the remainders
    // .907, .755, .742, .708 and .603, so Scratch's own makes it 0.1%.
    const folders = sharesOf(["212", "148", "61", "57.5", "40", "23", "9", "0.5"]);
    expect(folders).toEqual([385, 269, 111, 104, 72, 42, 16, 1]);
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let trial = 0; trial < 500; trial += 1) {
      const written = Array.from({ length: 1 + Math.floor(random() * MAX_MERMAID_SLICES) }, () =>
        random() < 0.15 ? "0" : (random() < 0.2 ? random() / 100 : random() * 1000).toFixed(6),
      );
      const amounts = written.map(Number);
      if (sum(amounts) === 0) continue;
      const shares = sharesOf(written);
      expect(sum(shares)).toBe(1000);
      const total = sum(amounts);
      const thin = amounts.filter((each) => each > 0 && (each / total) * 1000 < 1).length;
      amounts.forEach((each, at) => {
        if (each === 0) expect(shares[at]).toBe(0);
        else expect(shares[at]).toBeGreaterThanOrEqual(1);
        // Within a tenth of its exact share, or, where thin slices took their tenth, the
        // largest gave at most one tenth for each.
        expect(Math.abs(shares[at]! - (each / total) * 1000)).toBeLessThan(1 + thin);
      });
    }
  });

  it("F-639: the tenths left go to the largest remainders of the counts as written, equal ones in the source's order", () => {
    // 1 : 4 : 1 is 166.7, 666.7 and 166.7 tenths, every remainder two thirds: 998 whole tenths,
    // and the two left go to the first two.
    expect(sharesOf(["1", "4", "1"])).toEqual([167, 667, 166]);
    expect(sharesOf(["1", "1", "4"])).toEqual([167, 167, 666]);
    expect(sharesOf(["4", "1", "1"])).toEqual([667, 167, 166]);
    // The same, written with a fraction, with zeros after it, or scaled up.
    expect(sharesOf(["0.3", "1.2", "0.3"])).toEqual([167, 667, 166]);
    expect(sharesOf(["1.000000", "4.0", "1"])).toEqual([167, 667, 166]);
    expect(sharesOf(["100000", "400000", "100000"])).toEqual([167, 667, 166]);
    // 1 : 10 : 1, every remainder a third: 999 whole tenths, and the one left goes to the first,
    // in millionths as in whole counts.
    expect(sharesOf(["1", "10", "1"])).toEqual([84, 833, 83]);
    expect(sharesOf(["0.000003", "0.00003", "0.000003"])).toEqual([84, 833, 83]);
    // Seven equal slices, every remainder six sevenths: the six left go to the first six.
    expect(sharesOf(Array<string>(7).fill("2"))).toEqual([143, 143, 143, 143, 143, 143, 142]);
    // A larger remainder comes first however late: 1 : 2 is 333.3 and 666.7.
    expect(sharesOf(["1", "2"])).toEqual([333, 667]);
    // And however little larger: a millionth more than fifteen digits, past what a Number keeps,
    // is the larger remainder, wherever it is.
    const even = "999999999999999";
    const more = "999999999999999.000001";
    expect(sharesOf([even, more, even])).toEqual([333, 334, 333]);
    expect(sharesOf([even, even, more])).toEqual([333, 333, 334]);
    expect(sharesOf([more, even, even])).toEqual([334, 333, 333]);
    // And whatever the counts: each share is its whole tenths or one more, a slice given one more
    // has a larger remainder than a slice not, or an equal one earlier in the source, and the
    // same counts written at another scale have the same shares. Counts of 1 to 9, eight at most,
    // are never thin, and their remainders are whole numbers out of the total.
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const scaled = (count: number, places: number, zeros: number) => {
      const digits = `${count}${"0".repeat(zeros)}`.padStart(places + 1, "0");
      const whole = digits.slice(0, digits.length - places);
      return places === 0 ? whole : `${whole}.${digits.slice(digits.length - places)}`;
    };
    for (let trial = 0; trial < 500; trial += 1) {
      const counts = Array.from(
        { length: 1 + Math.floor(random() * MAX_MERMAID_SLICES) },
        () => 1 + Math.floor(random() * 9),
      );
      const total = sum(counts);
      const shares = sharesOf(counts.map(String));
      expect(sum(shares)).toBe(1000);
      const rest = counts.map((count) => (count * 1000) % total);
      const more = shares.map((share, at) => share - Math.floor((counts[at]! * 1000) / total));
      expect(
        more.filter((each) => each !== 0 && each !== 1),
        counts.join(),
      ).toEqual([]);
      more.forEach((given, at) =>
        more.forEach((other, o) => {
          if (given === 1 && other === 0)
            expect(rest[at]! > rest[o]! || (rest[at] === rest[o] && at < o), counts.join()).toBe(
              true,
            );
        }),
      );
      const places = Math.floor(random() * 7);
      const zeros = Math.floor(random() * 9);
      expect(sharesOf(counts.map((count) => scaled(count, places, zeros))), counts.join()).toEqual(
        shares,
      );
    }
  });

  it("F-639: the legend writes each share as a percent to a tenth, and the ones it writes add up to 100.0%", () => {
    expect(shareText(533)).toBe("53.3%");
    expect(shareText(1000)).toBe("100.0%");
    expect(shareText(1)).toBe("0.1%");
    for (const source of [DISK, FOLDERS]) {
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error("drawn");
      const written = [...answer.svg.matchAll(/ · (\d+\.\d)%</g)].map((match) => Number(match[1]));
      expect(written).toHaveLength(parsePie(source).slices.length);
      expect(Math.round(written.reduce((total, each) => total + each, 0) * 10)).toBe(1000);
    }
  });
});

describe("a pie chart's picture", () => {
  const laidOut = (source: string) => layoutPie(parsePie(source), measure);

  it("F-639: the slices go round the whole pie in the source's order, each with its legend line in that order, a thin one too", () => {
    for (const source of [DISK, FOLDERS, 'pie\n"Only" : 3', 'pie\n"A" : 0\n"B" : 4\n"C" : 0']) {
      const layout = laidOut(source);
      expect(layout.slices[0]!.start).toBe(0);
      expect(layout.slices.at(-1)!.end).toBeCloseTo(2 * Math.PI);
      layout.slices.forEach((slice, at) => {
        if (at > 0) expect(slice.start).toBeCloseTo(layout.slices[at - 1]!.end);
        if (at > 0) expect(slice.entry.y).toBeGreaterThan(layout.slices[at - 1]!.entry.y);
      });
    }
    const folders = laidOut(FOLDERS);
    const thin = folders.slices.at(-1)!;
    expect(thin.end - thin.start).toBeLessThan(0.01);
    expect(thin.entry.h).toBeGreaterThan(0);
    expect(thin.share).toBe("0.1%");
  });

  it("#1582: a character written as its code in the title is that character", () => {
    expect(parsePie('pie title Q1 #amp; Q2\n"A" : 1').title).toBe("Q1 & Q2");
    expect(parsePie('pie\ntitle Q1 #amp; Q2\n"A" : 1').title).toBe("Q1 & Q2");
    const above = drawDiagram('---\ntitle: "Q1 #amp; Q2"\n---\npie\n"A" : 1', {}, measure);
    expect(above.drawn && above.label).toContain("Q1 & Q2");
  });

  it("#1596: the line between slices leaves a thin one its colour, and a last slice of nothing draws nothing", () => {
    const drawn = (source: string) => {
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error("drawn");
      return [...answer.svg.matchAll(/<polygon [^>]*stroke-width="([^"]+)"/g)].map(([, w]) =>
        Number(w),
      );
    };
    // 1 in 1,000 is half a pixel of the edge: the line on each side of it takes less than that.
    const thin = drawn('pie\n"Main" : 999\n"Small" : 1');
    expect(thin).toHaveLength(2);
    for (const width of thin) expect(width).toBeLessThan(0.5);
    expect(drawn('pie\n"A" : 1\n"B" : 1\n"C" : 1')).toEqual([1.5, 1.5, 1.5]);
    // These shares' angles don't add up to a whole turn exactly.
    const zero = 'pie\n"A" : 0.1\n"B" : 0.2\n"C" : 0.7\n"D" : 0.3\n"Zero" : 0\n"None" : 0';
    expect(drawn(zero)).toHaveLength(4);
    const { slices } = laidOut(zero);
    expect(slices[3]!.end).toBe(2 * Math.PI);
    for (const each of slices.slice(4)) expect(each.start).toBe(each.end);
  });

  it("F-639: nothing lies outside the picture, and no legend line or number lies on another", () => {
    let seed = 3;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const words = ["Logs", "Old system backups kept for a rollback", "Downloads", "Photos", "x"];
    const sources = [DISK, FOLDERS];
    for (let trial = 0; trial < 200; trial += 1) {
      const count = 1 + Math.floor(random() * MAX_MERMAID_SLICES);
      const lines = Array.from(
        { length: count },
        (_, at) =>
          `"${words[Math.floor(random() * words.length)]} ${at}" : ${Math.floor(random() * 500)}.${Math.floor(random() * 10)}`,
      );
      sources.push(["pie title A pie made from a seed", ...lines].join("\n"));
    }
    for (const source of sources) {
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) {
        expect(answer.why, source).toBe("parse");
        continue;
      }
      const layout = laidOut(source);
      expect(pieProblems(layout), source).toEqual([]);
      for (const slice of layout.slices)
        if (slice.number)
          for (const other of layout.slices)
            if (other !== slice && other.number)
              expect(
                slice.number.x + slice.number.w <= other.number.x ||
                  other.number.x + other.number.w <= slice.number.x ||
                  slice.number.y + slice.number.h <= other.number.y ||
                  other.number.y + other.number.h <= slice.number.y,
              ).toBe(true);
    }
  });

  it("F-639: a picture with a legend line on another, a number on a legend line, or anything outside it is refused", () => {
    const good = laidOut(FOLDERS);
    expect(pieProblems(good)).toEqual([]);
    const copy = (): PieLayout => structuredClone(good);
    const onEach = copy();
    onEach.slices[1]!.entry = { ...onEach.slices[0]!.entry };
    expect(pieProblems(onEach)).toContain("legend lines 0 and 1 overlap");
    const onLegend = copy();
    onLegend.slices[0]!.number = { ...onLegend.slices[2]!.entry, w: 10, h: 10 };
    expect(pieProblems(onLegend)).toContain("number of slice 0 on legend line 2");
    const outside = copy();
    outside.slices[3]!.entry = { ...outside.slices[3]!.entry, x: outside.width - 10 };
    expect(pieProblems(outside)).toContain("legend line 3 outside the picture");
    const numbers = copy();
    numbers.slices[1]!.number = { ...numbers.slices[0]!.number! };
    expect(pieProblems(numbers)).toContain("numbers of slices 0 and 1 overlap");
    const titled = copy();
    titled.slices[0]!.number = { ...titled.title!.box, w: 8, h: 8 };
    expect(pieProblems(titled)).toContain("number of slice 0 on the title");
  });

  it("F-639: a label is wrapped to the legend's width at its spaces, a word longer than a line broken", () => {
    expect(wrap("Photos from the family archive", 100, (t) => t.length * 7)).toEqual([
      "Photos from",
      "the family",
      "archive",
    ]);
    expect(wrap("x".repeat(30), 70, (t) => t.length * 7)).toEqual([
      "x".repeat(10),
      "x".repeat(10),
      "x".repeat(10),
    ]);
  });

  it("F-639: a label is text, a character that turns the direction shown as its code, and no style, link or directive is honoured", () => {
    const source = [
      '%%{init: {"theme": "forest", "themeVariables": {"pie1": "url(#x)"}}}%%',
      'pie title <a href="javascript:alert(1)">Disk</a>',
      '    "<script>alert(1)</script>" : 3',
      '    "Paid \u202e321\u202c in full" : 2',
      '    "<style>@import url(https://elsewhere.example.com/a.css)</style>" : 1',
    ].join("\n");
    const answer = drawDiagram(source, {}, measure);
    if (!answer.drawn) throw new Error(`refused: ${answer.why}`);
    expect(answer.svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(answer.svg).toContain("Paid ⟨U+202E⟩321⟨U+202C⟩ in full");
    expect(answer.svg).not.toContain("\u202e");
    // And so the page is handed it, to say and to show in its table.
    expect(answer.pie!.slices[1]!.label).toBe("Paid ⟨U+202E⟩321⟨U+202C⟩ in full");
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
      "cx",
      "cy",
      "r",
      "rx",
      "points",
      "fill",
      "stroke",
      "stroke-width",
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
    // The directive changes nothing: the same picture as without it.
    const without = drawDiagram(source.split("\n").slice(1).join("\n"), {}, measure);
    expect(without.drawn && without.svg).toBe(answer.svg);
  });

  it("F-639: the same source draws the same picture, in the chart's colours, and says what it is", () => {
    const colours = {
      chart1: "rgb(1, 2, 3)",
      chart2: "rgb(4, 5, 6)",
      chart8: "url(#x)",
    };
    const first = drawDiagram(FOLDERS, colours, measure);
    expect(drawDiagram(FOLDERS, colours, measure)).toEqual(first);
    if (!first.drawn) throw new Error("drawn");
    expect(first.label).toBe(
      "Pie chart: Where the space goes on the archive server, by folder and year",
    );
    expect(first.svg).toContain('fill="rgb(1, 2, 3)"');
    expect(first.svg).toContain('fill="rgb(4, 5, 6)"');
    // A colour that isn't an rgb() value is the app's own.
    expect(first.svg).not.toContain("url(");
    const untitled = drawDiagram('pie\n"Logs" : 1\n"Images" : 2', {}, measure);
    expect(untitled.drawn && untitled.label).toBe("Pie chart of Logs and Images");
    const fronted = drawDiagram('---\ntitle: Disk use\n---\npie\n"Logs" : 1', {}, measure);
    expect(fronted.drawn && fronted.label).toBe("Pie chart: Disk use");
  });
});

describe("a pie chart under the fit rule", () => {
  it("F-639: a pie is shown whole like any diagram, and offers Open larger where that draws its words small", () => {
    // A pie whose title fills the width it wraps at is the widest a pie draws: at a phone's 342
    // pixels it reads at its size, at 320's 272 it falls below the line and offers Open larger. The
    // report's two-slice pie never does.
    const width = (source: string) => {
      const answer = drawDiagram(source, {}, measure);
      if (!answer.drawn) throw new Error("drawn");
      return answer.width;
    };
    const wide = 'pie title Space on the archive server, by the year\n"Logs" : 40\n"Images" : 35';
    expect(offersLarger(fitScale(width(DISK), 272))).toBe(false);
    expect(offersLarger(fitScale(width(FOLDERS), 530))).toBe(false);
    expect(offersLarger(fitScale(width(wide), 342))).toBe(false);
    expect(offersLarger(fitScale(width(wide), 272))).toBe(true);
    expect(width(wide) * fitScale(width(wide), 272)).toBeCloseTo(272);
  });
});

describe("a pie chart's data for the page", () => {
  afterEach(() => {
    vi.doUnmock("@clawtrate/core");
    vi.resetModules();
  });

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

  it("F-639: the worker hands each slice's label, value, share, angles and legend line, and the page takes them", async () => {
    const answer = drawDiagram(DISK, {}, measure);
    if (!answer.drawn) throw new Error("drawn");
    expect(answer.pie!.slices.map(({ label, value, share }) => [label, value, share])).toEqual([
      ["Logs", "40", "53.3%"],
      ["Images", "35", "46.7%"],
    ]);
    expect(answer.pie).toEqual(pieData(layoutPie(parsePie(DISK), measure)));
    const drawn = await drawInWorker(
      "s",
      "{}",
      () => true,
      () => standIn(answer),
    );
    expect(drawn).toMatchObject({ status: "drawn", pie: answer.pie, height: answer.height });
  });

  it("F-639: the page refuses a pie's data that isn't a pie's: too many slices, a number that isn't one, a line outside the picture, a label past its bound", async () => {
    const answer = drawDiagram(FOLDERS, {}, measure);
    if (!answer.drawn) throw new Error("drawn");
    const { width, height } = answer;
    const pie = answer.pie!;
    expect(checkedPie(pie, width, height)).toEqual(pie);
    const slice = pie.slices[0]!;
    for (const bad of [
      null,
      "pie",
      { ...pie, cx: Number.NaN },
      { ...pie, slices: [] },
      { ...pie, slices: Array(MAX_MERMAID_SLICES + 1).fill(slice) },
      { ...pie, slices: [{ ...slice, end: Number.POSITIVE_INFINITY }] },
      { ...pie, slices: [{ ...slice, entry: { ...slice.entry, x: width } }] },
      { ...pie, slices: [{ ...slice, label: "x".repeat(MAX_MERMAID_LABEL_CHARS * 10 + 1) }] },
      { ...pie, slices: [{ ...slice, value: 42 }] },
      { ...pie, title: 7 },
    ])
      expect(checkedPie(bad, width, height)).toBeNull();
    expect(
      await drawInWorker(
        "s",
        "{}",
        () => true,
        () => standIn({ ...answer, pie: { ...pie, r: "x" } }),
      ),
    ).toEqual({ status: "refused", why: MERMAID_WORDS.why.bound });
  });

  it("F-639: the worker refuses a pie's picture past its length, as any diagram's", async () => {
    vi.doMock("@clawtrate/core", async (original) => ({
      ...(await original<typeof Core>()),
      MAX_MERMAID_SVG_CHARS: 2_000,
    }));
    vi.resetModules();
    const capped = await import("../src/work/mermaid/diagram.ts");
    expect(capped.drawDiagram(FOLDERS, {}, measure)).toEqual({
      drawn: false,
      why: "bound",
      line: null,
    });
    const whole = drawDiagram(FOLDERS, {}, measure);
    expect(whole.drawn && whole.svg.length).toBeGreaterThan(2_000);
  });

  it("F-639: the worker refuses a pie's picture past its size, as any diagram's", async () => {
    vi.doMock("@clawtrate/core", async (original) => ({
      ...(await original<typeof Core>()),
      MAX_MERMAID_PICTURE_PX: 300,
    }));
    vi.resetModules();
    const capped = await import("../src/work/mermaid/diagram.ts");
    expect(capped.drawDiagram(FOLDERS, {}, measure)).toEqual({
      drawn: false,
      why: "bound",
      line: null,
    });
    const whole = drawDiagram(FOLDERS, {}, measure);
    expect(whole.drawn && whole.height).toBeGreaterThan(300);
  });
});
