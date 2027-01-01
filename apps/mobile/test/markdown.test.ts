import { threadLinkMarkdown } from "@clawtrate/core";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it, vi } from "vitest";
import { createSecrets } from "../src/host/secrets.ts";
import {
  besideLink,
  besideShown,
  carriesCredential,
  columnWidths,
  createStreamingMarkdown,
  inlineText,
  COLUMN_WIDTH,
  LINK_JOINER,
  linkPlace,
  openableUrl,
  parseMarkdown,
  sentThreadLinks,
  shownSource,
  spokenText,
  type Block,
  type Inline,
} from "../src/markdown.ts";

vi.mock("mdast-util-from-markdown", { spy: true });

// Private and link-local addresses are built from their parts, so no tracked file writes one
// out (test/addresses.test.ts).
const join4 = (...parts: number[]) => parts.join(".");
const join6 = (...groups: string[]) => groups.join(":");

/** The links of a one-paragraph message, in order. */
function links(markdown: string): Extract<Inline, { t: "link" }>[] {
  const [block] = parseMarkdown(markdown);
  if (block?.t !== "p") throw new Error("not a paragraph");
  return block.children.filter((node) => node.t === "link");
}

/** What VoiceOver reads for a one-paragraph message. */
function spoken(markdown: string, redact = (text: string) => text): string | null {
  const [block] = parseMarkdown(markdown);
  if (block?.t !== "p") throw new Error("not a paragraph");
  return spokenText(block.children, redact);
}

