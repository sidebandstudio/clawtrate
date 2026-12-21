// A bot's memory page (#1441, F-211, F-212): two parts named for the bot, short plain items, no
// file name, template or Markdown, one "i" saying when a change takes effect, controls only where
// the connection may write, and long lists and items behind Show all. Memory text is made up.

import { type MemoryDocument, type MemoryList } from "@clawtrate/core";
import { changeMemoryItem, memoryItems, USER_TEMPLATES } from "@clawtrate/engine/memory-items";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MEMORY_ITEM_CHARS,
  MEMORY_SHOWN,
  MemoryText,
  MemoryView,
  editDraft,
  NOTHING_SAVED,
  memoryInfo,
} from "../src/memory/BotMemory.tsx";
import { knowsHeading, remembersHeading } from "../src/bots/file-words.ts";
import { PART_ART } from "../src/work/art/PartArt.tsx";

const NAME = "Otto";
const hash = (n: number) => String(n).repeat(64).slice(0, 64);
const file = (path: string, content: string, n = 1): MemoryDocument => ({
  path,
  content,
  hash: hash(n),
  modifiedAt: Date.UTC(2026, 10, 17, 17, 41),
});
const NO_NOTES: MemoryList = { files: [], notesError: null, truncated: false };
const noop = () => {};
const on = {
  back: noop,
  retry: noop,
  openNote: noop,
  edit: noop,
  add: noop,
  text: noop,
  cancel: noop,
  save: noop,
  remove: noop,
  keep: noop,
  confirmRemove: noop,
};

type Props = ComponentProps<typeof MemoryView>;

function render(
  user: string,
  memory: string,
  over: Partial<Props> = {},
  notes: MemoryList = NO_NOTES,
) {
  const props: Props = {
    name: NAME,
    where: "this Mac",
    online: true,
    canEdit: true,
    busy: false,
    data: {
      root: [
        { path: "MEMORY.md", file: file("MEMORY.md", memory), error: null },
        { path: "USER.md", file: file("USER.md", user, 2), error: null },
      ],
      notes,
    },
    note: null,
    readingNote: false,
    draft: null,
    changed: false,
    actionError: null,
    deleting: null,
    on,
    ...over,
  };
  return renderToStaticMarkup(createElement(MemoryView, props));
}

