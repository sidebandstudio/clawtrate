// What a person copies from rendered Markdown pastes with its form (#1370, F-641): the clean HTML form
// built from the parsed Markdown and from a table's cells, a fixed list of plain kinds and
// nothing else; its bound; and the clipboard given both forms, or the plain text exactly as ever.
// A selection's form is built from what the reader drew, so a browser proves it
// (visual/copy-keeps-its-form.visual.spec.ts).
import {
  MAX_COPY_BUILD_MS,
  MAX_COPY_FORM_MS,
  MAX_COPY_HTML_CHARS,
  MAX_TABLE_COLUMNS,
  MAX_XLSX_CELL_CHARS,
} from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../src/clipboard.ts";
import type * as Chart from "../src/work/chart.ts";
import { buildInWorker, formFor } from "../src/work/copy-form.ts";
import type { OfficeWorker } from "../src/work/docx/worker.ts";
import {
  htmlOfMarkdown,
  htmlOfSelection,
  htmlTable,
  MAX_RICH_COPY_CHARS,
  webAddress,
} from "../src/rich-copy.ts";

/** Whether building a clean form fails: every path writes its text through the same step. */
const failing = vi.hoisted(() => ({ on: false }));
vi.mock("../src/work/chart.ts", async (actual) => {
  const chart = await actual<typeof Chart>();
  return {
    ...chart,
    shownText: (text: string) => {
      if (failing.on) throw new RangeError("Maximum call stack size exceeded");
      return chart.shownText(text);
    },
  };
});

/** A report with every plain kind, and every hostile thing a bot's Markdown can hold. */
const HOSTILE = [
  "# Disk report",
  "",
  "The volume is **82% full**, *mostly* ~~logs~~ and `cache/`.",
  "",
  "<script>alert(1)</script>",
  "",
  "<style>body{color:red}</style>",
  "",
  'A picture <img src="x" onerror="alert(1)"> inline.',
  "",
  "[run](javascript:alert(1)) and [site](https://example.com/a?b=1&c=2) and [mail](mailto:a@example.org) and [who](https://user:pw@example.com/)",
  "",
  "![chart](data:image/png;base64,AAAA) ![remote](https://elsewhere.example.com/x.png)",
  "",
  "Paid \u202e321\u202c in full",
  "",
  "- [x] done",
  "- [ ] not",
  "",
  "> quoted",
  "",
  "| a | b |",
  "| - | - |",
  "| <table><tr><td>x</td></tr></table> | 2 |",
  "",
  "```mermaid",
  "flowchart TD",
  "  A --> B",
  "```",
  "",
  "line one  ",
  "line two",
  "",
  "---",
].join("\n");

