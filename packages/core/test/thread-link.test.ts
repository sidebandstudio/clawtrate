import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { threadMentionRows } from "../src/composer-menus.ts";
import {
  MAX_THREAD_LINK_BYTES,
  parseThreadLink,
  parseThreadLinkMarkdown,
  taskLinkMarkdown,
  threadChip,
  threadLinkHref,
  threadLinkMarkdown,
  withThreadLinks,
} from "../src/thread-link.ts";

const GATEWAY = "0123456789abcdef".repeat(4);
const OTHER = "f".repeat(64);
const KEY = "agent:marlow:dashboard:5e1f0c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b";
const href = (key: string) => threadLinkHref({ gateway: GATEWAY, key })!;

describe("thread links", () => {
  it("carries a key the gateway makes as it is", () => {
    expect(href(KEY)).toBe(`clawtrate://thread/${GATEWAY}/${KEY}`);
    expect(href("agent:main:main")).toBe(`clawtrate://thread/${GATEWAY}/agent:main:main`);
    expect(parseThreadLink(`clawtrate://thread/${GATEWAY}/${KEY}`)).toEqual({
      gateway: GATEWAY,
      key: KEY,
    });
  });

  it("round-trips a key holding any character, escaping only what a link can't carry", () => {
    // Every code point below 0x800, a sample above it, and the characters a link or Markdown reads.
    const sample = [
      ...Array.from({ length: 0x800 }, (_, i) => String.fromCodePoint(i)),
      " ",
      "‮",
      "﻿",
      "￿",
      "日本",
      "🦀",
      "👩‍👩‍👧",
      String.fromCodePoint(0x10ffff),
    ];
    const keys = [
      ...sample.map((char) => `agent:pip:${char}`),
      // Many at once, in keys short enough for a link.
      ...Array.from({ length: Math.ceil(sample.length / 200) }, (_, i) =>
        sample.slice(i * 200, i * 200 + 200).join(""),
      ),
      "agent:main:whatsapp:direct:+15551234567",
      "agent:main:matrix:channel:!room:example.org",
      "agent:main:slack:channel:c0123/thread 1.2",
      "a)](b) [c] <d> `e` %41 %zz \\ ? # & = ' \" *",
    ];
    for (const key of keys) {
      const written = href(key);
      expect(written, JSON.stringify(key)).toMatch(
        /^clawtrate:\/\/thread\/[0-9a-f]{64}\/(?:[A-Za-z0-9._~:@+-]|%[0-9A-F]{2})+$/,
      );
      expect(parseThreadLink(written), JSON.stringify(key)).toEqual({ gateway: GATEWAY, key });
    }
    expect(href("a b(c)")).toBe(`clawtrate://thread/${GATEWAY}/a%20b%28c%29`);
    expect(href("café")).toBe(`clawtrate://thread/${GATEWAY}/caf%C3%A9`);
  });

  it("writes no link for a key or identity that can't be one", () => {
    expect(threadLinkHref({ gateway: GATEWAY, key: "" })).toBeNull();
    expect(
      threadLinkHref({ gateway: GATEWAY, key: "agent:pip:\ud800" }),
      "a lone surrogate",
    ).toBeNull();
    expect(threadLinkHref({ gateway: GATEWAY, key: "\udc00x" })).toBeNull();
    expect(threadLinkHref({ gateway: GATEWAY.toUpperCase(), key: KEY })).toBeNull();
    expect(threadLinkHref({ gateway: GATEWAY.slice(1), key: KEY })).toBeNull();
    expect(threadLinkHref({ gateway: GATEWAY, key: "x".repeat(MAX_THREAD_LINK_BYTES) })).toBeNull();
    expect(taskLinkMarkdown({ key: KEY, title: "Trip" }, null), "an unknown gateway").toBeNull();
  });

  it("writes and reads an engine's link, its id a lower-case UUID and its key a task's id", () => {
    const engine = "3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b";
    const task = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
    const link = threadLinkHref({ gateway: engine, key: task });
    expect(link).toBe(`clawtrate://thread/${engine}/${task}`);
    expect(parseThreadLink(link!)).toEqual({ gateway: engine, key: task });
    expect(parseThreadLinkMarkdown(`[Trip](${link})`)).toEqual({
      link: { gateway: engine, key: task },
      title: "Trip",
    });
    // A gateway's link reads as it always has.
    expect(parseThreadLink(href(KEY))).toEqual({ gateway: GATEWAY, key: KEY });
    for (const id of [
      engine.toUpperCase(),
      engine.replaceAll("-", ""),
      `{${engine}}`,
      engine.slice(1),
      `${engine}0`,
      "3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6g",
      "3f2a9c1e8-b7d-4e6f-a5c4-1b2d3e4f5a6b",
    ]) {
      expect(threadLinkHref({ gateway: id, key: task }), id).toBeNull();
      expect(parseThreadLink(`clawtrate://thread/${id}/${task}`), id).toBeNull();
    }
  });

  it("reads anything not written exactly as a link writes it as plain text", () => {
    const base = `clawtrate://thread/${GATEWAY}/`;
    for (const raw of [
      "",
      KEY,
      `${base}`,
      `clawtrate://thread/${GATEWAY}`,
      `clawtrate://thread/${GATEWAY.toUpperCase()}/${KEY}`,
      `clawtrate://thread/${GATEWAY.slice(2)}/${KEY}`,
      `clawtrate://thread/${GATEWAY}x/${KEY}`,
      `clawtrate://thread//${GATEWAY}/${KEY}`,
      `Clawtrate://thread/${GATEWAY}/${KEY}`,
      `clawtrate://Thread/${GATEWAY}/${KEY}`,
      `clawtrate:/thread/${GATEWAY}/${KEY}`,
      `clawtrate://chat/${GATEWAY}/${KEY}`,
      ` ${base}${KEY}`,
      `${base}${KEY} `,
      `${base}${KEY}\n`,
      `${base}${KEY}/x`,
      `${base}${KEY}?x=1`,
      `${base}${KEY}#x`,
      `${base}a b`,
      `${base}a(b)`,
      `${base}a%2`,
      `${base}a%zz`,
      `${base}%41`,
      `${base}%3a`,
      `${base}%3A`,
      `${base}%C3`,
      `${base}%C0%AF`,
      `${base}%ED%A0%80`,
      `${base}%FF`,
      `${base}caf%c3%a9`,
      `${base}é`,
      `${base}${"a".repeat(MAX_THREAD_LINK_BYTES)}`,
    ]) {
      expect(parseThreadLink(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("writes the link as Markdown with the title, whatever the title holds", () => {
    expect(threadLinkMarkdown({ gateway: GATEWAY, key: KEY }, "Weekend trip")).toBe(
      `[Weekend trip](clawtrate://thread/${GATEWAY}/${KEY})`,
    );
    expect(threadLinkMarkdown({ gateway: GATEWAY, key: KEY }, " [a]\\b\n\r c ")).toBe(
      `[a b c](clawtrate://thread/${GATEWAY}/${KEY})`,
    );
    // Only what is listed stays; the property, through the app's Markdown, is in packages/ui.
    expect(
      threadLinkMarkdown(
        { gateway: GATEWAY, key: KEY },
        "Fix `npm` | a*b_c ^1 ~x~ <y> Café 日本 #2 (v1.0)?",
      ),
    ).toBe(`[Fix npm a b c 1 x y Café 日本 #2 (v1.0)?](clawtrate://thread/${GATEWAY}/${KEY})`);
    expect(threadLinkMarkdown({ gateway: GATEWAY, key: "x)y" }, "")).toBe(
      `[Task](clawtrate://thread/${GATEWAY}/x%29y)`,
    );
    expect(taskLinkMarkdown({ key: KEY, title: "Trip" }, GATEWAY)).toBe(
      `[Trip](clawtrate://thread/${GATEWAY}/${KEY})`,
    );
  });
});

describe("a thread link's chip", () => {
  const tasks = [
    { key: KEY, botId: "marlow", title: "Cover letter, second draft" },
    { key: "agent:pip:main", botId: "pip", title: "" },
  ];
  const link = { gateway: GATEWAY, key: KEY };

  it("opens a thread the list holds, with its title now", () => {
    expect(threadChip(link, "Cover letter", GATEWAY, tasks)).toEqual({
      state: "open",
      key: KEY,
      botId: "marlow",
      title: "Cover letter, second draft",
    });
    expect(threadChip({ gateway: GATEWAY, key: "agent:pip:main" }, "Pip", GATEWAY, tasks)).toEqual({
      state: "open",
      key: "agent:pip:main",
      botId: "pip",
      title: "Pip",
    });
  });

  it("opens nothing the list doesn't hold on the same gateway: a link never widens access", () => {
    expect(threadChip(link, "Cover letter", GATEWAY, [])).toEqual({
      state: "gone",
      title: "Cover letter",
    });
    expect(threadChip({ gateway: OTHER, key: KEY }, "Cover letter", GATEWAY, tasks)).toEqual({
      state: "elsewhere",
      title: "Cover letter",
    });
    expect(threadChip(link, "Cover letter", null, tasks).state, "identity not known").toBe(
      "elsewhere",
    );
    expect(
      threadChip({ gateway: GATEWAY, key: KEY.toUpperCase() }, "x", GATEWAY, tasks).state,
      "only the exact key",
    ).toBe("gone");
    expect(threadChip(link, "", GATEWAY, []).title).toBe("Task");
  });
});

it("#5884: Edit goes under the page's own id, and is asked for by it", () => {
  const edit = { type: "takeBackMessage", key: KEY, messageId: "m2" };
  const asked = { type: "findSent", key: KEY, sendId: "e1", edit: "m2" };
  for (const command of [edit, { ...edit, look: true }, { ...edit, editId: "e1" }, asked])
    expect(parseBridgeCommand(command)).toEqual(command);
  for (const look of [false, "yes", 1, null])
    expect(parseBridgeCommand({ ...edit, look })).toEqual(edit);
  for (const command of [
    { ...edit, editId: "" },
    { ...edit, editId: 1 },
    { ...asked, edit: 1 },
  ])
    expect(() => parseBridgeCommand(command)).toThrow("invalid");
});

describe("a thread linked from the composer", () => {
  it("names its chips' tasks on the send and the new task, and nothing else", () => {
    const send = { type: "sendMessage", key: KEY, text: "Hi", mode: "auto", attachmentIds: [] };
    expect(parseBridgeCommand(send)).toEqual(send);
    expect(parseBridgeCommand({ ...send, linkKeys: [KEY] })).toEqual({ ...send, linkKeys: [KEY] });
    const create = { type: "createTask", botId: "pip", text: "Hi", label: null };
    expect(parseBridgeCommand({ ...create, linkKeys: [KEY] })).toEqual({
      ...create,
      linkKeys: [KEY],
    });
    // And that the page keeps its words, only where it says so itself (#5864).
    for (const command of [send, create]) {
      expect(parseBridgeCommand({ ...command, kept: true })).toEqual({ ...command, kept: true });
      for (const kept of [false, "yes", 1, null])
        expect(parseBridgeCommand({ ...command, kept })).toEqual(command);
    }
    for (const linkKeys of ["x", [1], [""], Array.from({ length: 201 }, () => KEY)]) {
      expect(() => parseBridgeCommand({ ...send, linkKeys })).toThrow("invalid");
    }
  });

  const trip = { link: { gateway: GATEWAY, key: "agent:pip:trip notes" }, title: "Trip [draft]" };
  const written = `[Trip draft](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)`;

  it("reads back only a link written as Clawtrate writes it", () => {
    expect(threadLinkMarkdown(trip.link, trip.title)).toBe(written);
    expect(parseThreadLinkMarkdown(written)).toEqual({ link: trip.link, title: "Trip draft" });
    for (const text of [
      `${written} `,
      ` ${written}`,
      `[Trip](clawtrate://thread/${GATEWAY}/agent:pip:trip notes)`,
      `[Trip  draft](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)`,
      `[ Trip](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)`,
      `[](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)`,
      `[Trip](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes "title")`,
      `[Trip](https://example.com/agent:pip:trip%20notes)`,
      `[Trip](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)[x](y)`,
      `[a](b) [Trip](clawtrate://thread/${GATEWAY}/agent:pip:trip%20notes)`,
      "",
    ])
      expect(parseThreadLinkMarkdown(text), text).toBeNull();
  });

  it("goes after the words, so a command they start with stays first", () => {
    expect(withThreadLinks("/think what happened here?  ", [trip])).toBe(
      `/think what happened here?\n\n${written}`,
    );
    expect(withThreadLinks("", [trip, trip])).toBe(`${written} ${written}`);
    expect(withThreadLinks("  \n", [trip])).toBe(written);
    expect(withThreadLinks("as typed ", [])).toBe("as typed ");
    expect(withThreadLinks("x", [{ link: { gateway: "nope", key: "k" }, title: "t" }])).toBe("x");
  });

  it('"@" lists the threads the list holds on this gateway, as the drag links them', () => {
    const tasks = [
      { key: "agent:pip:old", botId: "pip", title: "Old", updatedAt: 1 },
      { key: "agent:pip:trip notes", botId: "pip", title: "Trip [draft]", updatedAt: 3 },
      { key: "agent:marlow:main", botId: "marlow", title: "", updatedAt: null },
      { key: "agent:otto:here", botId: "otto", title: "This one", updatedAt: 9 },
    ];
    const names: Record<string, string> = { pip: "Pip", marlow: "Marlow" };
    const rows = threadMentionRows(tasks, GATEWAY, "agent:otto:here", (id) => names[id] ?? null);
    expect(rows.map((row) => [row.name, row.description])).toEqual([
      ["Trip [draft]", "Pip"],
      ["Old", "Pip"],
      ["Task", "Marlow"],
    ]);
    expect(rows.every((row) => row.kind === "thread")).toBe(true);
    // The row carries what a drag carries: its Markdown link, read back as the same thread.
    expect(rows[0]!.insert).toBe(written);
    expect(parseThreadLinkMarkdown(rows[0]!.insert)).toEqual({
      link: trip.link,
      title: "Trip draft",
    });
    expect(threadMentionRows(tasks, null, "", () => null)).toEqual([]);
  });
});