/** The text a person reads: the markup without its tags, attributes and hidden "i" card. */
const words = (html: string) =>
  html
    .replace(/<p class="info-tip-card"[^>]*>.*?<\/p>/s, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
/** Each button's name: its label, or its text. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map((match) =>
    (
      /aria-label="([^"]*)"/.exec(match[1]!)?.[1] ?? match[2]!.replace(/<[^>]+>/g, "").trim()
    ).replace(/&#x27;/g, "'"),
  );

const NEWER = USER_TEMPLATES[1];
const USER = NEWER.replace("- Prefer ...\n", "- Prefer ...\n- Prefer tea in the afternoon.\n");
const MEMORY =
  "## Garden\n\n- Water the `tomatoes` on **Tuesday**.\n\n```\nSeeds arrive in March.\n```\n";

describe("a bot's memory page", () => {
  it("1. F-211: two parts named for the bot, in plain words", () => {
    const html = render(USER, MEMORY);
    const headings = [...html.matchAll(/<h4[^>]*>(.*?)<\/h4>/g)].map((match) =>
      match[1]!.replace(/&#x27;/g, "'"),
    );
    expect(headings).toEqual([knowsHeading(NAME), remembersHeading(NAME)]);
    expect(headings).toEqual(["What Otto knows about you", "What Otto remembers"]);
    expect(words(html)).toContain("Prefer tea in the afternoon.");
    expect(words(html)).toContain("Water the tomatoes on Tuesday.");
    expect(words(html)).toContain("Seeds arrive in March.");
  });

  it("2. F-211: no file name, path or Markdown mark on the screen", () => {
    const notes: MemoryList = {
      files: [{ path: "memory/2026-11-17.md", hash: hash(3), modifiedAt: null }],
      notesError: null,
      truncated: false,
    };
    const html = render(USER, MEMORY, {}, notes);
    const text = words(html);
    for (const mark of ["MEMORY.md", "USER.md", "memory/", ".md", "#", "`", "**"])
      expect(text).not.toContain(mark);
    expect(buttons(html)).toContain("Saved earlier");
  });

  it("3. F-211: a file holding only its template says nothing is saved; entries show alone", () => {
    const html = render(USER_TEMPLATES[0], "");
    expect(words(html).split(NOTHING_SAVED)).toHaveLength(3);
    expect(NOTHING_SAVED).toBe("Nothing saved yet.");
    for (const line of ["User Model", "directive", "Prefer ...", "Agent workspace"])
      expect(words(html)).not.toContain(line);
    const added = words(render(USER, ""));
    expect(added).toContain("Prefer tea in the afternoon.");
    expect(added).not.toContain("Prefer concise progress updates");
  });

  it("4. F-211: one i beside the title says when a change takes effect; nothing about limits", () => {
    const html = render(USER, MEMORY);
    expect([...html.matchAll(/class="info-tip-button"/g)]).toHaveLength(1);
    expect(html).toContain('aria-label="About Otto&#x27;s memory"');
    expect(memoryInfo(NAME)).toBe(
      "Changes reach Otto's new tasks. A task already open keeps what it had.",
    );
    expect(html.replace(/&#x27;/g, "'")).toContain(memoryInfo(NAME));
    const text = words(html);
    for (const gone of ["limit", "load", "Routines", "helpers", "Search", "Revision", "admin"])
      expect(text).not.toContain(gone);
    expect(html).not.toContain('class="b-hint">Root memory');
  });

  it("5. F-212: where it may write, each item can be changed and removed, and each part added to", () => {
    const html = render(USER, MEMORY);
    const names = buttons(html);
    expect(names.filter((name) => name === "Edit")).toHaveLength(3);
    expect(names.filter((name) => name === "Delete")).toHaveLength(3);
    expect(names).toContain("Add something Otto knows about you");
    expect(names).toContain("Add something Otto remembers");
    // The item being edited is drawn as its form, with its plain text and no list mark.
    const [tea] = memoryItems(USER);
    const editing = render(USER, MEMORY, {
      draft: {
        path: "USER.md",
        text: tea!.text,
        item: { file: file("USER.md", USER, 2), item: tea! },
        stamp: { gatewayId: "gateway-a", target: 1 },
      },
    });
    expect(editing).toMatch(/<textarea[^>]*>Prefer tea in the afternoon\.<\/textarea>/);
    expect(buttons(editing)).toEqual(expect.arrayContaining(["Cancel", "Save memory"]));
  });

  // An edit starts from the item as the file holds it, so nothing the person didn't see is lost.
  const MARKED = [
    "- Uses [the dashboard](https://example.com/board) for `/var/log` and **alerts**.",
    "",
    "```",
    "Seeds arrive in March.",
    "```",
    "",
  ].join("\n");
  const [LINK, FENCE] = memoryItems(MARKED).map((item) =>
    editDraft({ file: file("MEMORY.md", MARKED), item }, { gatewayId: "gateway-a", target: 1 }),
  );
  const save = (draft: typeof LINK, text = draft!.text) =>
    changeMemoryItem(MARKED, draft!.item!.item, text);

  it("5. F-212: Edit shows an item's link, code and bold marks; an unchanged save writes the same bytes", () => {
    const html = render(USER, MARKED, { draft: LINK! }).replace(/&quot;/g, '"');
    expect(html).toContain(
      ">Uses [the dashboard](https://example.com/board) for `/var/log` and **alerts**.</textarea>",
    );
    expect(save(LINK)).toBe(MARKED);
  });

  it("5. F-212: changing one word of an item keeps its link's target", () => {
    expect(save(LINK, LINK!.text.replace("alerts", "pages"))).toBe(
      MARKED.replace("**alerts**", "**pages**"),
    );
  });

  it("5. F-212: a fenced item is edited with its fences and saved back as it was", () => {
    expect(FENCE!.text).toBe("```\nSeeds arrive in March.\n```");
    expect(save(FENCE)).toBe(MARKED);
  });

  it("6. F-211: a connection that may only read sees the items, no controls and no ask for access", () => {
    const html = render(USER, MEMORY, { canEdit: false });
    expect(words(html)).toContain("Prefer tea in the afternoon.");
    expect(buttons(html)).toEqual(["Back to settings", "About Otto's memory"]);
    expect(html).not.toContain("admin-bar");
    expect(words(html)).not.toMatch(/access|Request/);
  });

  it("7. F-211: a long list and a long item show their start and a way to see the rest", () => {
    const many = Array.from({ length: MEMORY_SHOWN + 2 }, (_, n) => `- Item number ${n + 1}.`);
    const html = render("", many.join("\n") + "\n");
    expect(words(html)).toContain(`Item number ${MEMORY_SHOWN}.`);
    expect(words(html)).not.toContain(`Item number ${MEMORY_SHOWN + 1}.`);
    expect(buttons(html)).toContain(`Show all ${MEMORY_SHOWN + 2}`);
    const long = "Plant beans after the frost. ".repeat(20).trim();
    expect(long.length).toBeGreaterThan(MEMORY_ITEM_CHARS);
    const one = render("", `${long}\n`);
    expect(words(one)).not.toContain(long);
    expect(words(one)).toContain(`${long.slice(0, MEMORY_ITEM_CHARS).trimEnd()}…`);
    expect(buttons(one)).toContain("Show all");
  });
});

describe("a long item with a placeholder", () => {
  it("#3650: is cut before a placeholder the limit would cut through, never inside it", () => {
    const placeholder = "[task name]";
    const text = `${"x".repeat(MEMORY_ITEM_CHARS - 5)}${placeholder} and the rest.`;
    const html = renderToStaticMarkup(createElement(MemoryText, { text, placeholder }));
    expect(html).toContain(`${"x".repeat(MEMORY_ITEM_CHARS - 5)}…</p>`);
    expect(html).not.toContain("[task");
  });
});

describe("the memory page's picture", () => {
  it("a book at its head, after Back and before the title, with nothing spoken", () => {
    const html = render(USER, MEMORY);
    const head = /<div class="b-subhead">(.*?)<\/div>/s.exec(html)![1]!;
    const pictures = [...html.matchAll(/<img[^>]*>/g)].map((match) =>
      match[0].replaceAll("&#x27;", "'"),
    );
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toContain(`src="${PART_ART.memory}"`);
    expect(pictures[0]).toContain('alt=""');
    expect(pictures[0]).toContain('width="33" height="33"');
    expect(head.indexOf("<img")).toBeGreaterThan(head.indexOf("</button>"));
    expect(head.indexOf("<img")).toBeLessThan(head.indexOf("<h3"));
    expect(buttons(html)[0]).toBe("Back to settings");
    expect(words(html)).toMatch(/^Otto's memory /);
  });
});
