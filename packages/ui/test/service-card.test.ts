// What waits from Slack and Discord in a chat (#4187): what each card says and offers, what a press
// sends, what stays on screen when the engine tells of it no more, and where the app shows that
// something waits. The looks are in visual/service-cards.visual.spec.ts.
import {
  badgeCount,
  initialState,
  MAX_SERVICE_LINKS,
  serviceChannel,
  type ServiceLink,
  type BridgeCommand,
  type ChatServiceName,
  type ClawtrateBridge,
  type ServiceLinksState,
  type ServicePostFailure,
  type ServiceWaitCard,
  type Task,
  type TranscriptItem,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { arrange } from "../src/arrangement.ts";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { pendingCards, placeCards } from "../src/cards/placement.ts";
import { ServiceCardView } from "../src/cards/ServiceCard.tsx";
import {
  lateLine,
  outcomeWords,
  readFirstLine,
  startOf,
  staysLine,
  waitTitle,
} from "../src/cards/service-card-words.ts";
import {
  openWaits,
  useServiceWaits,
  waitsAfter,
  type ServiceWaits,
  type ShownWait,
} from "../src/cards/service-waits.ts";
import { needsYouRows, settledAfter } from "../src/needs-you/fold.ts";
import { needsYouWords } from "../src/needs-you/words.ts";
import { taskState } from "../src/run-state.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute).getTime();

type Reply = NonNullable<ServiceWaitCard["reply"]>;
const card = (
  over: Partial<ServiceWaitCard> = {},
  reply: Partial<Reply> = {},
): ServiceWaitCard => ({
  seq: 7,
  stands: "post",
  service: "slack",
  place: "#rota",
  at: at(23, 14, 31),
  sentAt: at(23, 14, 10),
  messageId: "m1",
  turnId: "t1",
  reply: {
    text: "The light is on.",
    files: [],
    digest: "d1",
    part: false,
    why: null,
    again: false,
    ...reply,
  },
  ...over,
});
const { reply: _none, ...withoutReply } = card();
const late = (over: Partial<ServiceWaitCard> = {}): ServiceWaitCard => ({
  ...withoutReply,
  stands: "start",
  turnId: null,
  ...over,
});
const shown = (from: ServiceWaitCard, over: Partial<ShownWait> = {}): ShownWait => ({
  ...from,
  seen: true,
  gone: false,
  dismissed: false,
  ...over,
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const buttons = (root: Instance) => root.findAll((node) => node.type === "button");
const named = (root: Instance, label: string) =>
  buttons(root).find((node) => textOf(node) === label)!;
const press = (root: Instance, label: string) =>
  act(async () => (named(root, label).props.onClick as () => void)());
const alerts = (root: Instance) =>
  root.findAll((node) => node.type === "p" && node.props.role === "alert").map(textOf);

let view: Renderer | undefined;
afterEach(async () => {
  await act(() => view?.unmount());
  view = undefined;
});

const drawn = (wait: ShownWait, decide: ServiceWaits["decide"], connected = true) =>
  createElement(
    CardEnvContext.Provider,
    { value: { connected } as unknown as CardEnv },
    createElement(ServiceCardView, { wait, domId: "card", decide }),
  );
async function draw(wait: ShownWait, decide: ServiceWaits["decide"] = async () => {}, on = true) {
  await act(() => {
    view = create(drawn(wait, decide, on));
  });
  return view!.root;
}
const redraw = (wait: ShownWait, decide: ServiceWaits["decide"] = async () => {}) =>
  act(() => view!.update(drawn(wait, decide)));

describe("a reply others would see", () => {
  it("#5898: an unnamed channel has its Settings time and opens its own address while Post waits", async () => {
    const now = at(23, 12, 0);
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const link: ServiceLink = {
      service: "slack",
      workspace: "Garden",
      workspaceId: "W1",
      id: "one",
      botId: "garden",
      place: null,
      placeId: "C1",
      direct: false,
      audience: "shared",
      by: null,
      linkedAt: at(23, 9, 2),
      use: null,
      read: null,
      trouble: null,
    };
    const one = shown(card({ place: null, link, channel: { linkedAt: link.linkedAt } }));
    const root = await draw(one);
    const anchors = () => root.findAll((node) => node.type === "a");
    const check = (where: string, id: string) => {
      const [heading] = root.findAll((node) => node.type === "h2");
      expect(textOf(heading!).replace(/\s/gu, " ")).toBe(`Post this in ${where}?`);
      expect(root.findAll((node) => node.type === "section")[0]!.props["aria-labelledby"]).toBe(
        heading!.props.id,
      );
      expect(
        anchors().map((node) => ({
          ...node.props,
          "aria-label": String(node.props["aria-label"]).replace(/\s/gu, " "),
        })),
      ).toMatchObject([
        {
          href: `https://slack.com/app_redirect?team=W1&channel=${id}`,
          "aria-label": `Open in Slack, ${where}`,
        },
      ]);
      expect(textOf(root)).toContain("Everyone there sees it.");
    };
    check("the channel you linked at 9:02 AM", "C1");
    const other = { ...link, id: "two", placeId: "C2", linkedAt: at(22, 9, 2) };
    await redraw({ ...one, link: other, channel: { linkedAt: other.linkedAt } });
    check("the channel you linked on Dec 22 at 9:02 AM", "C2");
    await redraw({ ...one, link: { ...other, linkedAt: link.linkedAt } });
    check("the channel you linked at 9:02 AM", "C2");
    await redraw({ ...one, workspace: "Harbour Press" });
    check("the channel you linked at 9:02 AM in Harbour Press", "C1");
    await redraw({ ...one, link: { ...link, placeId: "bad address" } });
    expect(anchors()).toEqual([]);
    await redraw({ ...one, gone: true });
    expect(anchors()).toEqual([]);
    await redraw({ ...one, stands: "start" });
    expect(anchors()).toEqual([]);
  });

  it("#5898: matching channel names use a distinct Discord server or the time linked", () => {
    const link: ServiceLink = {
      service: "discord",
      workspace: "Garden",
      workspaceId: "1",
      id: "one",
      botId: "garden",
      place: "#general",
      direct: false,
      audience: "shared",
      by: null,
      linkedAt: at(23, 9, 2),
      use: null,
      read: null,
      trouble: null,
    };
    const other = { ...link, id: "two", botId: "harbour", workspace: "Harbour", workspaceId: "2" };
    const title = (one: ServiceLink, two: ServiceLink) =>
      waitTitle(
        card({ place: one.place, service: one.service, channel: serviceChannel(one, [one, two]) }),
        at(23, 12, 0),
      ).replace(/\s/gu, " ");
    expect(title(link, other)).toBe("Post this in #general in Garden on Discord?");
    expect(title(other, link)).toBe("Post this in #general in Harbour on Discord?");
    expect(title(link, { ...other, workspace: "Garden" })).toBe(
      "Post this in #general on Discord, linked at 9:02 AM?",
    );
    expect(title({ ...link, workspace: null }, other)).toBe(
      "Post this in #general on Discord, linked at 9:02 AM?",
    );
    expect(title(link, { ...other, service: "slack" })).toBe("Post this in #general on Discord?");
  });

  it("#4187: the card asks with the place, says who sees it, and shows exactly what is posted", async () => {
    const files = [
      { id: "f1", name: "rota.csv", stays: false },
      { id: "f2", name: "plan.txt", stays: true },
    ];
    const decide = vi.fn(async () => {});
    const wait = shown(card({ channel: { linkedAt: 1 } }, { files, text: "On:\n  • Hall" }));
    const root = await draw(wait, decide);
    expect(root.findAll((node) => node.type === "h2").map(textOf)).toEqual([
      "Post this in #rota on Slack?",
    ]);
    expect(root.findAll((node) => node.type === "p").map(textOf)).toEqual([
      "Everyone in #rota sees it.",
      "On:\n  • Hall",
      "plan.txt can't be sent there. It stays here.",
    ]);
    expect(root.findAll((node) => node.type === "li").map(textOf)).toEqual(["rota.csv"]);
    expect(buttons(root).map(textOf)).toEqual(["Post", "Don’t post"]);
    await press(root, "Post");
    expect(decide).toHaveBeenCalledExactlyOnceWith(wait, "post");
  });

  it("#4187: an answer for the person's own direct messages says that only they see it", async () => {
    const root = await draw(shown(card({ place: null, direct: true })));
    expect(textOf(root.findAll((node) => node.type === "p")[0]!)).toBe("Only you see it there.");
  });

  it("#4187: an answer written after a read of the channel says so, as long as its words stand there", async () => {
    const root = await draw(shown(card({ read: "channel" })));
    const lines = () => root.findAll((node) => node.type === "p").map(textOf);
    expect(lines()).toContain("Written after reading #rota.");
    await redraw(shown(card({ read: "thread" })));
    expect(lines()).toContain("Written after reading this thread in #rota.");
    await redraw(shown(card({ read: "channel", place: null })));
    expect(lines()).toContain("Written after reading the channel.");
    await redraw(shown(card({ read: "channel", stands: "posting" })));
    expect(lines()).toContain("Written after reading #rota.");
    await redraw(shown(card({ read: "channel", stands: "posted" })));
    expect(textOf(root)).not.toContain("Written after");
    await redraw(shown(card({})));
    expect(textOf(root)).not.toContain("Written after");
  });

  it("#4187: an answer that waits because of an earlier request says why, and what ends that, while it waits", async () => {
    const readFirst = { accounts: ["desk@example.com"], canAllow: true };
    const line =
      "You asked to read answers with desk@example.com first, so answers in this chat wait for " +
      "you. Allow the account for a request, or start a new chat, to end that.";
    const root = await draw(shown(card({ place: null, direct: true, readFirst })));
    const lines = () => root.findAll((node) => node.type === "p").map(textOf);
    expect(lines()).toEqual(["Only you see it there.", "The light is on.", line]);
    await redraw(shown(card({ place: null, direct: true })));
    expect(lines()).toEqual(["Only you see it there.", "The light is on."]);
    await redraw(shown(card({ stands: "posting", place: null, direct: true, readFirst })));
    expect(textOf(root)).not.toContain("You asked to read");

    expect(readFirstLine({ ...readFirst, canAllow: false })).toBe(
      "You asked to read answers with desk@example.com first, so answers in this chat wait for " +
        "you. To end that, start a new chat.",
    );
    const accounts = ["desk@example.com", "home@example.com"];
    expect(readFirstLine({ accounts, canAllow: true })).toBe(
      "You asked to read answers with desk@example.com and home@example.com first, so answers in " +
        "this chat wait for you. Allow the accounts for a request, or start a new chat, to end that.",
    );
    expect(readFirstLine({ accounts: [], canAllow: false })).toBe(
      "You asked to read answers first, so answers in this chat wait for you. To end that, start a " +
        "new chat.",
    );
  });

  it.each([
    ["slack", "Post this in Slack?"],
    ["discord", "Post this in Discord?"],
  ] as const)(
    "#4187: a place with no name in %s is asked about by the service",
    async (service, title) => {
      const root = await draw(shown(card({ service, place: null })));
      expect(root.findAll((node) => node.type === "h2").map(textOf)).toEqual([title]);
      expect(textOf(root.findAll((node) => node.type === "p")[0]!)).toBe("Everyone there sees it.");
    },
  );

  it.each([
    ["#rota", "Harbour Press", "Post this in #rota in Harbour Press on Slack?"],
    ["#rota", "Bakery", "Post this in #rota in Bakery on Slack?"],
    [null, "Bakery", "Post this in a channel in Bakery on Slack?"],
  ])(
    "#6454: the card for %s names its workspace, %s, beside the channel",
    async (place, workspace, title) => {
      const root = await draw(shown(card({ place, workspace })));
      expect(root.findAll((node) => node.type === "h2").map(textOf)).toEqual([title]);
    },
  );

  it("#6454: a late message says which workspace it was asked in", () => {
    const now = at(23, 15, 0);
    expect(lateLine(late({ workspace: "Bakery" }), now)).toMatch(
      /^Asked in #rota in Bakery on Slack at /,
    );
  });

  it("#4187: a long reply says it shows only the start, and Post comes once all of it is open", async () => {
    const text = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
    const root = await draw(shown(card({}, { text })));
    const words = () => textOf(root.findAll((node) => node.props.className === "service-text")[0]!);
    expect(words()).toBe(`${text.split("\n").slice(0, 16).join("\n")}…`);
    expect(textOf(root)).toContain("This is only the start. Read all of it before you post it.");
    expect(buttons(root).map(textOf)).toEqual(["Show all of it", "Don’t post"]);
    await press(root, "Show all of it");
    expect(words()).toBe(text);
    expect(buttons(root).map(textOf)).toEqual(["Post", "Don’t post"]);
    // Another answer is read whole again.
    await redraw(shown(card({}, { text: `${text}\nLine 31`, digest: "d2" })));
    expect(buttons(root).map(textOf)).toEqual(["Show all of it", "Don’t post"]);
  });

  it("#4187: a long reply that had its yes can go again without being opened, and nothing asks to read it first", async () => {
    const text = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
    const decide = vi.fn(async () => {});
    const failed = shown(card({ stands: "failed" }, { text, part: true, again: true }));
    const root = await draw(failed, decide);
    expect(buttons(root).map(textOf)).toEqual(["Show all of it", "Try again"]);
    expect(textOf(root)).toContain("This is only the start.");
    expect(textOf(root)).not.toContain("before you post it");
    await press(root, "Try again");
    expect(decide).toHaveBeenCalledWith(failed, "again");
    await redraw(shown(card({ stands: "posting" }, { text })));
    expect(buttons(root).map(textOf)).toEqual(["Show all of it"]);
    expect(textOf(root)).not.toContain("before you post it");
  });

  it("#4187: an answer that changed before Post got there isn't posted, and the card says so", async () => {
    const refused = async () => {
      throw new Error("The answer has changed. Look at it again.");
    };
    const root = await draw(shown(card()), refused);
    await press(root, "Post");
    expect(alerts(root)).toEqual(["This didn't go through."]);
    await redraw(shown(card({}, { text: "The light is off.", digest: "d2" })), refused);
    expect(alerts(root)).toEqual(["The answer has changed. Look at it again."]);
    expect(textOf(root)).toContain("The light is off.");
  });

  it("#4187: a Post whose answer was lost says so only while the reply still waits", async () => {
    const root = await draw(shown(card()), async () => {
      throw new Error(
        "OutcomeUnknownError: Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      );
    });
    await press(root, "Post");
    expect(alerts(root)).toEqual(["This may not have gone through."]);
    await redraw(shown(card({ stands: "posted" })));
    expect(alerts(root)).toEqual([]);
    expect(textOf(root)).toBe("Posted in #rota.");
  });

  it("#4187: nothing can be pressed while the engine is away, and one press is one Post", async () => {
    const away = await draw(shown(card()), undefined, false);
    expect(buttons(away).every((node) => node.props.disabled === true)).toBe(true);
    await act(() => view!.unmount());
    let release = (): void => {};
    const decide = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const root = await draw(shown(card()), decide);
    await press(root, "Post");
    await press(root, "Post");
    expect(decide).toHaveBeenCalledOnce();
    await act(async () => release());
  });

  it("#4187: what became of it is one line, and Try again is there only where the engine offers it", async () => {
    const root = await draw(shown(card({ stands: "posting" })));
    expect(textOf(root)).toBe("Posting…Waiting for Slack to confirm it.The light is on.");
    expect(buttons(root)).toEqual([]);
    await redraw(shown(card({ stands: "posted" })));
    expect(textOf(root)).toBe("Posted in #rota.");
    await redraw(shown(card({ stands: "ended" })));
    expect(textOf(root)).toBe("Not posted.");
    await redraw(shown(card({ stands: "uncertain" })));
    expect(textOf(root)).toBe("Slack didn't confirm itLook in #rota before you post it yourself.");
    expect(buttons(root)).toEqual([]);
    await redraw(shown(card({ stands: "failed" }, { why: "place-gone" })));
    expect(textOf(root)).toBe("Not posted#rota is gone in Slack.");
    const decide = vi.fn(async () => {});
    const again = shown(card({ stands: "failed" }, { why: "slow-down", again: true }));
    await redraw(again, decide);
    expect(textOf(root)).toContain("The light is on.");
    expect(buttons(root).map(textOf)).toEqual(["Try again"]);
    await press(root, "Try again");
    expect(decide).toHaveBeenCalledExactlyOnceWith(again, "again");
  });

  it.each([
    ["not-linked", "This chat isn't linked any more."],
    ["app-removed", "Clawtrate was removed in Discord."],
    ["sign-in-ended", "Clawtrate's sign-in to Discord ended."],
    ["permission-missing", "Clawtrate is missing a permission in Discord."],
    ["place-gone", "The place is gone in Discord."],
    ["too-long", "It's too long for Discord."],
    ["too-late", "Discord stopped waiting for it."],
    ["slow-down", "Discord asked Clawtrate to slow down."],
    ["away", "Discord couldn't deliver it."],
    ["refused", "Discord refused it."],
    [null, "It didn't get to Discord."],
    ["constructor", "It didn't get to Discord."],
  ])("#4187: why a reply isn't there is said in a sentence: %s", (why, line) => {
    const failed = card(
      { stands: "failed", service: "discord", place: null },
      { why: why as ServicePostFailure | null },
    );
    expect(outcomeWords(failed)).toEqual({ title: "Not posted", line });
  });

  it("#4187: of one that went in part, that is said, and that only the rest goes again", () => {
    const part = card({ stands: "failed" }, { part: true, why: "refused", again: true });
    expect(outcomeWords(part)).toEqual({
      title: "Only part of this was posted in #rota",
      line: "Slack refused it. Try again sends only what isn't there yet.",
    });
    const over = card({ stands: "failed" }, { part: true, why: "refused" });
    expect(outcomeWords(over).line).toBe("Slack refused it. Look there before you post the rest.");
  });

  it("#4187: one that was stopped after a part of it says that part is there, with nothing to press", async () => {
    const stopped = card({ stands: "ended" }, { part: true });
    expect(outcomeWords(stopped)).toEqual({
      title: "Only part of this was posted in #rota",
      line: "Look there before you post the rest.",
    });
    const root = await draw(shown(stopped));
    expect(textOf(root)).toBe(
      "Only part of this was posted in #rotaLook there before you post the rest.",
    );
    expect(buttons(root)).toEqual([]);
  });

  it("#4187: one with a part nobody confirmed never says that this part isn't there", () => {
    const unsure = card({ stands: "uncertain" }, { part: true });
    expect(outcomeWords(unsure)).toEqual({
      title: "Slack didn't confirm it",
      line: "Look in #rota before you post it yourself.",
    });
  });

  it("#4187: a reply with something hidden can't be posted from here, and the card says why", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n");
    const root = await draw(shown(card({}, { text: lines, hidden: true })));
    expect(textOf(root)).toContain(
      "Part of this can't be shown here, so you can't post it from here.",
    );
    expect(textOf(root)).not.toContain("before you post it");
    expect(buttons(root).map(textOf)).toEqual(["Show all of it", "Don’t post"]);
    await press(root, "Show all of it");
    expect(buttons(root).map(textOf)).toEqual(["Don’t post"]);
  });

  it("#6396: one that can't get to its place any more says the answer is here", () => {
    expect(outcomeWords(card({ stands: "expired", service: "discord" }))).toEqual({
      title: "The answer is here, but it can no longer be posted to Discord.",
      line: null,
    });
    expect(outcomeWords(card({ stands: "expired" }))).toEqual({
      title: "Not posted. Slack stopped waiting, so the answer is only here.",
      line: null,
    });
  });

  it("#9300: one that went in part and can't go on says so, and that the whole answer is here", () => {
    expect(outcomeWords(card({ stands: "expired", service: "discord" }, { part: true }))).toEqual({
      title: "Only part of this was posted in #rota",
      line: "The whole answer is here, but the rest can no longer be posted to Discord.",
    });
  });
});

describe("a message that got here late", () => {
  it("#4187: the card says when it was asked and when it came, with Answer and Don't answer", async () => {
    const now = at(23, 15, 0);
    vi.setSystemTime(now);
    const decide = vi.fn(async () => {});
    const wait = shown(late());
    const root = await draw(wait, decide);
    expect(root.findAll((node) => node.type === "h2").map(textOf)).toEqual(["Answer this now?"]);
    expect(root.findAll((node) => node.type === "p").map(textOf)).toEqual([
      "Asked in #rota on Slack at 2:10 PM. It got here late, at 2:31 PM.",
    ]);
    expect(buttons(root).map(textOf)).toEqual(["Answer", "Don’t answer"]);
    await press(root, "Answer");
    expect(decide).toHaveBeenCalledExactlyOnceWith(wait, "answer");
    vi.useRealTimers();
  });

  it("#4187: where it was asked is said, also in direct messages and in a place with no name", () => {
    const line = (over: Partial<ServiceWaitCard>) => lateLine(late(over), at(23, 15, 0));
    expect(line({ direct: true, place: null })).toBe(
      "Asked in your direct messages on Slack at 2:10 PM. It got here late, at 2:31 PM.",
    );
    expect(line({ service: "discord", place: null })).toBe(
      "Asked in Discord at 2:10 PM. It got here late, at 2:31 PM.",
    );
  });

  it("#4187: a time that isn't today has its day", () => {
    const line = (sentAt: number, came: number, now: number) =>
      lateLine({ sentAt, at: came, place: "#rota", service: "slack" }, now);
    const [sent, came] = [at(23, 14, 10), at(23, 14, 31)];
    expect(line(sent, came, at(24, 9, 0))).toBe(
      "Asked in #rota on Slack yesterday at 2:10 PM. It got here late, at 2:31 PM.",
    );
    expect(line(sent, came, at(28, 9, 0))).toBe(
      "Asked in #rota on Slack on Dec 23 at 2:10 PM. It got here late, at 2:31 PM.",
    );
    expect(line(sent, at(24, 8, 0), at(24, 9, 0))).toBe(
      "Asked in #rota on Slack yesterday at 2:10 PM. It got here late, today at 8:00 AM.",
    );
    expect(line(sent, at(24, 8, 0), at(25, 9, 0))).toBe(
      "Asked in #rota on Slack on Dec 23 at 2:10 PM. It got here late, yesterday at 8:00 AM.",
    );
  });
});

describe("a link that ends or moves while its card is open", () => {
  it("#4187: the reply can't be posted from here any more, and the card says so", async () => {
    const [gone] = waitsAfter([shown(card())], []);
    const root = await draw(gone!);
    expect(textOf(root)).toBe(
      "This isn't waiting any moreThe link to Slack ended or moved, so it can't be posted from here.",
    );
    expect(buttons(root)).toEqual([]);
    expect(openWaits([gone!])).toEqual([]);
  });

  it("#4187: one that was going out is never called posted, nor offered again", () => {
    const [sending, failed, posted] = waitsAfter(
      [
        shown(card({ seq: 1, stands: "posting" })),
        shown(card({ seq: 2, stands: "failed" }, { again: true, part: true, why: "refused" })),
        shown(card({ seq: 3, stands: "posted" })),
      ],
      [],
    );
    expect(outcomeWords(sending!, sending).title).toBe("Slack didn't confirm it");
    expect(outcomeWords(failed!, failed).line).toBe(
      "Slack refused it. Look there before you post the rest.",
    );
    expect(outcomeWords(posted!, posted).title).toBe("Posted in #rota.");
  });
});

describe("what the chat reads", () => {
  const links = (botId = "maple") =>
    ({ offered: ["slack"], links: [{ id: "l1", botId }] }) as unknown as ServiceLinksState;
  const task = (waits: Task["serviceWaits"]) =>
    ({ key: "k1", botId: "maple", ...(waits && { serviceWaits: waits }) }) as Task;
  const waiting = [{ seq: 7, stands: "post", service: "slack", place: "#rota", at: 1 }] as const;

  /** The hook as the conversation draws it, over an engine that has `has` to tell. */
  async function chat(has: ServiceWaitCard[], initialLinks = links()) {
    const engine = { has, down: false, settled: false };
    const sent: BridgeCommand[] = [];
    let now!: ServiceWaits;
    const state = { ...initialState };
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      invoke: async (command: BridgeCommand) => {
        sent.push(command);
        if (engine.down) throw new Error("away");
        if (engine.settled && command.type === "decideServiceWait")
          throw new Error("This was already settled.");
        return command.type === "readServiceWaits" ? engine.has : undefined;
      },
    } as unknown as ClawtrateBridge;
    function Chat(props: {
      task: Task;
      hello: number;
      connected: boolean;
      links: ServiceLinksState | undefined;
      runs: { anchorItemId: string }[];
    }) {
      const connection = {
        ...initialState.connection,
        gatewayId: "here",
        status: props.connected ? ("connected" as const) : ("reconnecting" as const),
        hello: props.hello,
      };
      now = useServiceWaits(
        props.task,
        props.runs as never,
        connection,
        props.links,
        bridge.invoke,
      );
      return null;
    }
    let props: Parameters<typeof Chat>[0] = {
      task: task([...waiting]),
      hello: 1,
      connected: true,
      links: initialLinks,
      runs: [],
    };
    const element = () => createElement(Chat, props);
    await act(async () => {
      view = create(element());
    });
    return {
      engine,
      sent,
      now: () => now.waits.map(({ gone, stands }) => (gone ? `${stands}, gone` : stands)),
      decide: async (what: Parameters<ServiceWaits["decide"]>[1]) => {
        // Caught in here: act leaves out what follows a press when the press itself fails.
        let refused: unknown = null;
        await act(() =>
          now.decide(now.waits[0]!, what).catch((error: unknown) => {
            refused = error;
          }),
        );
        return refused;
      },
      change: (next: Partial<typeof props>) =>
        act(async () => {
          props = { ...props, ...next };
          view!.update(element());
        }),
    };
  }

  it("#4187: a reply posted from Slack's own card meanwhile says so in the open chat", async () => {
    const { change, engine, now } = await chat([card()]);
    expect(now()).toEqual(["post"]);
    engine.has = [card({ stands: "posted" })];
    await change({ task: task(undefined) });
    expect(now()).toEqual(["posted"]);
  });

  it("#8259: a posting card retries a failed read when the last wait leaves the task list", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { change, engine, now } = await chat([card({ stands: "posting" })]);
    engine.down = true;
    await change({ task: task(undefined) });
    expect(now()).toEqual(["posting"]);
    engine.down = false;
    engine.has = [card({ stands: "posted" })];
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(now()).toEqual(["posted"]);
  });

  it("#5533: a reply posted before the task list told that it waits says so by itself", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { change, engine, now, sent } = await chat([card()]);
    // The list goes from nothing that waits to nothing that waits.
    await change({ task: task(undefined) });
    expect(now()).toEqual(["post"]);
    engine.has = [card({ stands: "posted" })];
    // The next read fails, and the one after it doesn't.
    engine.down = true;
    await act(() => vi.advanceTimersByTimeAsync(3_000).then(() => {}));
    expect(now()).toEqual(["post"]);
    engine.down = false;
    await act(() => vi.advanceTimersByTimeAsync(5_000).then(() => {}));
    expect(now()).toEqual(["posted"]);
    // Settled, so nothing is read any more.
    const reads = sent.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000).then(() => {}));
    expect(sent).toHaveLength(reads);
  });

  it("#7187: a reply going out from another window says how it ended, also when the reads just as it ends fail", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}));
    // This window has read that it is going out, or still offers it.
    for (const stands of ["posting", "post"] as const) {
      const { change, engine, now, sent } = await chat([card({ stands })]);
      await change({ task: task([{ ...waiting[0], stands }]) });
      expect(now()).toEqual([stands]);
      // It went out: the list empties, and the read that follows fails, as does the next.
      engine.has = [card({ stands: "posted" })];
      engine.down = true;
      await change({ task: task(undefined) });
      await wait(5_000);
      expect(now()).toEqual([stands]);
      engine.down = false;
      await wait(5_000);
      expect(now()).toEqual(["posted"]);
      // Settled, so nothing is read any more, and nothing was ever posted from here.
      const reads = sent.length;
      await wait(60_000);
      expect(sent).toHaveLength(reads);
      expect(sent.every(({ type }) => type === "readServiceWaits")).toBe(true);
      await act(() => view!.unmount());
    }
  });

  it("#7187: Post pressed here says how it ended once a read gets through, and posts once", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { change, decide, engine, now, sent } = await chat([card()]);
    await decide("post");
    engine.has = [card({ stands: "posted" })];
    engine.down = true;
    await change({ task: task(undefined) });
    engine.down = false;
    await act(() => vi.advanceTimersByTimeAsync(5_000).then(() => {}));
    expect(now()).toEqual(["posted"]);
    expect(sent.filter(({ type }) => type === "decideServiceWait")).toHaveLength(1);
  });

  it("#9300: Try again goes by itself when its time is up, also when that read fails at first", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const failed = { stands: "failed", service: "discord" } as const;
    const { change, engine, now, sent } = await chat([
      card(failed, { why: "slow-down", again: true, againMs: 60_000 }),
    ]);
    await change({ task: task(undefined) });
    const reads = sent.length;
    engine.has = [card({ ...failed, stands: "expired" })];
    await act(async () => void (await vi.advanceTimersByTimeAsync(59_000)));
    expect(now()).toEqual(["failed"]);
    expect(sent).toHaveLength(reads);
    engine.down = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
    expect(now()).toEqual(["failed"]);
    engine.down = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(now()).toEqual(["expired"]);
    // With nothing left to wait for, nothing is read again.
    const over = sent.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(20 * 60_000)));
    expect(sent).toHaveLength(over);
  });

  it("#7187: with every card settled, a read that fails isn't tried again", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { change, engine, now, sent } = await chat([card()]);
    engine.has = [card({ stands: "posted" })];
    await change({ task: task(undefined) });
    expect(now()).toEqual(["posted"]);
    engine.down = true;
    await change({ hello: 2 });
    const reads = sent.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000).then(() => {}));
    expect(sent).toHaveLength(reads);
  });

  it("#4187: the cards stay through a lost connection and are read again after it", async () => {
    const { change, engine, now, sent } = await chat([card()]);
    await change({ connected: false });
    expect(now()).toEqual(["post"]);
    engine.has = [card({ stands: "uncertain" })];
    await change({ connected: true, hello: 2 });
    expect(now()).toEqual(["uncertain"]);
    expect(sent).toHaveLength(2);
  });

  it("#4187: Post names what the card showed, and the chat is read again whatever came of it", async () => {
    const { decide, engine, now, sent } = await chat([card()]);
    engine.has = [card({ stands: "posted" })];
    await decide("post");
    expect(sent[1]).toMatchObject({
      type: "decideServiceWait",
      seq: 7,
      decision: "post",
      digest: "d1",
    });
    expect(now()).toEqual(["posted"]);
  });

  it("#4187: Don't post after a Post in another window shows the reply going out, not as kept back", async () => {
    const { decide, engine, now } = await chat([card()]);
    engine.has = [card({ stands: "posting" })];
    engine.settled = true;
    expect(await decide("dismiss")).toEqual(new Error("This was already settled."));
    expect(now()).toEqual(["posting"]);
  });

  it("#4187: an answered message leaves its card to the answer, and one not answered says so", async () => {
    const answered = await chat([late()]);
    answered.engine.has = [];
    await answered.decide("answer");
    expect(answered.now()).toEqual([]);
    await act(() => view!.unmount());

    const left = await chat([late()]);
    left.engine.has = [];
    await left.decide("dismiss");
    expect(left.now()).toEqual(["start, gone"]);
    const root = await draw(waitsAfter([shown(late(), { dismissed: true })], [])[0]!);
    expect(textOf(root)).toBe("Not answered.");
  });

  it("#4187: a message answered in another window has no card once its answer is under way", async () => {
    const { change, engine, now } = await chat([late()]);
    engine.has = [];
    await change({ task: task(undefined) });
    expect(now()).toEqual(["start, gone"]);
    await change({ runs: [{ anchorItemId: "m1" }] });
    expect(now()).toEqual([]);
  });

  it("#4187: when the bot's link ends, or goes to another bot, its open card is over", async () => {
    for (const next of [undefined, links("otto")]) {
      const { change, now } = await chat([card()]);
      await change({ links: next, task: task(undefined) });
      expect(now()).toEqual(["post, gone"]);
      await act(() => view!.unmount());
    }
  });

  it("#8078: a reply beyond the first 64 links opens in its chat and shows how it ended", async () => {
    const others = links("otto");
    const full = {
      ...others,
      links: Array.from({ length: MAX_SERVICE_LINKS }, (_, i) => ({
        ...others.links[0]!,
        id: `o${i}`,
      })),
    };
    const { change, engine, now, sent } = await chat([card()], full);
    expect(now()).toEqual(["post"]);
    engine.has = [card({ stands: "posted" })];
    await change({ task: task(undefined) });
    expect(now()).toEqual(["posted"]);
    expect(sent.map(({ type }) => type)).toEqual(["readServiceWaits", "readServiceWaits"]);
    await change({ task: { ...task(undefined), key: "another" } });
    expect(now()).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it("#4187: a chat whose bot has no link asks the engine nothing", async () => {
    const { change, sent } = await chat([]);
    sent.length = 0;
    await change({ links: links("otto"), hello: 2 });
    expect(sent).toEqual([]);
  });

  it("#4187: a read that fails while something waits is tried again", async () => {
    vi.useFakeTimers();
    const { change, engine, now } = await chat([]);
    engine.down = true;
    engine.has = [card()];
    await change({ hello: 2 });
    expect(now()).toEqual([]);
    engine.down = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(now()).toEqual(["post"]);
    vi.useRealTimers();
  });
});

