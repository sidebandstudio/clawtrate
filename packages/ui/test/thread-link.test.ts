// A thread's link in a message, drawn as the thread: its bot's face and its title now, a press that
// opens only a thread the list holds on this gateway, and words for one it can't open.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  botMainConversation,
  listedBots,
  threadLinkMarkdown,
  type Bot,
  type SentThreadLink,
  type Task,
} from "@clawtrate/core";
import { MAX_MESSAGE_LINKS } from "@clawtrate/engine/wire";
import { Markdown } from "../src/Markdown.tsx";
import { linkOffered } from "../src/task-menu.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/ThreadLink.tsx";
import {
  linkReach,
  listedThreads,
  MAX_LINKED_CHATS,
  toldApart,
  tooManyLinks,
  type LinkingItem,
} from "../src/thread-links.ts";

const GATEWAY = "0123456789abcdef".repeat(4);
const KEY = "agent:pip:dashboard:5e1f0c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b";
const message = `See [Weekend trip](clawtrate://thread/${GATEWAY}/${KEY}) for the plan.`;

const draw = (text: string, links: ThreadLinks | null) =>
  renderToStaticMarkup(
    createElement(ThreadLinksContext.Provider, { value: links }, createElement(Markdown, { text })),
  );
const PIP: Bot = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const here = (title: string, gatewayId: string | null = GATEWAY): ThreadLinks => ({
  gatewayId,
  tasks: [{ key: KEY, botId: "pip", title, updatedAt: null }],
  open: () => {},
  bot: (id) => (id === "pip" ? PIP : null),
});