describe("a Markdown file's clean form", () => {
  it("F-641: it is the plain kinds alone: no script, style, handler, picture, frame or address but a checked web one", () => {
    expect(htmlOfMarkdown(HOSTILE)).toBe(
      [
        "<h1>Disk report</h1>",
        "<p>The volume is <strong>82% full</strong>, <em>mostly</em> <del>logs</del> and <code>cache/</code>.</p>",
        "<p>A picture  inline.</p>",
        '<p>run and <a href="https://example.com/a?b=1&amp;c=2">site</a> and mail (a@example.org) and who</p>',
        "<p>chart remote</p>",
        "<p>Paid ⟨U+202E⟩321⟨U+202C⟩ in full</p>",
        "<ul><li>[x] done</li><li>[ ] not</li></ul>",
        "<blockquote><p>quoted</p></blockquote>",
        "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>x</td><td>2</td></tr></tbody></table>",
        "<pre><code>flowchart TD\n  A --&gt; B</code></pre>",
        "<p>line one<br>line two</p>",
        "<hr>",
      ].join(""),
    );
    const html = htmlOfMarkdown(HOSTILE)!;
    // None of the page's or the source's own: no attribute at all but a link's address.
    expect(
      [...html.matchAll(/<[a-z0-9]+(\s[^>]*)?>/g)].filter(
        (each) => each[1] && !/^ href="/.test(each[1]),
      ),
    ).toEqual([]);
    expect(html).not.toMatch(
      /style|class=|id=|on[a-z]+=|javascript:|data:|<img|<script|<iframe|elsewhere/,
    );
  });

  it("F-641: headings, lists in order with their start, nested ones, tight and loose items, and code by its language", () => {
    expect(htmlOfMarkdown("## Two\n\n###### Six")).toBe("<h2>Two</h2><h6>Six</h6>");
    expect(htmlOfMarkdown("3. three\n4. four")).toBe(
      '<ol start="3"><li>three</li><li>four</li></ol>',
    );
    expect(htmlOfMarkdown("1. one\n\n2. two")).toBe(
      "<ol><li><p>one</p></li><li><p>two</p></li></ol>",
    );
    expect(htmlOfMarkdown("- a\n  - b\n- c")).toBe(
      "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>",
    );
    expect(htmlOfMarkdown('```js\nconst a = "<b>";\n```')).toBe(
      "<pre><code>const a = &quot;&lt;b&gt;&quot;;</code></pre>",
    );
  });

  it("F-641: an ordered list keeps its start, 0 too, and a reference link its definition's address, checked as any link's", () => {
    expect(htmlOfMarkdown("0. zero\n1. one")).toBe('<ol start="0"><li>zero</li><li>one</li></ol>');
    expect(
      htmlOfMarkdown(
        [
          "[site][s], [run][r], [same] and ![chart][s]",
          "",
          "[s]: https://example.com/a",
          "[r]: javascript:alert(1)",
          "[same]: https://example.org/one",
          "[same]: https://example.org/two",
        ].join("\n"),
      ),
    ).toBe(
      '<p><a href="https://example.com/a">site</a>, run, <a href="https://example.org/one">same</a> and chart</p>',
    );
  });

  it("#8941: a link to a file or an email address keeps where it goes after its words, as in the chat", () => {
    expect(
      htmlOfMarkdown(
        "[auth.ts](/srv/ada/app/auth.ts:42), [the plan][p] and [Ada](mailto:ada@example.com)\n\n[p]: <docs/the plan.md>",
      ),
    ).toBe(
      "<p>auth.ts (<code>/srv/ada/app/auth.ts:42</code>), the plan (<code>docs/the plan.md</code>) and Ada (ada@example.com)</p>",
    );
    expect(
      htmlOfMarkdown(
        "[`src/auth.ts:42`](src/auth.ts#L42), ada@example.com, [plan](clawtrate://file/e/t/f)",
      ),
    ).toBe("<p><code>src/auth.ts:42</code>, ada@example.com, plan</p>");
  });

  it("F-641: a link keeps only a whole http or https address, with no user name or password", () => {
    expect(webAddress("https://example.com/x")).toBe("https://example.com/x");
    expect(webAddress("http://example.org")).toBe("http://example.org/");
    for (const each of [
      "javascript:alert(1)",
      "data:text/html,<b>",
      "mailto:a@example.org",
      "file:///etc/passwd",
      "/relative",
      "https://user@example.com/",
      "https://user:pw@example.com/",
      "",
      null,
    ])
      expect(webAddress(each)).toBeNull();
    expect(htmlOfMarkdown('[x](https://example.com/"onmouseover="alert(1))')).toBe(
      '<p><a href="https://example.com/%22onmouseover=%22alert(1)">x</a></p>',
    );
  });

  it("F-641: past the length the preview is parsed at, there is no clean form and a copy is its whole plain text", () => {
    const at = "a".repeat(MAX_RICH_COPY_CHARS);
    expect(htmlOfMarkdown(at)).toBe(`<p>${at}</p>`);
    expect(htmlOfMarkdown(`${at}b`)).toBeNull();
    expect(htmlOfSelection({} as DocumentFragment, `${at}b`)).toBeNull();
  });
});