describe("where it stands", () => {
  const item = (id: string, runId?: string) =>
    ({ id, timestamp: 1, ...(runId && { runId }) }) as unknown as TranscriptItem;
  const items = [item("m1"), item("a1", "t1"), item("a2", "t1"), item("m2")];
  const place = (services: ShownWait[]) => {
    const input = { runs: [], approvals: [], questions: [], items, interSession: [] };
    const none = { botMessages: [], mcpCalls: [] } as unknown as Parameters<typeof placeCards>[1];
    const { afterItem, trailing } = placeCards(input, none, [], [], { inTime: true, services });
    const ids = (refs: readonly { id: string }[]) => refs.map(({ id }) => id);
    return [...[...afterItem].map(([id, refs]) => [id, ids(refs)]), ["end", ids(trailing)]];
  };

  it("#4187: a reply's card is under its answer, and a late message's under the message", () => {
    expect(place([shown(card({ seq: 1 })), shown(late({ seq: 2, messageId: "m2" }))])).toEqual([
      ["a2", ["service-1"]],
      ["m2", ["service-2"]],
      ["end", []],
    ]);
  });

  it("#4187: with its chat's rows not loaded, one that waits is at the end and a settled one isn't shown", () => {
    const old = { messageId: "old", turnId: "older" };
    expect(
      place([
        shown(card({ seq: 1, ...old })),
        shown(card({ seq: 2, stands: "posted", ...old }), { seen: false }),
      ]),
    ).toEqual([["end", ["service-1"]]]);
  });

  it("#4187: Review goes to the oldest that waits, whichever kind it is", () => {
    const approvals = [{ id: "a", status: "pending", createdAt: at(23, 14, 32) }] as never;
    const services = openWaits([shown(card()), shown(card({ seq: 8, stands: "posted" }))]);
    const refs = pendingCards(
      { approvals, questions: [], services },
      { canApprove: true, canAnswer: true },
    );
    expect(refs).toEqual([
      { kind: "service", id: "service-7" },
      { kind: "approval", id: "a" },
    ]);
  });
});