describe("a thread link in a message", () => {
  it("shows the thread's title now, and follows a rename", () => {
    const before = draw(message, here("Weekend trip"));
    expect(before).toMatch(
      /<button type="button" class="thread-link">.*<b>Weekend trip<\/b><\/button>/,
    );
    const after = draw(message, here("Sunday hike"));
    expect(after).toContain("<b>Sunday hike</b>");
    expect(after).not.toContain("Weekend trip");
    expect(after, "never an address").not.toContain("clawtrate://");
  });

  it("shows its bot's face before the title", () => {
    expect(draw(message, here("Weekend trip"))).toMatch(
      /<button type="button" class="thread-link"><span class="avatar thread-link-face" aria-hidden="true">.*<\/span><b>Weekend trip<\/b><\/button>/,
    );
  });

  it("says when the thread is gone or on another gateway, and opens nothing", () => {
    const gone = draw(message, { ...here("Weekend trip"), tasks: [] });
    expect(gone).toContain(
      '<span class="thread-link" data-state="gone"><b>Weekend trip</b><span>No longer available</span></span>',
    );
    const elsewhere = draw(message, here("Weekend trip", "f".repeat(64)));
    expect(elsewhere).toContain(
      '<span class="thread-link" data-state="elsewhere"><b>Weekend trip</b><span>On another gateway</span></span>',
    );
    expect(draw(message, here("Weekend trip", null))).toContain('data-state="elsewhere"');
    for (const html of [gone, elsewhere]) expect(html).not.toMatch(/<button|<a /);
  });

  it("leaves other text as it was: a bare key, a link not exactly a thread's, other addresses", () => {
    const links = here("Weekend trip");
    expect(draw(`Key: ${KEY}`, links)).toBe(
      `<div class="md" data-markdown=""><p>Key: ${KEY}</p></div>`,
    );
    const odd = draw(
      `[x](clawtrate://thread/${GATEWAY}/a%3a) [y](clawtrate://thread/${GATEWAY.toUpperCase()}/${KEY})`,
      links,
    );
    expect(odd).not.toContain("thread-link");
    expect(odd, "an address not allowed is dropped, as before").not.toContain("clawtrate://");
    expect(draw("[site](https://example.com)", links)).toContain(
      '<a href="https://example.com" target="_blank" rel="noreferrer noopener">site</a>',
    );
  });

  it("opens only a thread the sidebar lists: one of the gateway's own bot, left out, reads as gone", () => {
    const bot = (id: string, isDefault = false): Bot => ({
      id,
      name: id,
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault,
    });
    const task = (key: string, botId: string, title: string): Task => ({
      key,
      botId,
      sessionId: null,
      title,
      preview: null,
      updatedAt: null,
      status: "done",
      unread: false,
    });
    const bots = [bot("main", true), bot("pip")];
    const tasksByBot = {
      main: [task("agent:main:dashboard:1", "main", "Router logs")],
      pip: [task(KEY, "pip", "Weekend trip")],
    };
    const link = `[Router logs](clawtrate://thread/${GATEWAY}/agent:main:dashboard:1)`;
    const drawn = (showGatewayBot: boolean) =>
      draw(link, {
        gatewayId: GATEWAY,
        tasks: listedThreads(listedBots({ bots, tasksByBot, showGatewayBot }), tasksByBot),
        open: () => {},
        bot: () => null,
      });
    // "Show the gateway's own bot" off: the sidebar holds none of its tasks, so the link opens nothing.
    expect(drawn(false)).toContain('data-state="gone"');
    expect(drawn(false)).not.toContain("<button");
    // On: it is listed, and opens.
    expect(drawn(true)).toMatch(/<button type="button" class="thread-link">.*Router logs/);
  });

  it("is one chip for its task whatever its title holds, and nothing else in the message changes", () => {
    const links = here("Weekend trip");
    // Every printable ASCII character, Markdown's specials among them, some scripts and emoji.
    const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
    const sample = [...ascii, "Café", "日本語", "עברית", "हिन्दी", "🦀", "👩‍👩‍👧", "\u00a0", "\u2028"];
    const titles = [
      ...sample,
      sample.join(""),
      "^note",
      "<https://example.com>",
      "www.example.com",
      "a@example.com",
      "&#91;x&#93;",
      "&amp;",
      "*a* _b_ ~~c~~ `d` [e](f) ![g](h) | i | [^note]",
    ];
    const around = (link: string) => [
      `See ${link} and run \`npm ci\` *first* or _then_ ~~not~~ [docs](https://example.com) now.`,
      `| a | b |\n| - | - |\n| ${link} | \`x\` |`,
      `${link} \`x <b>\` y> <https://example.com/z> www.example.org`,
      `Read ${link}[^note] and [other](https://example.com/x).\n\n[^note]: My note.`,
      `${link}> after it`,
    ];
    const chip = /<button type="button" class="thread-link">.*?<\/button>/g;
    for (const title of titles) {
      const link = threadLinkMarkdown({ gateway: GATEWAY, key: KEY }, title)!;
      const at = (link.match(/\]\(/) ?? []).length;
      expect(at, JSON.stringify(title)).toBe(1);
      for (const [index, text] of around(link).entries()) {
        const html = draw(text, links);
        const said = `${JSON.stringify(title)} in case ${index}`;
        expect(html.match(chip), said).toHaveLength(1);
        expect(html, said).toContain("<b>Weekend trip</b>");
        // The same message with a word where the link was draws the same, the chip aside.
        expect(html.replace(chip, "§"), said).toBe(draw(around("§")[index]!, links));
      }
    }
  });

  it("is only its title where nothing opens a thread", () => {
    expect(draw(message, null)).toBe(
      '<div class="md" data-markdown=""><p>See Weekend trip for the plan.</p></div>',
    );
  });
});

describe("Copy link in a bot's menu", () => {
  it("is offered only for a conversation the gateway lists, never for a new bot's stand-in", () => {
    // A new bot: the gateway lists no conversation yet, and its main one is a stand-in.
    const standIn = botMainConversation("pip", []);
    expect(linkOffered(standIn, [])).toBe(false);
    expect(linkOffered(null, [])).toBe(false);
    // Once the gateway lists it, it is offered.
    expect(linkOffered(standIn, [standIn])).toBe(true);
    expect(linkOffered(standIn, [{ key: "agent:pip:dashboard:1" }])).toBe(false);
  });
});