describe("a Markdown file nested deeper than the preview draws", () => {
  it("F-641: has no clean form, found before it is parsed, and copies its text", async () => {
    // Parsed, 10,000 quotation markers throw; 5,000 list markers take seconds, then throw.
    for (const deep of ["> ".repeat(10_000) + "x", "- ".repeat(5_000) + "x"]) {
      const began = performance.now();
      expect(htmlOfMarkdown(deep)).toBeNull();
      expect(performance.now() - began).toBeLessThan(1_000);
    }
    // At the preview's own bound, the form is built.
    expect(htmlOfMarkdown(`${"> ".repeat(32)}x`)).toBe(
      `${"<blockquote>".repeat(32)}<p>x</p>${"</blockquote>".repeat(32)}`,
    );
  });
});

describe("the clean form's own bound", () => {
  it("F-641: a clean form longer than one copy carries is none, and the copy is its plain text", () => {
    // A table of one cell is 48 characters of markup around the cell's text. The clock held
    // still, so only this bound, not the build's time, decides.
    const at = "a".repeat(MAX_COPY_HTML_CHARS - 48);
    const still = vi.spyOn(performance, "now").mockReturnValue(0);
    expect(htmlTable(null, [[at]])).toHaveLength(MAX_COPY_HTML_CHARS);
    expect(htmlTable(null, [[`${at}a`]])).toBeNull();
    still.mockRestore();
    // A table of many small cells: its source within what is read, its form past what is carried.
    const rows = Array.from({ length: 56_000 }, () => "|a|").join("\n");
    const source = `|h|\n|-|\n${rows}`;
    expect(source.length).toBeLessThan(MAX_RICH_COPY_CHARS);
    expect(htmlOfMarkdown(source)).toBeNull();
    expect(htmlOfMarkdown(`|h|\n|-|\n${rows.slice(0, 4 * 1_000)}`)).toMatch(/^<table>/);
    // Parsing 56,000 rows takes seconds under a full run's load: a size test, given the time.
  }, 30_000);
});

describe("a table's cells' clean form", () => {
  // The clock held still: only the form, not the build's time, decides here.
  beforeEach(() => void vi.spyOn(performance, "now").mockReturnValue(0));
  afterEach(() => vi.restoreAllMocks());

  it("F-636 F-641: cells copied are a table beside their tab-separated text, a heading row when the copy has one", () => {
    expect(
      htmlTable(null, [
        ["Boards", "2"],
        ["Sign <b>", "a\nb"],
      ]),
    ).toBe(
      "<table><tbody><tr><td>Boards</td><td>2</td></tr><tr><td>Sign &lt;b&gt;</td><td>a<br>b</td></tr></tbody></table>",
    );
    expect(htmlTable(["Item", "Cost"], [["Boards", "64.00"]])).toBe(
      "<table><thead><tr><th>Item</th><th>Cost</th></tr></thead><tbody><tr><td>Boards</td><td>64.00</td></tr></tbody></table>",
    );
    expect(htmlTable(null, [["Paid \u202e321"]])).toBe(
      "<table><tbody><tr><td>Paid ⟨U+202E⟩321</td></tr></tbody></table>",
    );
  });

  it("#1633: Copy stops partway through a long heading row when time runs out", () => {
    const head = ["", "last"];
    const last = vi.fn(() => "last");
    Object.defineProperty(head, 1, { get: last });
    // Time runs out as the first cell is read.
    Object.defineProperty(head, 0, {
      get() {
        vi.mocked(performance.now).mockReturnValue(MAX_COPY_BUILD_MS + 1);
        return "a".repeat(MAX_XLSX_CELL_CHARS);
      },
    });
    expect(htmlTable(head, [])).toBeNull();
    expect(last).not.toHaveBeenCalled();
  });

  it("#1633: a line break across two parts of a long cell still pastes as one break", () => {
    const prefix = "a".repeat(8_191);
    expect(htmlTable(null, [[`${prefix}\r\n&`]])).toBe(
      `<table><tbody><tr><td>${prefix}<br>&amp;</td></tr></tbody></table>`,
    );
  });

  it("#1514: an empty cell keeps its row in a copied HTML column", () => {
    expect(htmlTable(null, [[""]])).toBe("<table><tbody><tr><td></td></tr></tbody></table>");
    expect(htmlTable(null, [[""], ["A"]])).toBe(
      "<table><tbody><tr><td></td></tr><tr><td>A</td></tr></tbody></table>",
    );
    expect(htmlTable(null, [["A"], [""], ["B"]])).toBe(
      "<table><tbody><tr><td>A</td></tr><tr><td></td></tr><tr><td>B</td></tr></tbody></table>",
    );
    expect(htmlTable(null, [["A"], [""]])).toBe(
      "<table><tbody><tr><td>A</td></tr><tr><td></td></tr></tbody></table>",
    );
  });
});

