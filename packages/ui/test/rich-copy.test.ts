// What a person copies from rendered Markdown pastes with its form (#1370): the clean HTML form
// built from the parsed Markdown and from a table's cells, a fixed list of plain kinds and
// nothing else; its bound; and the clipboard given both forms, or the plain text exactly as ever.
// A selection's form is built from what the reader drew, so a browser proves it
// (visual/copy-keeps-its-form.visual.spec.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../src/clipboard.ts";
import {
  htmlOfMarkdown,
  htmlOfSelection,
  htmlTable,
  MAX_RICH_COPY_CHARS,
  webAddress,
} from "../src/rich-copy.ts";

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
  it("#1370: it is the plain kinds alone: no script, style, handler, picture, frame or address but a checked web one", () => {
    expect(htmlOfMarkdown(HOSTILE)).toBe(
      [
        "<h1>Disk report</h1>",
        "<p>The volume is <strong>82% full</strong>, <em>mostly</em> <del>logs</del> and <code>cache/</code>.</p>",
        "<p>A picture  inline.</p>",
        '<p>run and <a href="https://example.com/a?b=1&amp;c=2">site</a> and mail and who</p>',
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

  it("#1370: headings, lists in order with their start, nested ones, tight and loose items, and code by its language", () => {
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

  it("#1370: a link keeps only a whole http or https address, with no user name or password", () => {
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

  it("#1370: past the length the preview is parsed at, there is no clean form and a copy is its whole plain text", () => {
    const at = "a".repeat(MAX_RICH_COPY_CHARS);
    expect(htmlOfMarkdown(at)).toBe(`<p>${at}</p>`);
    expect(htmlOfMarkdown(`${at}b`)).toBeNull();
    expect(htmlOfSelection({} as DocumentFragment, `${at}b`)).toBeNull();
  });
});

describe("a table's cells' clean form", () => {
  it("#1370: cells copied are a table beside their tab-separated text, a heading row when the copy has one", () => {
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

  it("#1370: a copy without a clean form is its plain text alone, exactly as ever", async () => {
    const given = stand();
    expect(await copyText("# Disk report\n\nThe volume")).toBe("copied");
    expect(given).toEqual({ text: "# Disk report\n\nThe volume" });
    const none = stand();
    expect(await copyText("plain", null)).toBe("copied");
    expect(none).toEqual({ text: "plain" });
  });

  it("#1370: with a clean form, both go: the plain text unchanged, the HTML beside it", async () => {
    const given = stand();
    expect(await copyText("# Disk report", "<h1>Disk report</h1>")).toBe("copied");
    expect(given.text).toBeUndefined();
    expect(Object.keys(given.items!).sort()).toEqual(["text/html", "text/plain"]);
    expect(await given.items!["text/plain"]!.text()).toBe("# Disk report");
    expect(await given.items!["text/html"]!.text()).toBe("<h1>Disk report</h1>");
  });
});