describe("two tasks of one name", () => {
  const at = (day: number, hour: number, minute = 0, second = 0) =>
    new Date(2026, 11, day, hour, minute, second).getTime();
  const now = at(27, 12);
  const task = (key: string, botId: string, title: string, updatedAt: number | null) => ({
    key,
    botId,
    title,
    updatedAt,
  });
  const words = (tasks: ReturnType<typeof task>[]) =>
    tasks
      .map((each) => toldApart(each, tasks, now))
      // Newer ICU data puts a narrow space before AM.
      .map(({ bot, detail }) => [bot, detail?.replace(/\s/g, " ") ?? null]);

  it("#6479: only a name another listed task has is told apart, by its bot or its last update", () => {
    expect(
      words([
        task("a", "pip", "Orders", at(27, 8, 1)),
        task("b", "pip", "Orders", at(24, 16, 30)),
        task("c", "otto", "Main", at(27, 8)),
        task("d", "pip", "Main", at(27, 9)),
        task("e", "pip", "Weekend trip", at(27, 8)),
      ]),
    ).toEqual([
      [false, "Updated 8:01 AM"],
      [false, "Updated Dec 24, 4:30 PM"],
      [true, null],
      [true, null],
      [false, null],
    ]);
  });

  it("#6479: updated in the same minute, they are told apart to the second", () => {
    expect(
      words([
        task("a", "pip", "Orders", at(27, 8, 1, 9)),
        task("b", "pip", "Orders", at(27, 8, 1, 41)),
      ]),
    ).toEqual([
      [false, "Updated Dec 27, 8:01:09 AM"],
      [false, "Updated Dec 27, 8:01:41 AM"],
    ]);
  });

  it("#6479: tasks with identical update times stay distinct when the list moves", () => {
    const pair = [
      task("a", "pip", "Orders", at(27, 8, 1) + 450),
      task("b", "pip", "Orders", at(27, 8, 1) + 451),
    ];
    const labels = words(pair);
    expect(labels).toEqual([
      [false, "Chat 1 of 2"],
      [false, "Chat 2 of 2"],
    ]);
    expect(words([...pair].reverse())).toEqual([...labels].reverse());
    expect(words(pair.map((item) => ({ ...item, updatedAt: null })))).toEqual(labels);
    const other = task("c", "pip", "Orders", at(27, 9));
    expect(words([...pair, other])).toEqual([
      [false, "Chat 1 of 3"],
      [false, "Chat 2 of 3"],
      [false, "Updated 9:00 AM"],
    ]);
  });

  it("#6479: a time the list doesn't have is left out, never made up", () => {
    const [none, some] = words([
      task("a", "pip", "", null),
      task("b", "pip", "Task", at(27, 8, 1)),
    ]);
    expect(none).toEqual([false, null]);
    expect(some).toEqual([false, "Updated 8:01 AM"]);
  });
});