describe("the clipboard", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A clipboard that keeps what it was given. */
  function stand() {
    const given: { text?: string; items?: Record<string, Blob> } = {};
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (text: string) => void (given.text = text),
        write: async (items: Array<{ items: Record<string, Blob> }>) =>
          void (given.items = items[0]!.items),
      },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        items: Record<string, Blob>;
        constructor(items: Record<string, Blob>) {
          this.items = items;
        }
      },
    );
    return given;
  }

  it("F-641: a copy without a clean form is its plain text alone, exactly as ever", async () => {
    const given = stand();
    expect(await copyText("# Disk report\n\nThe volume")).toBe("copied");
    expect(given).toEqual({ text: "# Disk report\n\nThe volume" });
    const none = stand();
    expect(await copyText("plain", null)).toBe("copied");
    expect(none).toEqual({ text: "plain" });
  });

  it("#1633: Copy stops escaping a row past the HTML limit and keeps all its plain text", async () => {
    const given = stand();
    const row = Array.from({ length: MAX_TABLE_COLUMNS }, () => "&".repeat(5_000));
    row[row.length - 1] = "last";
    const plain = row.join("\t");
    expect(plain.length).toBeLessThan(MAX_COPY_HTML_CHARS);
    const last = vi.fn(() => "last");
    Object.defineProperty(row, row.length - 1, { get: last });
    const still = vi.spyOn(performance, "now").mockReturnValue(0);
    const html = htmlTable(null, [row]);
    still.mockRestore();
    expect(last).not.toHaveBeenCalled();
    expect(await copyText(plain, html)).toBe("copied");
    expect(given).toEqual({ text: plain });
  });

  it("F-641: when the write with both forms rejects, the plain text still lands, as ever", async () => {
    const given = stand();
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (text: string) => void (given.text = text),
        write: async () => {
          throw new DOMException("refused", "NotAllowedError");
        },
      },
    });
    expect(await copyText("# Disk report", "<h1>Disk report</h1>")).toBe("copied");
    expect(given).toEqual({ text: "# Disk report" });
  });

  it("F-641: a copy event the page's listener never heard leaves nothing taken as copied", async () => {
    const given = stand();
    // A page whose copy runs but never reaches the listener (a copy to another document, say).
    vi.stubGlobal("document", {
      addEventListener() {},
      removeEventListener() {},
      execCommand: () => true,
    });
    expect(await copyText("# Disk report", "<h1>Disk report</h1>")).toBe("copied");
    expect(Object.keys(given.items!).sort()).toEqual(["text/html", "text/plain"]);
    // Heard, it is the copy: both forms in the event's own data, nothing else written.
    const data: Record<string, string> = {};
    const heard = stand();
    let listener: ((event: unknown) => void) | null = null;
    vi.stubGlobal("document", {
      addEventListener: (_: string, each: (event: unknown) => void) => (listener = each),
      removeEventListener() {},
      execCommand: () => {
        listener?.({
          clipboardData: { setData: (type: string, value: string) => (data[type] = value) },
          preventDefault() {},
          stopImmediatePropagation() {},
        });
        return true;
      },
    });
    expect(await copyText("# Disk report", "<h1>Disk report</h1>")).toBe("copied");
    expect(data).toEqual({ "text/plain": "# Disk report", "text/html": "<h1>Disk report</h1>" });
    expect(heard).toEqual({});
  });

  describe("when building a clean form fails", () => {
    afterEach(() => void (failing.on = false));

    it("F-641: in each of its paths, the form is none and the copy is its plain text", async () => {
      failing.on = true;
      // The head's Copy of a Markdown file in Preview.
      const file = stand();
      expect(await copyText("# Disk report", htmlOfMarkdown("# Disk report"))).toBe("copied");
      expect(file).toEqual({ text: "# Disk report" });
      // A selection of rendered Markdown: its text, as the page's copy of it gives it.
      const text = { nodeType: 3, textContent: "Disk report", parentNode: null };
      const fragment = { nodeType: 11, firstChild: text, childNodes: [text] };
      expect(htmlOfSelection(fragment as unknown as DocumentFragment, "Disk report")).toBeNull();
      // A table's cells.
      const cells = stand();
      expect(await copyText("Boards\t2", htmlTable(null, [["Boards", "2"]]))).toBe("copied");
      expect(cells).toEqual({ text: "Boards\t2" });
    });
  });

  it("F-641: a file nested past what the preview draws copies its text from the head's Copy", async () => {
    const deep = "> ".repeat(10_000) + "x";
    const given = stand();
    expect(await copyText(deep, htmlOfMarkdown(deep))).toBe("copied");
    expect(given).toEqual({ text: deep });
  });

  it("F-641: with a clean form, both go: the plain text unchanged, the HTML beside it", async () => {
    const given = stand();
    expect(await copyText("# Disk report", "<h1>Disk report</h1>")).toBe("copied");
    expect(given.text).toBeUndefined();
    expect(Object.keys(given.items!).sort()).toEqual(["text/html", "text/plain"]);
    expect(await given.items!["text/plain"]!.text()).toBe("# Disk report");
    expect(await given.items!["text/html"]!.text()).toBe("<h1>Disk report</h1>");
  });
});