describe("that something waits is seen without opening the chat", () => {
  const wait = (stands: "start" | "post" | "posting", place: string | null = "#rota") => ({
    seq: 7,
    stands,
    service: "slack" as ChatServiceName,
    place,
    at: 5,
    ...(place && { channel: { linkedAt: 1 } }),
  });
  const task = (key: string, ...waits: ReturnType<typeof wait>[]) =>
    ({
      key,
      botId: key,
      sessionId: key,
      title: "Rota",
      preview: null,
      updatedAt: 1,
      status: "done",
      unread: false,
      serviceWaits: waits,
    }) as Task;

  it("#4187: its task and its bot are marked as waiting, and one that is going out isn't", () => {
    expect(taskState(task("k", wait("post")), {}, "k")).toBe("waiting");
    expect(taskState(task("k", wait("start")), {}, "k")).toBe("waiting");
    expect(taskState(task("k", wait("posting")), {}, "k")).toBeNull();
    const tasks = { a: [task("a")], b: [task("b", wait("post"))] };
    expect(badgeCount(tasks, {}, null)).toBe(1);
    const bots = ["a", "b"].map((id) => ({ id, name: id })) as never;
    const prefs = { pinned: [], hidden: [], sort: "name" as const, manual: [], sections: [] };
    expect(arrange(bots, tasks, prefs).list.map(({ id }) => id)).toEqual(["b", "a"]);
  });

  it("#4187: what needs you names the place, and who a yes lets see it", () => {
    const bots = [{ id: "k", name: "Fern" }] as never;
    const words = (...waits: ReturnType<typeof wait>[]) =>
      needsYouRows(bots, { k: [task("k", ...waits)] }).map((row) => {
        const { change, decision, kind } = needsYouWords(row);
        return [kind, decision, change];
      });
    expect(words(wait("post"))).toEqual([
      ["Approval", "Post this in #rota on Slack?", "Posting lets everyone in #rota see it."],
    ]);
    expect(words(wait("post", null))).toEqual([
      ["Approval", "Post this in Slack?", "Posting lets everyone there see it."],
    ]);
    expect(words(wait("start"))).toEqual([
      ["Approval", "Answer this now?", "It got here late from Slack, so Fern hasn't started."],
    ]);
    expect(words(wait("posting"))).toEqual([]);
  });

  it("#6454: two channels of one name are told apart in what needs you, with the words of their cards", () => {
    const bots = [{ id: "k", name: "Fern" }] as never;
    const [harbour, bakery] = ["Harbour Press", "Bakery"].map((workspace, index) => ({
      ...wait("post"),
      seq: index + 1,
      workspace,
    }));
    const rows = needsYouRows(bots, { k: [task("k1", harbour!), task("k2", bakery!)] });
    expect(rows.map((row) => [row.taskKey, needsYouWords(row).decision])).toEqual([
      ["k1", "Post this in #rota in Harbour Press on Slack?"],
      ["k2", "Post this in #rota in Bakery on Slack?"],
    ]);
    // A long name is never cut while it waits, or the two could look the same.
    expect(rows.map((row) => needsYouWords(row).whole)).toEqual([true, true]);
    expect(needsYouWords(rows[0]!, true).whole).toBeUndefined();
    const [plain] = needsYouRows(bots, { k: [task("k", wait("post"))] });
    expect(needsYouWords(plain!).whole).toBeUndefined();
  });

  it("#4187: its row settles once it no longer waits, also while its task runs or waits on something else", () => {
    const bots = [{ id: "k", name: "Fern" }] as never;
    const two = [wait("post"), { ...wait("post"), seq: 8 }];
    const before = needsYouRows(bots, { k: [task("k", ...two)] });
    const open = needsYouRows(bots, { k: [task("k", two[1]!)] });
    const after = settledAfter(before, open, [], [], () => "running");
    expect(after.settled.map((row) => row.asking.requestId)).toEqual(["service-7"]);
    expect(after.aside).toEqual([]);
  });
});

it("#4187: files that stay are named together, and a cut never splits a word", () => {
  const stay = (...names: string[]) => names.map((name) => ({ name, stays: true }));
  expect(staysLine([{ name: "a.txt", stays: false }])).toBeNull();
  expect(staysLine(stay("a.txt", "b.txt", "c.txt"))).toBe(
    "a.txt, b.txt and c.txt can't be sent there. They stay here.",
  );
  expect(startOf("Short.")).toBeNull();
  const start = startOf("lantern ".repeat(400))!;
  expect(start.endsWith("lantern")).toBe(true);
  expect(start.length).toBeLessThanOrEqual(1_200);
});