describe("what a link lets the bot it is sent to read", () => {
  const names: Record<string, string> = { pip: "Pip", otto: "Otto" };
  const keyed = (tasks: { botId: string; startedByBot?: string }[]) =>
    tasks.map((each, at) => ({ key: `task-${at}`, ...each }));
  const reach = (
    tasks: { botId: string; startedByBot?: string }[],
    reader: { id: string; name: string; worksOn?: string } = { id: "mira", name: "Mira" },
  ) => linkReach(reader, keyed(tasks), (id) => names[id] ?? null, false);

  it("#6479: another bot's task is named with its later messages and its end", () => {
    expect(reach([{ botId: "pip" }])).toBe(
      "Sending this link may let Mira read Pip's chat, including later messages. You can unlink it.",
    );
    expect(reach([{ botId: "pip" }, { botId: "otto" }, { botId: "mira" }])).toBe(
      "Sending these links may let Mira read other bots' chats, including later messages. You can unlink them.",
    );
  });

  it("#7262: another person's chat is named as theirs on an engine several people share", () => {
    const people = { sam: { name: "Sam" }, kit: { name: "Kit" }, owner: { owner: true as const } };
    const shared = (...whose: (keyof typeof people | null)[]) =>
      linkReach(
        { id: "mira", name: "Mira" },
        whose.map((who, at) => ({
          ...{ key: `task-${at}`, botId: "pip" },
          ...(who && { whose: people[who] }),
        })),
        (id) => names[id] ?? null,
        false,
      );
    const one = (chat: string) =>
      `Sending this link may let Mira read ${chat}, including later messages. You can unlink it.`;
    expect(shared("sam")).toBe(one("Sam's chat with Pip"));
    expect(shared("owner")).toBe(one("the owner's chat with Pip"));
    expect(shared(null)).toBe(one("Pip's chat"));
    const more = (chats: string) =>
      `Sending these links may let Mira read ${chats}, including later messages. You can unlink them.`;
    expect(shared("sam", null)).toBe(more("other bots' chats, also Sam's"));
    expect(shared("sam", "kit", "sam")).toBe(more("other bots' chats, also Sam's and Kit's"));
    expect(shared(null, null)).toBe(more("other bots' chats"));
  });

  it("#7262: a draft that links more than one message can says how many to remove, by the engine's own limit", () => {
    expect(MAX_LINKED_CHATS).toBe(MAX_MESSAGE_LINKS);
    expect(tooManyLinks(MAX_LINKED_CHATS)).toBeNull();
    expect(tooManyLinks(MAX_LINKED_CHATS + 2)).toBe(
      "One message can link 8 chats. Remove 2 to send it.",
    );
  });

  it("#6479: nothing is said of a task the bot reads anyway", () => {
    expect(reach([])).toBeNull();
    expect(reach([{ botId: "mira" }, { botId: "pip", startedByBot: "mira" }])).toBeNull();
  });

  it("#6479: nothing is said of a task the chat links already, until it is unlinked there", () => {
    const mira = { id: "mira", name: "Mira" };
    const own = { id: "m1", role: "user" as const };
    const link = (state: SentThreadLink["state"]) => [{ key: "task-0", title: "Letters", state }];
    const after = (item: LinkingItem) =>
      linkReach(mira, keyed([{ botId: "pip" }]), (id) => names[id] ?? null, false, {
        items: [item],
        interSession: [],
      });
    expect(after({ ...own, links: link("open") })).toBeNull();
    // Settled when that message was served, and in the list again: that link reaches it again too.
    expect(after({ ...own, links: link("archived") })).toBeNull();
    const line = reach([{ botId: "pip" }]);
    expect(line).toContain("may let Mira read Pip's chat");
    expect(after({ ...own, links: link("unlinked") })).toBe(line);
    expect(after({ ...own, links: [{ key: "task-9", title: "Plan", state: "open" }] })).toBe(line);
    // What gives this chat's bot nothing: a copy of a message to another bot, a bot's or a
    // routine's own message, and one brought over.
    const others: Partial<LinkingItem>[] = [
      { handedTo: { botId: "otto", taskKey: "task-7", state: "open" } },
      { sender: "bot" },
      { sender: "check-in" },
      { broughtOver: true },
    ];
    for (const none of others) expect(after({ ...own, ...none, links: link("open") })).toBe(line);
  });

  it("#6479: a message to another bot says nothing of Unlink, which ends nothing from this chat", () => {
    const handed = (tasks: { botId: string }[]) =>
      linkReach({ id: "otto", name: "Otto" }, keyed(tasks), (id) => names[id] ?? null, true, {
        items: [
          { id: "m1", role: "user", links: [{ key: "task-0", title: "Letters", state: "open" }] },
        ],
        interSession: [],
      });
    // Said although this chat links it: that is for this chat's own bot.
    expect(handed([{ botId: "pip" }])).toBe(
      "Sending this link may let Otto read Pip's chat, including later messages.",
    );
    expect(handed([{ botId: "pip" }, { botId: "mira" }])).toBe(
      "Sending these links may let Otto read other bots' chats, including later messages.",
    );
  });

  it("#6479: a bot working elsewhere explains why a link to another bot's task won't help", () => {
    const reader = { id: "mira", name: "Mira", worksOn: "studio" };
    expect(reach([{ botId: "mira" }], reader)).toBeNull();
    for (const task of [{ botId: "pip" }, { botId: "pip", startedByBot: "mira" }]) {
      expect(reach([task], reader)).toBe(
        "Mira can only read its own chats while working on another computer. A link to another bot's chat works once it's back.",
      );
    }
  });
});