describe("the head's Copy's form, built off the page's thread", () => {
  afterEach(() => vi.useRealTimers());

  /** A worker that answers as told, and says whether it was ended. */
  function worker(answer: (text: string) => { ok: boolean; doc?: string | null } | "never") {
    const seen = { made: 0, ended: 0, text: "" };
    const make = (): OfficeWorker<string | null> => {
      seen.made += 1;
      const stand: OfficeWorker<string | null> = {
        onmessage: null,
        onmessageerror: null,
        onerror: null,
        postMessage(message) {
          seen.text = new TextDecoder().decode(message);
          const said = answer(seen.text);
          if (said !== "never")
            queueMicrotask(() =>
              stand.onmessage?.({ data: said } as MessageEvent<{
                ok: boolean;
                doc?: string | null;
              }>),
            );
        },
        terminate: () => void (seen.ended += 1),
      };
      return stand;
    };
    return { make, seen };
  }

  it("F-641: is the worker's answer for the text, and the worker is ended", async () => {
    const { make, seen } = worker((text) => ({ ok: true, doc: htmlOfMarkdown(text) }));
    expect(await buildInWorker("# Disk report", () => true, make)).toBe("<h1>Disk report</h1>");
    expect(seen).toEqual({ made: 1, ended: 1, text: "# Disk report" });
  });

  it("F-641: is none when the worker fails, has no form, or passes its deadline, and the worker is ended", async () => {
    for (const said of [{ ok: false }, { ok: true, doc: null }]) {
      const { make, seen } = worker(() => said);
      expect(await buildInWorker("# Disk report", () => true, make)).toBeNull();
      expect(seen.ended).toBe(1);
    }
    vi.useFakeTimers();
    const { make, seen } = worker(() => "never");
    const form = buildInWorker("# Disk report", () => true, make);
    await vi.advanceTimersByTimeAsync(MAX_COPY_FORM_MS - 1);
    expect(seen.ended).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await form).toBeNull();
    expect(seen.ended).toBe(1);
  });

  it("F-641: on files slow to parse and to draw, the press compares and the build is handed to the worker, each within 50 ms", async () => {
    // The proof of the press's bound: no page is needed, and a page that draws such a file is too
    // busy on a slow machine to take a press steadily (visual/copy-keeps-its-form.visual.spec.ts).
    // Parsed on the page's thread these take seconds (14.7 s and about 10 s here).
    for (const text of [
      Array.from({ length: 3_970 }, () => "- ".repeat(32) + "x").join("\n"),
      "*a ".repeat(5_000) + "x" + " a*".repeat(5_000),
    ]) {
      const { make, seen } = worker(() => "never");
      let began = performance.now();
      const form = buildInWorker(text, () => false, make);
      expect(performance.now() - began, "handing the text to the worker, in ms").toBeLessThan(50);
      expect(seen.text).toBe(text);
      // The press: the form kept for exactly this text, or none; nothing is built.
      began = performance.now();
      expect(formFor(null, text)).toBeNull();
      expect(formFor({ text: `${text} `, html: "<p>other</p>" }, text)).toBeNull();
      expect(formFor({ text, html: "<p>kept</p>" }, text)).toBe("<p>kept</p>");
      expect(performance.now() - began, "the press's decision, in ms").toBeLessThan(50);
      void form;
    }
  });

  it("F-641: past the length the preview is parsed at, no worker is started", async () => {
    const { make, seen } = worker(() => ({ ok: true, doc: "<p>x</p>" }));
    expect(await buildInWorker("a".repeat(MAX_RICH_COPY_CHARS + 1), () => true, make)).toBeNull();
    expect(seen.made).toBe(0);
  });
});