describe("the bot's markdown on iOS", () => {
  it("#8287: streaming fences match a full parse at every cut and after corrections", () => {
    const parse = createStreamingMarkdown();
    for (const reply of [
      "Before\n\n```ts\nconst a = 1;\n\n  b\n``\n```\n\nAfter",
      "~~~~~ lang\na\nb\nc\n~~~\n\nd\n~~~~~~\t\n```\na\nb\nc\nd\n```",
      "- list\n  ```\n  first\n  second\n  third\n  fourth\n  ```\n- next",
      "> 1. ~~~\r\n>    one\r\n>    two\r\n>    three\r\n>    ~~~\r\nnext",
      "  ````\n a\n  b\n   c\n\td\n   ````\n",
      "    ```\n    a\n    b\n    c\n    ```",
      "> ~~~\n> a\n> b\n> c\n>\n> \nno quote\n",
      "~~~\n\n\n\n\n\n~~~ more\n~~~\n",
      "[earlier][link]\n\n~~~\na\nb\nc\nd\n~~~\n\n[link]: https://example.com",
    ]) {
      for (let i = 0; i <= reply.length; i++) {
        const text = reply.slice(0, i);
        expect(parse(text), JSON.stringify(text)).toEqual(parseMarkdown(text));
      }
    }
    for (const text of ["~~~\na\nb\nc\nd", "~~~\nX\nb\nc\nd!", "~~~\na", "New **reply**"])
      expect(parse(text)).toEqual(parseMarkdown(text));
  });

  it("#8287: the parser reads the same amount on an append after 100 or 3,000 lines", () => {
    const read = vi.mocked(fromMarkdown);
    for (const n of [100, 3000]) {
      const parse = createStreamingMarkdown();
      const line = "const value = compute(input);\n";
      const text = "```ts\n" + line.repeat(n);
      parse(text);
      read.mockClear();
      expect(parse(text + "x")).toEqual([{ t: "code", text: line.repeat(n) + "x" }]);
      expect(read.mock.calls.map(([source]) => source)).toEqual(["```ts\n" + line.repeat(2) + "x"]);
    }
  });

  it("F-671: a copied link survives Markdown and the person's other formatting stays literal", () => {
    const link = { gateway: "a".repeat(64), key: "agent:otto:café and tea" };
    const written = threadLinkMarkdown(link, "A [long] `title` | here")!;
    const chip = { t: "thread", link, title: "A long title here" };
    expect(parseMarkdown(written)).toEqual([{ t: "p", children: [chip] }]);
    const rest = " **later** [Web](https://example.com) agent:otto:main";
    expect(sentThreadLinks(`${written}${rest}`)).toEqual([chip, { t: "text", text: rest }]);
    expect(sentThreadLinks(`\`${written}\``)).toBeNull();
    expect(sentThreadLinks("[old](clawtrate://thread/agent:otto:main)")).toBeNull();
    expect(sentThreadLinks("agent:otto:main")).toBeNull();
  });

  it("F-671: a copied caption keeps a literal Markdown character reference", () => {
    const link = { gateway: "a".repeat(64), key: "agent:otto:main" };
    const title = "Fish &amp; chips";
    const written = threadLinkMarkdown(link, title)!;
    const chip = { t: "thread", link, title };
    expect(parseMarkdown(`> ${written}`)).toEqual([
      { t: "quote", children: [{ t: "p", children: [chip] }] },
    ]);
    expect(sentThreadLinks(written)).toEqual([chip]);
    expect(links("[Fish &amp; chips](https://example.com)")[0]?.children).toEqual([
      { t: "text", text: "Fish & chips" },
    ]);
  });

  it("reads paragraphs, emphasis, strong, inline code and links", () => {
    expect(
      parseMarkdown(
        "Some *quiet* and **loud** words with `du -sh` and [a link](https://docs.example/a).",
      ),
    ).toEqual([
      {
        t: "p",
        children: [
          { t: "text", text: "Some " },
          { t: "em", children: [{ t: "text", text: "quiet" }] },
          { t: "text", text: " and " },
          { t: "strong", children: [{ t: "text", text: "loud" }] },
          { t: "text", text: " words with " },
          { t: "code", text: "du -sh" },
          { t: "text", text: " and " },
          {
            t: "link",
            url: "https://docs.example/a",
            host: "docs.example",
            plain: false,
            place: null,
            children: [{ t: "text", text: "a link" }],
          },
          { t: "text", text: "." },
        ],
      },
    ]);
  });

  it("reads lists, numbered lists, headings, code blocks, quotes, rules and tables", () => {
    const blocks = parseMarkdown(
      [
        "## Plan",
        "",
        "- one",
        "- two",
        "",
        "3. third",
        "4. fourth",
        "",
        "```sh",
        "du -sh /media",
        "```",
        "",
        "> quoted",
        "",
        "---",
        "",
        "| Folder | Size |",
        "| --- | --- |",
        "| movies | 1.2 TB |",
      ].join("\n"),
    );
    expect(blocks.map((block) => block.t)).toEqual([
      "h",
      "list",
      "list",
      "code",
      "quote",
      "rule",
      "table",
    ]);
    expect(blocks[1]).toMatchObject({ ordered: false, items: [[{ t: "p" }], [{ t: "p" }]] });
    expect(blocks[2]).toMatchObject({ ordered: true, start: 3 });
    expect(blocks[3]).toEqual({ t: "code", text: "du -sh /media" });
    expect(blocks[6]).toEqual({
      t: "table",
      header: [[{ t: "text", text: "Folder" }], [{ t: "text", text: "Size" }]],
      rows: [[[{ t: "text", text: "movies" }], [{ t: "text", text: "1.2 TB" }]]],
    });
  });

  it("keeps an address with a user name or password as its text", () => {
    for (const url of [
      "https://name@host.test/",
      "https://name:secret@host.test/",
      "https://na%40me:se%40cret@host.test/",
      "https://name%40corp.test@host.test/",
      "http://:secret@127.0.0.1/",
    ])
      expect(openableUrl(url), url).toBeNull();
    expect(parseMarkdown("[the notes](https://name:secret@host.test/)")).toEqual([
      { t: "p", children: [{ t: "text", text: "the notes" }] },
    ]);
    // An encoded @ in the host doesn't parse at all.
    expect(openableUrl("https://host.test%40other.test/")).toBeNull();
  });

  it("opens only http and https addresses that parse, and keeps any other as its text", () => {
    expect(openableUrl("https://a.example")?.href).toBe("https://a.example/");
    expect(openableUrl("http://127.0.0.1:9/x")?.host).toBe("127.0.0.1:9");
    for (const url of [
      "mailto:someone@example.com",
      "javascript:alert(1)",
      "file:///etc/hosts",
      "http://",
      "https://[oops",
      "tel:123",
    ])
      expect(openableUrl(url), url).toBeNull();
    expect(parseMarkdown("[run](javascript:alert(1))")).toEqual([
      { t: "p", children: [{ t: "text", text: "run" }] },
    ]);
    expect(parseMarkdown("Write [me](mailto:someone@example.com).")).toEqual([
      {
        t: "p",
        children: [
          { t: "text", text: "Write " },
          { t: "text", text: "me" },
          { t: "beside", text: " (someone@example.com)" },
          { t: "text", text: "." },
        ],
      },
    ]);
  });

  it("marks a link whose text is not its address, so the screen shows the host beside it", () => {
    const [hidden] = parseMarkdown("[the notes](https://elsewhere.example/n)");
    expect(hidden).toMatchObject({
      children: [{ t: "link", host: "elsewhere.example", plain: false }],
    });
    const [shown] = parseMarkdown(
      "[https://docs.example/a](https://docs.example/a) and https://b.example",
    );
    expect(shown).toMatchObject({
      children: [
        { t: "link", plain: true },
        { t: "text" },
        { t: "link", plain: true, host: "b.example" },
      ],
    });
    // Text that names another address is not its address.
    const [lying] = parseMarkdown("[https://bank.example](https://elsewhere.example)");
    expect(lying).toMatchObject({
      children: [{ t: "link", plain: false, host: "elsewhere.example" }],
    });
  });

  it("shows the host when the text differs from its address only in a path's case, a trailing slash or a query's case", () => {
    for (const [shown, target] of [
      ["http://127.0.0.1:47000/Notes", "http://127.0.0.1:47000/notes"],
      ["http://127.0.0.1:47000/notes", "http://127.0.0.1:47000/notes/"],
      ["http://127.0.0.1:47000/view?id=ABC", "http://127.0.0.1:47000/view?id=abc"],
    ]) {
      expect(parseMarkdown(`[${shown}](${target})`)[0]).toMatchObject({
        children: [{ t: "link", plain: false }],
      });
    }
  });

  it("shows nothing beside a link whose text is its address, and the host beside one whose text isn't", () => {
    const [plain, hidden, upper] = links(
      "See https://b.example/a, [the notes](https://elsewhere.example/n) and [HTTPS://B.EXAMPLE/](https://b.example/).",
    );
    expect(plain).toMatchObject({ plain: true, place: null });
    expect(besideLink(plain!)).toBeNull();
    expect(besideLink(hidden!)).toBe("elsewhere.example");
    // The same address in capitals is still its address.
    expect(besideLink(upper!)).toBeNull();
  });

  it("names this iPhone beside a loopback link and your network beside a local one, even when the text is the address", () => {
    const [loopback, preview, network] = links(
      `At http://127.0.0.1:8080/x, [the preview](http://localhost:8081/) and [the router](http://${join4(192, 168, 1, 1)}/).`,
    );
    expect(besideLink(loopback!)).toBe("this iPhone");
    expect(besideLink(preview!)).toBe("localhost:8081, this iPhone");
    expect(besideLink(network!)).toBe(`${join4(192, 168, 1, 1)}, your network`);
    expect(besideLink(links("At https://studio.local/x.")[0]!)).toBe("your network");
  });

  it("knows a loopback host in any spelling, IPv6 included", () => {
    for (const url of [
      "http://127.0.0.1/",
      `http://${join4(127, 8, 9, 10)}:1/`,
      "http://localhost/",
      "http://LOCALHOST./",
      "http://app.localhost/",
      "http://0.0.0.0:3000/",
      "http://0x7f.1/",
      "http://[::1]:3000/",
      "http://[::]/",
      "http://[::ffff:127.0.0.1]/",
    ])
      expect(linkPlace(new URL(url)), url).toBe("device");
  });

  it("knows the person's own network: every address that isn't global unicast, .local and a name without a dot", () => {
    for (const url of [
      `http://${join4(10, 0, 0, 5)}/`,
      `http://${join4(172, 16, 0, 1)}/`,
      `http://${join4(172, 31, 255, 1)}/`,
      `http://${join4(192, 168, 1, 20)}:8080/`,
      `http://${join4(169, 254, 3, 4)}/`,
      `http://${join4(100, 64, 0, 1)}/`,
      `http://${join4(100, 127, 255, 1)}/`,
      `http://[::ffff:${join4(192, 168, 1, 20)}]/`,
      `http://[${join6("fd12", "", "1")}]/`,
      `http://[${join6("fe80", "", "1")}]/`,
      "http://studio.local/",
      "http://studio.local./",
      "http://nas:5000/",
      "http://nas./",
      // Every other address that isn't global unicast: documentation, benchmarking, reserved,
      // multicast and broadcast, IPv4 written as IPv6, and IPv6 documentation, NAT64 and 6to4.
      "http://192.0.2.1/",
      `http://${join4(198, 18, 0, 1)}/`,
      `http://${join4(198, 19, 255, 1)}/`,
      "http://203.0.113.9/",
      `http://${join4(240, 0, 0, 1)}/`,
      `http://${join4(224, 0, 0, 251)}/`,
      `http://${join4(255, 255, 255, 255)}/`,
      `http://${join4(192, 0, 0, 8)}/`,
      "http://[::ffff:192.0.2.1]/",
      `http://[${join6("fd00", "", "1")}]/`,
      "http://[2001:db8::1]/",
      `http://[${join6("64", "ff9b", "", "c000", "201")}]/`,
      `http://[${join6("2002", "c000", "201", "", "1")}]/`,
      "http://[3fff::1]/",
      `http://[${join6("ff02", "", "1")}]/`,
    ])
      expect(linkPlace(new URL(url)), url).toBe("network");
    for (const url of [
      "https://docs.example/",
      // Just past the private 172.16/12 range and the shared 100.64/10 one.
      `http://${join4(172, 32, 0, 1)}/`,
      `http://${join4(100, 128, 0, 1)}/`,
      // Just past benchmarking, and the two globally reachable addresses in 192.0.0/24.
      `http://${join4(198, 20, 0, 1)}/`,
      `http://${join4(192, 0, 0, 9)}/`,
      `http://${join4(192, 0, 0, 10)}/`,
      // Global IPv6, and the entries in 2001::/23 marked globally reachable.
      `http://[${join6("2606", "4700", "", "1111")}]/`,
      `http://[${join6("2001", "4", "112", "", "1")}]/`,
      `http://[${join6("2001", "1", "", "1")}]/`,
      // A name that starts like an address is a name.
      "https://100.64.example/",
      "https://local.example/",
    ])
      expect(linkPlace(new URL(url)), url).toBeNull();
  });

  it("shows a look-alike host in ASCII, so it shows as one, even when the text is the address", () => {
    // A Cyrillic letter in place of a Latin "a".
    const lookalike = "b\u0430nk.example";
    const [written, hidden] = links(
      `Sign in at https://${lookalike}/login or [your bank](https://${lookalike}/).`,
    );
    expect(written).toMatchObject({
      url: "https://xn--bnk-6cd.example/login",
      host: "xn--bnk-6cd.example",
      plain: false,
    });
    expect(besideLink(written!)).toBe("xn--bnk-6cd.example");
    expect(besideLink(hidden!)).toBe("xn--bnk-6cd.example");
    // Another spelling of an address is not its address either.
    expect(besideLink(links("[http://0x7f.1/](http://0x7f.1/)")[0]!)).toBe(
      "127.0.0.1, this iPhone",
    );
  });

  it("shows the host beside text that spells it with a letter the parser folds into ASCII", () => {
    // The Kelvin sign, which the URL parser and toLowerCase both make a Latin "k".
    const kelvin = "\u212A.example";
    const [hidden, written] = links(
      `See [https://${kelvin}/](https://k.example/) and https://${kelvin}/notes.`,
    );
    expect(hidden).toMatchObject({ url: "https://k.example/", plain: false });
    expect(besideLink(hidden!)).toBe("k.example");
    expect(besideLink(written!)).toBe("k.example");
    // Capitals in ASCII are still the address.
    expect(besideLink(links("[HTTPS://K.EXAMPLE/](https://k.example/)")[0]!)).toBeNull();
  });

  it("isolates the host beside a link from any direction set before it", () => {
    const LRI = "\u2066";
    const PDI = "\u2069";
    // A right-to-left override left open in the link's words, and one in the text before it.
    for (const markdown of [
      "[Open \u202E](http://studio.local/)",
      "Read \u202Ethis [Open](http://studio.local/)",
      "[Open \u2067](http://studio.local/) and [\u202Bmore\u202C](http://studio.local/)",
    ]) {
      for (const link of links(markdown)) {
        // The link's own words keep no direction control...
        expect(JSON.stringify(link.children)).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
        // ...and the host reads left to right, inside an isolate of its own.
        expect(besideShown(link)).toBe(` ${LRI}(studio.local, your network)${PDI}`);
      }
    }
    expect(links("[Open \u202E](https://example.test/)")[0]!.children).toEqual([
      { t: "text", text: "Open " },
    ]);
    expect(besideShown(links("See https://example.test/.")[0]!)).toBeNull();
  });

  it("#3398: a link shows only its own words, and VoiceOver reads its host after them", () => {
    const reply =
      "See [#3214](https://github.com/o/r/issues/3214) and [the guide](https://docs.example/start) (TestFlight only).";
    for (const link of links(reply)) expect(besideShown(link)).toBeNull();
    expect(spoken(reply)).toBe(
      "See #3214 (github.com) and the guide (docs.example) (TestFlight only).",
    );
    // A bare address is its own words, and VoiceOver reads it as written.
    expect(spoken("At https://docs.example/start.")).toBeNull();
  });

  it("#3398: a dense list of links, to one site or to several, adds nothing to any of them", () => {
    const [list] = parseMarkdown(
      [
        "- [#3214](https://github.com/o/r/issues/3214), [#3215](https://github.com/o/r/issues/3215)",
        "- [#3216](https://github.com/o/r/pull/3216)",
        "- [the build](https://builds.example/7) and [**the notes**](https://notes.example/7)",
      ].join("\n"),
    );
    if (list?.t !== "list") throw new Error("not a list");
    const lines = list.items.map(([item]) => (item as { children: Inline[] }).children);
    const all = lines.flat().flatMap((node) => (node.t === "link" ? [node] : []));
    expect(all).toHaveLength(5);
    for (const link of all) expect(besideShown(link)).toBeNull();
    expect(lines.map((line) => spokenText(line, (text) => text))).toEqual([
      "#3214 (github.com), #3215 (github.com)",
      "#3216 (github.com)",
      "the build (builds.example) and the notes (notes.example)",
    ]);
  });

  it("#3398: a link to this iPhone, the person's network or a look-alike still says so beside its words", () => {
    const LRI = "\u2066";
    const PDI = "\u2069";
    const [loopback, router, lying, kelvin, bank] = links(
      [
        "[the preview](http://localhost:8081/)",
        `[the router](http://${join4(192, 168, 1, 1)}/)`,
        "[https://bank.example](https://elsewhere.example/)",
        "[https://\u212A.example/](https://k.example/)",
        "[your bank](https://b\u0430nk.example/)",
      ].join(" "),
    );
    expect(besideShown(loopback!)).toBe(` ${LRI}(localhost:8081, this iPhone)${PDI}`);
    expect(besideShown(router!)).toBe(` ${LRI}(${join4(192, 168, 1, 1)}, your network)${PDI}`);
    expect(besideShown(lying!)).toBe(` ${LRI}(elsewhere.example)${PDI}`);
    expect(besideShown(kelvin!)).toBe(` ${LRI}(k.example)${PDI}`);
    expect(besideShown(bank!)).toBe(` ${LRI}(xn--bnk-6cd.example)${PDI}`);
    // The same address in capitals, or with www. as written, is still its own address.
    expect(besideShown(links("[HTTPS://K.EXAMPLE/](https://k.example/)")[0]!)).toBeNull();
    expect(besideShown(links("[www.docs.example](https://www.docs.example/)")[0]!)).toBeNull();
  });

  it("#3398: VoiceOver reads no host for a link whose address carries a credential", () => {
    const redact = (text: string) => text.replaceAll("token-7f3a", "[hidden]");
    expect(spoken("[the logs](https://logs.example/?key=token-7f3a) are here.", redact)).toBeNull();
  });

  it("keeps two links side by side apart, so VoiceOver has one element for each", () => {
    const [block] = parseMarkdown("[One](https://one.example/)[Two](https://two.example/)");
    expect(block).toMatchObject({
      t: "p",
      children: [
        { t: "link", host: "one.example" },
        { t: "text", text: LINK_JOINER },
        { t: "link", host: "two.example" },
      ],
    });
    // Across emphasis too, in a heading and in a table's cell.
    const [heading] = parseMarkdown("# **[One](https://one.example/)**[Two](https://two.example/)");
    expect(heading).toMatchObject({
      t: "h",
      children: [
        { t: "strong", children: [{ t: "link", host: "one.example" }] },
        { t: "text", text: LINK_JOINER },
        { t: "link", host: "two.example" },
      ],
    });
    const [table] = parseMarkdown(
      "| a |\n| - |\n| [One](https://one.example/)[Two](https://two.example/) |",
    );
    expect(table).toMatchObject({
      t: "table",
      rows: [[[{ t: "link" }, { t: "text", text: LINK_JOINER }, { t: "link" }]]],
    });
    // Links with text between them are already apart.
    expect(
      parseMarkdown("[One](https://one.example/) [Two](https://two.example/)")[0],
    ).toMatchObject({
      children: [{ t: "link" }, { t: "text", text: " " }, { t: "link" }],
    });
  });

  it("knows a credential in an address however it is encoded", () => {
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token: "demo@token/x:y" }));
    const carries = (url: string) => carriesCredential(url, secrets.redact);
    expect(carries("https://example.test/?token=demo@token/x:y")).toBe(true);
    // decodeURI leaves reserved characters encoded; decodeURIComponent doesn't.
    expect(carries("https://example.test/?token=demo%40token%2Fx%3Ay")).toBe(true);
    expect(carries("https://example.test/?token=%64emo%40token/x:y")).toBe(true);
    // One already scrubbed.
    expect(carries("https://example.test/?token=%E2%80%A2%E2%80%A2%E2%80%A2")).toBe(true);
    expect(carries("https://example.test/notes")).toBe(false);
    // An address that doesn't decode is judged as written.
    expect(carries("https://example.test/%E0%A4%A")).toBe(false);
    expect(carries("https://example.test/%E0%A4%A?token=demo@token/x:y")).toBe(true);
    // A malformed escape beside an encoded one doesn't keep the encoded one from decoding.
    expect(carries("https://example.test/%E0%A4%A?token=demo%40token%2Fx%3Ay")).toBe(true);
    expect(carries("https://example.test/?token=demo%40token%2Fx%3Ay&n=%E0%A4%A")).toBe(true);
    expect(carries("https://example.test/%FF%40?token=demo%40token%2Fx%3Ay")).toBe(true);
    // A credential that starts inside a run that isn't UTF-8: the run's ASCII escapes still decode.
    expect(carries("https://example.test/%FF%64emo%40token%2Fx%3Ay")).toBe(true);
  });

  it("shows raw HTML as text", () => {
    expect(read(parseMarkdown('<a href="x">bold</a> <!-- note -->'))).toEqual([
      '<a href="x">bold</a> <!-- note -->',
    ]);
    // Autolinks from GitHub's extension.
    expect(parseMarkdown("see https://b.example")[0]).toMatchObject({
      children: [
        { t: "text", text: "see " },
        { t: "link", url: "https://b.example/", plain: true },
      ],
    });
  });

  it("#8941: a link to a file or an email address says where it goes, once", () => {
    const shown = (markdown: string) => {
      const [block] = parseMarkdown(markdown);
      return block?.t === "p" ? inlineText(block.children) : null;
    };
    for (const [markdown, words] of [
      ["[auth.ts](/srv/ada/app/auth.ts:42)", "auth.ts (/srv/ada/app/auth.ts:42)"],
      ["[the check](src/auth.ts#L42)", "the check (src/auth.ts:42)"],
      ["[notes](<./my notes.md>)", "notes (./my notes.md)"],
      ["[auth.ts](C:/work/auth.ts:42)", "auth.ts (C:/work/auth.ts:42)"],
      ["[Ada](mailto:ada@example.com)", "Ada (ada@example.com)"],
      ["[Call the clinic](tel:+15550100)", "Call the clinic (+15550100)"],
      ["[555-0100](tel:+15550100)", "555-0100"],
      ["[the check][1]\n\n[1]: src/auth.ts:42", "the check (src/auth.ts:42)"],
      // Already said by the words.
      ["[`src/auth.ts:42`](src/auth.ts#L42)", "src/auth.ts:42"],
      ["ada@example.com", "ada@example.com"],
      // Nothing a person can use.
      ["[plan](clawtrate://file/e/t/f)", "plan"],
      ["[run](javascript:alert(1))", "run"],
      ["[who](https://ada:pw@example.com/)", "who"],
    ])
      expect(shown(markdown!), markdown).toBe(words);
    // A path can hide a key in its escapes: it is scrubbed as it is drawn.
    expect(
      spokenText(
        [{ t: "beside", text: " (/srv/ada/key-1234.txt)" }, ...links("[a](https://a.example)")],
        (text) => text.replace("key-1234", "…"),
      ),
    ).toBe(" (/srv/ada/….txt)a (a.example)");
  });

  it("#9015: a file's path stands beside its link only once the reply ended", () => {
    for (const before of ["", "```\nx\n```\n\n"]) {
      const reply = `${before}Read [the plan](out/plan.pdf), [notes][1] or [me](mailto:a@example.com).\n\n[1]: /srv/notes.md`;
      const words = (blocks: Block[]) => {
        const last = blocks.at(-1)!;
        return last.t === "p" ? inlineText(last.children) : "";
      };
      expect(words(parseMarkdown(reply))).toBe(
        "Read the plan (out/plan.pdf), notes (/srv/notes.md) or me (a@example.com).",
      );
      expect(words(createStreamingMarkdown()(reply))).toBe(
        "Read the plan, notes or me (a@example.com).",
      );
      expect(words(parseMarkdown(reply))).toContain("(out/plan.pdf)");
    }
  });

  it("#8942: sources listed below a reply keep their numbers and open", () => {
    const reply = [
      "Sales grew 4% [1], mostly in [the north][north].[^a]",
      "",
      "[1]: https://example.com/report",
      "[north]: https://example.org/north",
      "[^a]: From [the survey](https://example.net/survey).",
    ].join("\n");
    for (const blocks of [
      parseMarkdown(reply),
      createStreamingMarkdown()("```\nx\n```\n\n" + reply).slice(1),
    ]) {
      expect(blocks).toMatchObject([
        {
          t: "p",
          children: [
            { t: "text", text: "Sales grew 4% " },
            { t: "link", url: "https://example.com/report", children: [{ t: "text", text: "1" }] },
            { t: "text", text: ", mostly in " },
            { t: "link", url: "https://example.org/north" },
            { t: "text", text: "." },
            { t: "beside", text: "[a]" },
          ],
        },
        {
          t: "p",
          children: [
            { t: "beside", text: "[a] " },
            { t: "text", text: "From " },
            { t: "link", url: "https://example.net/survey" },
            { t: "text", text: "." },
          ],
        },
      ]);
    }
  });

  /** A reply's lines as they are read, one a block, a table's cells apart. */
  const read = (blocks: Block[]) =>
    blocks.map((block) => {
      if (block.t === "table")
        return [block.header, ...block.rows].map((row) => row.map((cell) => said(cell)));
      if (block.t === "code") return { code: block.text };
      return block.t === "p" || block.t === "h" ? said(block.children) : block.t;
    });
  const said = (nodes: Inline[]): string =>
    nodes
      .map((node) =>
        node.t === "break" ? "\n" : "children" in node ? said(node.children) : inlineText([node]),
      )
      .join("");

  it("#8947: a line break tag breaks the line, and a key, an exponent or a comment reads as on the Mac", () => {
    expect(
      read(
        parseMarkdown(
          "| Step | Do |\n| --- | --- |\n| 1 | Stop it.<br>Start it.<br/>Look. |\n\nPress <kbd>Cmd</kbd>+<kbd>K</kbd>, 10<sup>3</sup> and H<sub>2</sub>O.<br>\nThen a List<T> or </b>.",
        ),
      ),
    ).toEqual([
      [
        ["Step", "Do"],
        ["1", "Stop it.\nStart it.\nLook."],
      ],
      "Press Cmd+K, 10^3 and H2O.\nThen a List<T> or </b>.",
    ]);
    expect(parseMarkdown("<b>bold</b> <i>slant</i> <s>gone</s>")).toEqual([
      {
        t: "p",
        children: [
          { t: "strong", children: [{ t: "text", text: "bold" }] },
          { t: "text", text: " " },
          { t: "em", children: [{ t: "text", text: "slant" }] },
          { t: "text", text: " " },
          { t: "del", children: [{ t: "text", text: "gone" }] },
        ],
      },
    ]);
    // Tags on lines of their own are code, as on the Mac, and nothing is ever HTML.
    expect(parseMarkdown("<details>\n<summary>More</summary>\n\nInside")).toEqual([
      { t: "code", text: "<details>\n<summary>More</summary>", uncounted: true },
      { t: "p", children: [{ t: "text", text: "Inside" }] },
    ]);
  });

  it("#8948: sentences wrapped at a width run on, and one field a line keeps its lines", () => {
    const wrapped =
      "The backup ran last night and copied every folder to the new disk, which\nnow has 1.2 TB free. Two **old\nphotos** could not be read.";
    const flowed = wrapped.replaceAll("\n", " ").replaceAll("*", "");
    const fields = "Name: Ada\nRole: Admin\nCity: Paris";
    for (const parse of [parseMarkdown, createStreamingMarkdown()]) {
      expect(read(parse(wrapped))).toEqual([flowed]);
      expect(read(parse(fields))).toEqual([fields]);
      expect(read(parse(`${fields}\n\n\`\`\`\na\nb\n\`\`\`\n\n${wrapped}`))).toEqual([
        fields,
        { code: "a\nb" },
        flowed,
      ]);
    }
    const [list, quote] = parseMarkdown("- Name: Ada\n  Role: Admin\n\n> one\n> two");
    expect(list?.t === "list" && read(list.items[0]!)).toEqual(["Name: Ada Role: Admin"]);
    expect(quote?.t === "quote" && read(quote.children)).toEqual(["one two"]);
  });

  it("#8949: an address ends at Chinese or Japanese punctuation, and the next one opens too", () => {
    expect(
      links(
        "见 https://a.example/x。然后（https://b.example/y）、https://c.example/z、www.d.example，好",
      ).map((link) => [link.url, inlineText(link.children), link.plain]),
    ).toEqual([
      ["https://a.example/x", "https://a.example/x", true],
      ["https://b.example/y", "https://b.example/y", true],
      ["https://c.example/z", "https://c.example/z", true],
      ["http://www.d.example/", "www.d.example", true],
    ]);
  });

  it("#8951: words above a list's first mark are no heading while it is being written", () => {
    for (const reply of ["Changed files:\n- a.ts\n- b.ts", "1. Backend\n   - API\n2. Frontend"]) {
      const parse = createStreamingMarkdown();
      for (let i = 0; i <= reply.length; i++)
        expect(JSON.stringify(parse(reply.slice(0, i))), reply.slice(0, i)).not.toContain(
          '"t":"h"',
        );
    }
    const heading = createStreamingMarkdown()("Plan\n---\n\nFirst");
    expect(heading.map((block) => block.t)).toEqual(["h", "p"]);
    expect(parseMarkdown("Plan\n---")[0]!.t).toBe("h");
  });

  it("#8941: a key in a file link's or an address's escapes is hidden wherever its words go", () => {
    const redact = (text: string) => text.replaceAll("key-1234", "[hidden]");
    for (const [markdown, words] of [
      ["[file](/srv/ada/key%2D1234.txt)", "file (/srv/ada/[hidden].txt)"],
      // Shown with its escapes, which anyone can read.
      ["[Ada](mailto:key%2D1234@example.com)", "Ada ([hidden]@example.com)"],
      ["![key&#45;1234](https://a.example/x.png)", "[hidden]"],
    ]) {
      const [block] = parseMarkdown(markdown!);
      if (block?.t !== "p") throw new Error("not a paragraph");
      expect(inlineText(block.children, redact)).toBe(words);
      expect(spokenText([...block.children, ...links("[a](https://a.example)")], redact)).toBe(
        `${words}a (a.example)`,
      );
    }
    expect(shownSource("[file](/srv/ada/key%2D1234.txt)", redact)).toBe("file");
  });

  it("#8942: a footnote that begins with a list has its number on a line of its own", () => {
    expect(parseMarkdown("See [^1].\n\n[^1]: - First source\n    - Second source")).toMatchObject([
      { t: "p" },
      { t: "p", children: [{ t: "beside", text: "[1]" }] },
      { t: "list", items: [[{ t: "p" }], [{ t: "p" }]] },
    ]);
  });

  it("#8947: an exponent keeps its value in one line, and what ends a word stays part of it", () => {
    const line = (markdown: string) => read(parseMarkdown(markdown))[0];
    for (const [markdown, words] of [
      ["10<sup>3</sup> m<sup>2</sup>", "10^3 m^2"],
      ["10<sup>-3</sup>, x<sup>n+1</sup>", "10^-3, x^(n+1)"],
      ["the 4<sup>th</sup>, Acme<sup>®</sup>", "the 4th, Acme®"],
      ["H<sub>2</sub>O", "H2O"],
    ])
      expect(line(markdown!), markdown).toBe(words);
    expect(spoken("10<sup>3</sup> [a](https://a.example)")).toBe("10^3 a (a.example)");
  });

  it("#8947: a page written as the whole reply keeps every line of the code in it as it comes in", () => {
    const parse = createStreamingMarkdown();
    const page = "<html>\n\n```\na\nb\nc\n```\n\n";
    parse(page);
    expect(read(parse(`${page}</html>`))).toEqual([{ code: `${page}</html>` }]);
  });

  it("#8948: a long run of spaces or of question marks is read quickly", () => {
    // Seconds each where the time grows with the square of the run.
    for (const reply of [
      `**a${" ".repeat(100_000)}b**`,
      `[f${"?".repeat(100_000)} x](/srv/ada/a.txt)`,
      `a\n${"-".repeat(100_000)} x`,
      `a${":".repeat(100_000)}b\nc: d`,
    ]) {
      const parse = createStreamingMarkdown();
      const from = performance.now();
      parse(reply);
      expect(performance.now() - from, reply.slice(0, 5)).toBeLessThan(1_000);
    }
  });

  it("gives each table column one width in every row, from its longest cell, within the bounds", () => {
    const [table] = parseMarkdown(
      [
        "| A | Medium heading | x |",
        "| --- | --- | --- |",
        `| short | b | ${"wide ".repeat(40)} |`,
      ].join("\n"),
    );
    if (table?.t !== "table") throw new Error("not a table");
    // 15-point text: "short" is narrow, "Medium heading" is 14 × 15 × 0.55 + 16, and 200 characters are capped.
    expect(columnWidths(table, 15, 1, 342)).toEqual([COLUMN_WIDTH.min, 132, COLUMN_WIDTH.max]);
  });

  it("#5555: table columns grow with the person's text size, so a cell's words don't break a letter or two per line", () => {
    const [table] = parseMarkdown(
      [
        "| Drive | Used | Status |",
        "| --- | --- | --- |",
        `| Transcodes | 41% | ${"wide ".repeat(40)} |`,
      ].join("\n"),
    );
    if (table?.t !== "table") throw new Error("not a table");
    // AX5 scales 15-point text 3.12 times: "Transcodes" is 10 × 15 × 3.12 × 0.55 + 16, within bounds that grow too.
    expect(columnWidths(table, 15, 3.12, 1000)).toEqual([
      274,
      COLUMN_WIDTH.min * 3.12,
      COLUMN_WIDTH.max * 3.12,
    ]);
    // On a 402-point iPhone the reply shows 342 points: the 200-character cell gets no more, so
    // each of its lines reads without scrolling sideways.
    expect(columnWidths(table, 15, 3.12, 342)).toEqual([274, COLUMN_WIDTH.min * 3.12, 342]);
  });

  it("#5524: caches repeated un-marked parses and handles plain text alongside GFM syntax", () => {
    const plain = "Everything looks clean and ready.";
    const first = parseMarkdown(plain);
    expect(first).toEqual([{ t: "p", children: [{ t: "text", text: plain }] }]);
    expect(parseMarkdown(plain)).toBe(first);

    const rich = "**Bold** and `code` with www.example.com";
    const richFirst = parseMarkdown(rich);
    expect(parseMarkdown(rich)).toBe(richFirst);
    expect(richFirst[0]).toMatchObject({
      t: "p",
      children: [
        { t: "strong", children: [{ t: "text", text: "Bold" }] },
        { t: "text", text: " and " },
        { t: "code", text: "code" },
        { t: "text", text: " with " },
        { t: "link", url: "http://www.example.com/" },
      ],
    });

    // Marked ranges bypass the un-marked cache so highlights stay accurate.
    const marked = parseMarkdown(plain, { start: 0, end: 10 });
    expect(marked).not.toBe(first);
    expect(marked[0]).toMatchObject({
      t: "p",
      children: [
        { t: "text", text: "Everything", mark: true },
        { t: "text", text: " looks clean and ready." },
      ],
    });
  });
});