describe("a clean form built on the page's thread", () => {
  afterEach(() => vi.restoreAllMocks());

  it("F-641: a table's cells' form taking longer than its time is none, and the copy is its text", async () => {
    const rows = Array.from({ length: 100 }, (_, at) => [`row ${at}`, "2"]);
    const still = vi.spyOn(performance, "now").mockReturnValue(0);
    expect(htmlTable(null, rows)).toMatch(/^<table>/);
    still.mockRestore();
    // A clock that moves on by a millisecond each time it is read.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1));
    expect(htmlTable(null, rows.slice(0, MAX_COPY_BUILD_MS - 2))).toMatch(/^<table>/);
    expect(htmlTable(null, rows)).toBeNull();
  });

  it("F-641: a selection's form taking longer than its time is none, and the copy is its text", () => {
    // A selected part of 100 paragraphs, as the page's nodes give them.
    const paragraph = (at: number) => {
      const text = { nodeType: 3, textContent: `Line ${at}`, parentNode: null };
      return {
        nodeType: 1,
        tagName: "P",
        getAttribute: () => null,
        hasAttribute: () => false,
        classList: { contains: () => false },
        childNodes: [text],
      };
    };
    const part = (count: number) => {
      const childNodes = Array.from({ length: count }, (_, at) => paragraph(at));
      return { nodeType: 11, firstChild: childNodes[0], childNodes } as unknown as DocumentFragment;
    };
    const still = vi.spyOn(performance, "now").mockReturnValue(0);
    expect(htmlOfSelection(part(100), "Line")).toMatch(/^<p>Line 0<\/p>/);
    still.mockRestore();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1));
    expect(htmlOfSelection(part(MAX_COPY_BUILD_MS - 2), "Line")).toMatch(/^<p>Line 0<\/p>/);
    expect(htmlOfSelection(part(100), "Line")).toBeNull();
  });
});
