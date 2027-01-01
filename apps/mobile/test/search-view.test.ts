// What the iPhone's search screen shows for a query (docs/design/search.md, sections 4, 7, 8,
// 10, 11 and 12; `src/presentation/search.ts`): for the chosen scope, only the groups that found
// something, in section 5's order, cut short with "See all" in All and "Show all" in a scope; a
// group's failure, stale and indexing lines; the status lines; what the live region says; and
// every name, title, snippet, address and gateway message scrubbed before it matches or draws.

import {
  initialState,
  type Bot,
  type ClawtrateState,
  type MessageSearch,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { rowTime, stampTime } from "../../../packages/ui/src/format.ts";
import { dayAndTime, type MessagesState } from "../../../packages/ui/src/search/rules.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { searchView, type SearchInput, type SearchRow } from "../src/presentation/search.ts";

const SECRET = "device-token-7f3a9c2e";
/** A credential with a run of white space in it, as a bootstrap token may be. */
const SPACED = "boot  strap-51ee";
// The phone's own scrubbing, holding the two credentials.
const secrets = createSecrets();
secrets.learn("connection", JSON.stringify({ url: "wss://home.example:18789", token: SPACED }));
secrets.learn("deviceToken:wss://home.example:18789", JSON.stringify({ token: SECRET }));
const { redact, excerpt: redactExcerpt } = secrets;
const NOW = Date.UTC(2026, 10, 16, 15, 0);
/** A row's time `minutes` before now, in this run's zone and locale. */
const ago = (minutes: number) => rowTime(NOW - minutes * 60_000, NOW);

const bot = (id: string, name: string, theme: string | null = null): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme,
  model: null,
  isDefault: false,
});
const task = (key: string, botId: string, title: string, updatedAt = NOW - 60_000): Task => ({
  key,
  botId,
  sessionId: `s-${key}`,
  title,
  preview: null,
  updatedAt,
  status: "idle",
  unread: false,
});
/** A loaded history whose user message carries `text`. */
const history = (key: string, messageId: string, text: string): Transcript =>
  ({
    sessionKey: key,
    status: "ready",
    hasMore: false,
    error: null,
    runs: [],
    items: [
      { id: messageId, role: "user", messageId, timestamp: 1, blocks: [{ kind: "text", text }] },
    ],
  }) as unknown as Transcript;

const OTTO = bot("otto", "Otto", "Operations");
const DISK = task("agent:otto:disk", "otto", "Disk almost full on the media box");

function state(over: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "wss://home.example:18789",
    },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [OTTO, bot("pip", "Pip")],
    tasksByBot: { otto: [DISK], pip: [task("agent:pip:plan", "pip", "Disk plan for Pip")] },
    ...over,
  };
}

const hit = (n: number, over: Partial<MessageSearch["hits"][number]> = {}) => ({
  sessionKey: DISK.key,
  sessionId: DISK.sessionId,
  messageId: `m-${n}`,
  botId: "otto",
  role: "assistant" as const,
  timestamp: NOW - n * 60_000,
  snippet: `disk ${n}`,
  ...over,
});
const done = (reply: Partial<MessageSearch> = {}): MessagesState => ({
  status: "done",
  reply: { hits: [], titles: {}, truncated: false, indexing: false, archivedExcluded: 0, ...reply },
  listed: new Set([DISK.key]),
  each: null,
});

/** The view, its message search asked on the state's own connection unless `on` says. */
function view(over: Partial<SearchInput> = {}) {
  return searchView({
    query: "disk",
    scope: "all",
    local: null,
    seen: {},
    state: state(),
    kept: null,
    messages: done(),
    on: (over.state ?? state()).connection,
    shown: new Set(),
    opening: null,
    now: NOW,
    redact,
    redactExcerpt,
    ...over,
  });
}
const rows = (group: { sections: Array<{ rows: SearchRow[] }> }) =>
  group.sections.flatMap((section) => section.rows);

const STUDIO = { on: "Studio", inside: "Studio" };
/** Another connected computer, Forge. */
const forge = (state: ClawtrateState) => ({
  ...{ generation: 2, on: "Forge", state, seen: {}, local: null },
  ...{ redact, redactExcerpt },
});

describe("before anything is typed", () => {
  it("shows nothing at all: no group, no line, nothing said, nothing pending", () => {
    expect(view({ query: "", messages: { status: "idle" } })).toEqual({
      from: state().connection,
      groups: [],
      status: [],
      found: 0,
      pending: false,
      said: "",
    });
  });
});

describe("the groups", () => {
  it("#8910: a settled chat stands under the others, once, with the way to the rest", () => {
    const settled = (key: string, title: string) => ({
      ...{ key, botId: "otto", sessionId: key, title },
      ...{ preview: null, archivedAt: NOW, updatedAt: NOW },
    });
    const reply = {
      settled: [
        settled(DISK.key, DISK.title),
        settled("old", `Disk ${SECRET}`),
        { ...settled("theirs", "Disk of theirs"), cantChange: true as const },
      ],
      settledNext: { at: 1, id: "old" },
    };
    const tasks = view({ scope: "messages", messages: done(reply) }).groups[0]!;
    expect(tasks).toMatchObject({
      heading: "Tasks · 3+",
      actions: [{ first: "Show more settled chats", open: { kind: "more-settled" } }],
    });
    expect(rows(tasks).map((row) => row.key)).toEqual([
      `task:${DISK.key}`,
      "task:agent:pip:plan",
      "task:old",
    ]);
    expect(rows(tasks)[2]).toMatchObject({ second: "Otto · Settled", mark: [0, 4] });
    expect(JSON.stringify(tasks)).not.toContain(SECRET);
    // Read only from the lists, Bots and Unread have none.
    expect(view({ scope: "bots", messages: done(reply) }).found).toBe(0);
  });

  it("#8911: a name on another computer matches as it is shown, so nothing hidden in it is told", () => {
    const there = state({
      bots: [bot("moss", `Moss ${SECRET}`)],
      tasksByBot: { moss: [task("plan", "moss", `Plan ${SECRET} now`)] },
    });
    const elsewhere = [forge(there)];
    expect(view({ query: "7f3a9c", elsewhere }).found).toBe(0);
    expect(view({ query: "moss", elsewhere }).found).toBe(1);
    expect(view({ query: "plan", elsewhere }).groups[0]).toMatchObject({ heading: "Tasks · 2" });
  });

  it("#8910: a settled chat found by what is hidden in its name isn't shown", () => {
    const old = { key: "old", botId: "otto", sessionId: "old", title: `Disk ${SECRET}` };
    const settled = [{ ...old, preview: null, archivedAt: NOW, updatedAt: NOW }];
    expect(view({ query: "7f3a9c", messages: done({ settled }) }).found).toBe(0);
  });

  it("#8911: nothing is said to be missing while another computer's chats still come", () => {
    const loading = { ...state().discovery, status: "loading", partial: true } as const;
    const on = (discovery: ClawtrateState["discovery"]) => {
      const there = state({ bots: [bot("moss", "Moss")], tasksByBot: {}, discovery });
      return view({
        query: "zebra",
        elsewhere: [forge(there)],
      });
    };
    expect(on(loading)).toMatchObject({ pending: true, status: ["Searching…"] });
    expect(on(state().discovery)).toMatchObject({
      pending: false,
      status: ["No results for “zebra”."],
    });
  });

  it("#8911: says that files and routines were searched only where they were", () => {
    const connection = { ...state().connection, engine: true as const, computer: "Studio" };
    const status = (over: Partial<SearchInput>) =>
      view({ here: STUDIO, state: state({ connection }), ...over }).status.find((line) =>
        line.startsWith("Only"),
      );
    const files: SearchInput["files"] = { status: "run", roster: [], bots: [] };
    expect(status({ files })).toBe("Only messages, files and routines on Studio were searched.");
    expect(status({ files: null })).toBe("Only messages and routines on Studio were searched.");
    expect(status({ scope: "messages" })).toBe("Only messages on Studio were searched.");
  });

  it("#8909: a link is found by either kind of apostrophe in its address", () => {
    const transcripts = {
      [DISK.key]: history(DISK.key, "m-link", "See https://notes.example/ada's-day"),
    };
    expect(view({ query: "ada’s", state: state({ transcripts }) }).found).toBe(1);
  });

  it("#6366: Unread includes older tasks and main chats across bots, leaving out local reads and Needs you", () => {
    const first = { ...task("first", "otto", "First", 10), unread: true };
    const main = { ...task("main", "pip", "Pip", 20), isMain: true, unread: true };
    const shown = view({
      query: "",
      scope: "unread",
      seen: { local: 30 },
      drafts: new Map([[first.key, { text: "Save notes", at: NOW }]]),
      state: state({
        tasksByBot: {
          otto: [
            DISK,
            { ...first, key: "ask", status: "waiting", waitingFor: "question" },
            { ...first, key: "approve", status: "waiting", waitingFor: "approval" },
            { ...first, key: "local", updatedAt: 30 },
            { ...first, key: "other", cantWrite: true, waitsForOthers: true },
            first,
          ],
          pip: [{ ...main, key: "newer", isMain: false, updatedAt: 40 }, main],
        },
      }),
    });
    expect(shown.groups.map((group) => group.id)).toEqual(["tasks"]);
    const tasks = rows(shown.groups[0]!);
    expect(tasks.map((row) => row.key)).toEqual(["task:first", "task:main", "task:newer"]);
    expect(tasks[0]?.spoken).toContain("First, Otto · Draft Save notes");
    expect(tasks[1]?.first).toBe("Main");
  });

  describe("with several computers", () => {
    const moss = (updatedAt: number) => ({
      ...task("agent:otto:disk", "otto", "Garden plan", updatedAt),
      unread: true,
    });
    const there = (over: Partial<ClawtrateState> = {}) =>
      forge(state({ tasksByBot: { otto: [moss(10)] }, ...over }));
    const unread = (over: Partial<SearchInput> = {}) =>
      view({
        ...{ query: "", scope: "unread", here: STUDIO, elsewhere: [there()] },
        state: state({ tasksByBot: { otto: [{ ...DISK, unread: true }] } }),
        ...over,
      });

    it("#8921: Unread lists every connected computer's, oldest first, each by its bot and computer", () => {
      const shown = unread();
      expect(shown).toMatchObject({ found: 2, status: [], said: "2 results: 2 tasks." });
      const [garden, disk] = rows(shown.groups[0]!);
      expect(garden).toMatchObject({
        first: "Garden plan",
        second: "Otto · Forge",
        open: { kind: "away", machine: 2, botId: "otto", key: DISK.key },
      });
      expect(garden?.spoken).toContain("Garden plan, Otto on Forge");
      expect(disk).toMatchObject({ first: DISK.title, second: "Otto · Studio" });
      expect(disk?.open).toEqual({ kind: "task", botId: "otto", key: DISK.key });
      expect(garden?.key).not.toBe(disk?.key);
      expect(garden?.unreadKey).not.toBe(disk?.unreadKey);
      expect(unread({ query: "garden" }).found).toBe(1);
      const seen = { ...there(), seen: { [DISK.key]: 10 } };
      expect(unread({ elsewhere: [seen] }).found).toBe(1);
    });

    it("#8921: Unread says there are none only of the computers it could look at", () => {
      const read = state({ tasksByBot: { otto: [DISK] } });
      const none = { state: read, elsewhere: [there({ tasksByBot: {} })] };
      expect(unread(none).status).toEqual(["No unread tasks."]);
      const away = "Unread tasks on Forge aren't shown. Clawtrate isn't connected to it.";
      const asleep = { elsewhere: [], unreached: ["Forge"] };
      expect(unread({ ...none, ...asleep }).status).toEqual(["No unread tasks.", away]);
      expect(unread(asleep)).toMatchObject({ found: 1, status: [away] });
      const loading = there({ discovery: { ...state().discovery, status: "loading" } });
      expect(unread({ state: read, elsewhere: [loading] }).status).toEqual(["Loading tasks"]);
      // Still loading, it says neither that nothing was found nor the same thing twice.
      expect(unread({ query: "zebra", state: read, elsewhere: [loading] })).toMatchObject({
        pending: true,
        status: ["Searching…"],
      });
      const failed = there({ discovery: { ...state().discovery, status: "error" } });
      expect(unread({ state: read, elsewhere: [failed] }).status).toEqual([
        "No unread tasks.",
        "Couldn't load tasks on Forge",
      ]);
    });

    it("#8911 #8921: a search by name says which computers it couldn't look at", () => {
      const connection = { ...state().connection, engine: true as const };
      const search = (over: Partial<SearchInput> = {}) =>
        unread({
          ...{ query: "zebra", scope: "messages", elsewhere: [], unreached: ["Forge"] },
          ...{ here: { on: "Studio 1", inside: "Studio 1" }, state: state({ connection }) },
          ...over,
        }).status;
      const asleep = "Forge wasn't searched. Clawtrate isn't connected to it.";
      const only = "Only messages on Studio 1 were searched.";
      expect(search()).toEqual(["No results for “zebra”.", only, asleep]);
      expect(search({ scope: "bots" })).toEqual(["No results for “zebra”.", asleep]);
      expect(search({ messages: { status: "searching" } })).toEqual(["Searching…"]);
    });

    it("#8921: Unread lists the other computer's while the one in front is asleep", () => {
      const asleep = state({ connection: { ...initialState.connection, status: "disconnected" } });
      const shown = unread({ state: asleep });
      expect(rows(shown.groups[0]!).map((row) => row.first)).toEqual(["Garden plan"]);
      expect(shown.status).toEqual([
        "Unread tasks on Studio aren't shown. Clawtrate isn't connected to it.",
      ]);
      expect(unread({ state: asleep, elsewhere: [], unreached: ["Forge"] }).said).toBe(
        "Unread tasks on Studio aren't shown. Clawtrate isn't connected to it. Unread tasks on Forge aren't shown. Clawtrate isn't connected to it.",
      );
    });
  });

  it("#6366: Unread distinguishes two runs of the same routine yesterday", () => {
    const times = [NOW - 86_400_000, NOW - 82_800_000];
    const runs = times.map((at) => ({
      ...task(String(at), "otto", "Brief", at),
      unread: true,
      routine: { id: "daily", name: "Brief", at },
    }));
    const shown = view({
      query: "",
      scope: "unread",
      state: state({ tasksByBot: { otto: runs } }),
    });
    expect(rows(shown.groups[0]!).map((row) => row.time)).toEqual(
      times.map((at) => stampTime(at, NOW)),
    );
  });

  it("#6366: Unread waits for this connection’s tasks before announcing or offering a reply", () => {
    const read = { gatewayId: "test", target: 1, connectedAt: 5 };
    for (const unread of [false, true]) {
      const current = state({
        connection: { ...state().connection, ...read, engine: true },
        discovery: { ...state().discovery, tasksRead: { ...read, connectedAt: 4 } },
        tasksByBot: { otto: [{ ...DISK, unread }] },
      });
      const show = () => view({ query: "", scope: "unread", state: current });
      expect(show()).toMatchObject({ groups: [], said: "Loading tasks" });
      current.discovery.tasksRead = read;
      expect(show().found).toBe(unread ? 1 : 0);
    }
  });

  it("#6366: Unread checks open questions before a marked task’s history arrives", () => {
    const marked: Task = { ...DISK, unread: true, unreadMarker: 5, status: "queued" };
    const show = (task: Task) =>
      view({
        query: "",
        scope: "unread",
        state: state({ tasksByBot: { otto: [task] } }),
      });
    expect(show(marked).found).toBe(0);
    expect(show({ ...marked, openRequests: ["ask"] }).found).toBe(0);
    expect(show({ ...marked, openRequests: [] }).found).toBe(1);
  });

  it("#6366: a marked task leaves Needs you for Unread only when the question is settled", () => {
    const chat = history(DISK.key, "message", "Do this");
    const current = state({
      tasksByBot: { otto: [{ ...DISK, unread: true, unreadMarker: 5, status: "running" }] },
      transcripts: { [DISK.key]: chat },
    });
    const show = () => view({ query: "", scope: "unread", state: current });
    chat.approvals = [];
    chat.questions = [{ status: "pending" } as Transcript["questions"][number]];
    expect(show().found).toBe(0);
    chat.questions = [];
    expect(show().found).toBe(1);
  });

  it("#6366: Unread shows a deliberate mark but not a partial reply or another person's work", () => {
    const reply = { ...DISK, unread: true };
    const shown = view({
      query: "",
      scope: "unread",
      state: state({
        tasksByBot: {
          otto: [
            { ...reply, key: "partial", status: "running" },
            { ...reply, key: "elsewhere", waitsForOthers: true },
            { ...reply, key: "team", cantWrite: true },
            { ...reply, key: "empty", noMessages: true },
            { ...reply, key: "marked", noMessages: true, unreadMarker: 20 },
          ],
        },
      }),
    });
    expect(rows(shown.groups[0]!).map((row) => row.key)).toEqual(["task:marked"]);
  });

  it("#6366: a long unread list uses the same Show all action as the other scopes", () => {
    const replies = Array.from({ length: 8 }, (_, i) => ({
      ...DISK,
      key: String(i),
      unread: true,
    }));
    const input = {
      scope: "unread",
      query: "",
      state: state({ tasksByBot: { otto: replies } }),
    } as const;
    const first = view(input).groups[0]!;
    expect(rows(first)).toHaveLength(5);
    expect(rows(view({ ...input, shown: new Set(["tasks"]) }).groups[0]!)).toHaveLength(5);
    expect(first.actions[0]?.open).toEqual({ kind: "show-all", group: "unread" });
    const shown = new Set(["unread"] as const);
    expect(rows(view({ ...input, shown }).groups[0]!)).toHaveLength(8);
    expect(
      rows(view({ ...input, shown, scope: "messages", query: "disk" }).groups[0]!),
    ).toHaveLength(5);
  });

  it("#6366: typing a bot name narrows just the unread tasks", () => {
    const shown = view({
      scope: "unread",
      query: "ott",
      state: state({
        tasksByBot: {
          otto: [{ ...DISK, unread: true }, task("read", "otto", "Other")],
          pip: [{ ...task("pip", "pip", "Another"), unread: true }],
        },
      }),
    });
    expect(rows(shown.groups[0]!).map((row) => row.key)).toEqual([`task:${DISK.key}`]);
  });

  it("F-708: shows a task draft in Search without treating it as a message", () => {
    const shown = view({ drafts: new Map([[DISK.key, { text: "Save the plan", at: NOW }]]) });
    const row = rows(shown.groups[0]!)[0]!;
    expect(row.second).toBe("Otto · Draft Save the plan");
    expect(row.spoken).toContain("Draft Save the plan");
  });
  it("come in section 5's order, and only those that found something", () => {
    const shown = view({ messages: done({ hits: [hit(1)] }) });
    expect(shown.groups.map((group) => group.id)).toEqual(["tasks", "messages"]);
    const otto = view({ query: "ott", messages: done({ hits: [hit(1)] }) });
    expect(otto.groups.map((group) => group.id)).toEqual(["bots", "messages"]);
  });

  it("are headed by their name and count, never a count of 0", () => {
    const shown = view({ messages: done({ hits: [hit(1), hit(2)] }) });
    expect(shown.groups.map((group) => group.heading)).toEqual(["Tasks · 2", "Messages · 2"]);
  });

  it("Messages shows Tasks, Messages and Links; Bots shows Bots alone", () => {
    // "pip" is a bot's name, in a task's title and in a link.
    const transcripts = { [DISK.key]: history(DISK.key, "m-link", "See https://pip.example/plan") };
    const ids = (scope: SearchInput["scope"]) =>
      view({ query: "pip", scope, state: state({ transcripts }) }).groups.map((group) => group.id);
    expect(ids("messages")).toEqual(["tasks", "links"]);
    expect(ids("all")).toEqual(["bots", "tasks", "links"]);
    expect(ids("bots")).toEqual(["bots"]);
  });

  it("#9335: show a bot, an app and a chat named by the query first, so See all never hides them", () => {
    const names = ["Mail sorter", "Gmail watcher", "Mail drafts", "Mail"];
    const bots = names.map((name, n) => bot(`b${n}`, name));
    const over = {
      bots,
      tasksByBot: { b0: names.map((name, n) => task(`t${n}`, "b0", name)) },
      apps: names.map((name, n) => ({ id: `a${n}`, name, botId: "b0", saved: true })),
    } as unknown as Partial<ClawtrateState>;
    const { groups } = view({ query: "mail", state: state(over) });
    for (const id of ["bots", "apps", "tasks"]) {
      const group = groups.find((each) => each.id === id)!;
      expect(
        rows(group)
          .map((row) => row.first)
          .slice(0, 3),
        id,
      ).toEqual(["Mail", "Mail sorter", "Mail drafts"]);
    }
  });

  it("in All show 3 rows each, then See all, which chooses that group's scope", () => {
    const hits = [1, 2, 3, 4, 5, 6, 7].map((n) => hit(n));
    const messages = view({ messages: done({ hits }) }).groups.find((g) => g.id === "messages")!;
    expect(rows(messages)).toHaveLength(3);
    expect(messages.actions.map((row) => [row.first, row.open])).toEqual([
      ["See all 7 messages", { kind: "see-all", scope: "messages" }],
    ]);
  });

  it("in a scope show 5 rows, then Show all, which shows the rest in place", () => {
    const hits = [1, 2, 3, 4, 5, 6, 7].map((n) => hit(n));
    const at = { scope: "messages" as const, messages: done({ hits }) };
    const cut = view(at).groups.find((g) => g.id === "messages")!;
    expect(rows(cut)).toHaveLength(5);
    expect(cut.actions.map((row) => row.first)).toEqual(["Show all 7 messages"]);
    const all = view({ ...at, shown: new Set(["messages"]) }).groups.find(
      (g) => g.id === "messages",
    )!;
    expect(rows(all)).toHaveLength(7);
    expect(all.actions).toEqual([]);
  });
});

describe("the rows", () => {
  it("mark where the phone found the query in a name or a title, and never in a snippet", () => {
    const shown = view({ query: "OTT", messages: done({ hits: [hit(1, { snippet: "Otto" })] }) });
    const [otto] = rows(shown.groups[0]!);
    expect([otto!.first, otto!.mark]).toEqual(["Otto", [0, 3]]);
    const [message] = rows(shown.groups.find((g) => g.id === "messages")!);
    expect(message!.mark).toBeNull();
  });

  it("show messages newest first, each with its task, sender and time, and its snippet as text", () => {
    const hits = [hit(3), hit(1), hit(2, { role: "user", snippet: "<em>Borrow</em>\n\n  this" })];
    const messages = view({ messages: done({ hits }) }).groups.find((g) => g.id === "messages")!;
    expect(rows(messages).map((row) => [row.first, row.sender, row.time, row.second])).toEqual([
      ["Disk almost full on the media box", "Otto", ago(1), "disk 1"],
      ["Disk almost full on the media box", "You to Otto", ago(2), "<em>Borrow</em> this"],
      ["Disk almost full on the media box", "Otto", ago(3), "disk 3"],
    ]);
  });

  it("#4355: name the bot that sent a message to another bot, shown, heard and on opening", () => {
    const fromPip = hit(1, { role: "user", fromBot: "pip", snippet: "Clear the cache" });
    const messages = view({ messages: done({ hits: [fromPip] }) });
    const [row] = rows(messages.groups.find((g) => g.id === "messages")!);
    const at = dayAndTime(NOW - 60_000);
    expect(row!.sender).toBe("Pip to Otto");
    expect(row!.spoken).toBe(
      `Message in Disk almost full on the media box, from Pip to Otto, ${at}: Clear the cache`,
    );
    expect(row!.open).toMatchObject({
      said: `Opened Disk almost full on the media box, at Pip's message of ${at}`,
    });
  });

  it("#3617: name who sent a person's message with a team, scrubbed as its snippet is, shown, heard and on opening", () => {
    const from = (n: number, who: NonNullable<MessageSearch["hits"][number]["from"]>) =>
      hit(n, { role: "user", from: who, snippet: `disk ${n}` });
    const messages = view({
      scope: "messages",
      messages: done({
        hits: [
          from(1, { name: `Sam ${SECRET}` }),
          from(2, { owner: true }),
          from(3, { unknown: true }),
          from(4, { name: "Noor", you: true }),
        ],
      }),
    });
    const shown = rows(messages.groups.find((g) => g.id === "messages")!);
    expect(JSON.stringify(shown)).not.toContain(SECRET);
    expect(shown.map((row) => row.sender)).toEqual([
      `Sam ${REDACTED} to Otto`,
      "The owner to Otto",
      "Someone else to Otto",
      "You to Otto",
    ]);
    const at = dayAndTime(NOW - 60_000);
    expect(shown[0]!.spoken).toBe(
      `Message in Disk almost full on the media box, from Sam ${REDACTED} to Otto, ${at}: disk 1`,
    );
    expect(shown[0]!.open).toMatchObject({
      said: `Opened Disk almost full on the media box, at Sam ${REDACTED}'s message of ${at}`,
    });
    expect(shown[2]!.spoken).toContain("from someone else to Otto");
  });

  it("#5155: name the account a message from Slack or Discord came from, shown, heard and on opening", () => {
    const messages = view({
      scope: "messages",
      messages: done({
        hits: [
          hit(1, { role: "user", via: "slack" }),
          hit(2, { role: "user", from: { unknown: true }, via: "discord" }),
        ],
      }),
    });
    const shown = rows(messages.groups.find((g) => g.id === "messages")!);
    expect(shown.map((row) => row.sender)).toEqual([
      "Your Slack account to Otto",
      "A Discord account to Otto",
    ]);
    const at = dayAndTime(NOW - 60_000);
    expect(shown[0]!.spoken).toContain("from your Slack account to Otto");
    expect(shown[0]!.open).toMatchObject({
      said: `Opened Disk almost full on the media box, at the message from your Slack account of ${at}`,
    });
  });

  it("#3234: show a message's table as its words, and VoiceOver hears the same words", () => {
    const snippet = "At 61%. | What | Before | After | | --- | --- | --- | | Disk | 94% | 61% |";
    const messages = view({ messages: done({ hits: [hit(1, { snippet })] }) });
    const [row] = rows(messages.groups.find((g) => g.id === "messages")!);
    expect(row!.second).toBe("At 61%. What Before After Disk 94% 61%");
    expect(row!.spoken).toMatch(/: At 61%\. What Before After Disk 94% 61%$/);
  });

  it("#3234: keep a command's pipes, shown and heard", () => {
    for (const snippet of ["cat - | sort", "git log | grep fix | sort | uniq"]) {
      const messages = view({ messages: done({ hits: [hit(1, { snippet })] }) });
      const [row] = rows(messages.groups.find((g) => g.id === "messages")!);
      expect(row!.second).toBe(snippet);
      expect(row!.spoken.endsWith(`: ${snippet}`)).toBe(true);
    }
  });

  it("#4271: keep a snippet the engine sent as plain text as it is, shown and heard, and still scrub it", () => {
    const snippet = `run a | b | | c | d with ${SECRET}`;
    const messages = view({ messages: done({ hits: [hit(1, { snippet, plain: true })] }) });
    const [row] = rows(messages.groups.find((g) => g.id === "messages")!);
    expect(row!.second).toBe(`run a | b | | c | d with ${REDACTED}`);
    expect(row!.spoken.endsWith(`: run a | b | | c | d with ${REDACTED}`)).toBe(true);
  });

  it("are read whole: what each is and where it leads", () => {
    const shown = view({
      query: "o",
      scope: "all",
      messages: done({ hits: [hit(1, { role: "user", snippet: "Clear the cache" })] }),
    });
    const spoken = shown.groups.flatMap((group) => rows(group).map((row) => row.spoken));
    expect(spoken).toEqual([
      "Bot Otto, Operations",
      `Task Disk almost full on the media box, Otto, ${ago(1)}`,
      `Task Disk plan for Pip, Pip, ${ago(1)}`,
      `Message in Disk almost full on the media box, from you to Otto, ${dayAndTime(NOW - 60_000)}: Clear the cache`,
    ]);
  });

  it("show a link's host, then its whole address, and a link that can't be handed over says why", () => {
    const transcripts = {
      [DISK.key]: history(
        DISK.key,
        "m-link",
        "See https://disk.example/media and https://name:pw@disk.example/admin",
      ),
    };
    const links = view({ state: state({ transcripts }) }).groups.find((g) => g.id === "links")!;
    expect(
      rows(links).map((row) => [row.first, row.address, row.second, row.note?.text ?? null]),
    ).toEqual([
      [
        "disk.example",
        "https://disk.example/media",
        "Disk almost full on the media box · Otto",
        null,
      ],
      [
        "https://name:pw@disk.example/admin",
        "https://name:pw@disk.example/admin",
        "Disk almost full on the media box · Otto",
        "It can't be opened from Clawtrate: it carries a user name or password.",
      ],
    ]);
    // Either goes to its message.
    expect(rows(links).map((row) => row.open.kind)).toEqual(["message", "message"]);
  });
});

describe("what the message search returned", () => {
  it("offers Search each bot for more when the reply is cut short, with or without matches", () => {
    const withHits = view({ messages: done({ hits: [hit(1)], truncated: true }) });
    expect(withHits.groups.find((g) => g.id === "messages")!.actions.map((a) => a.first)).toEqual([
      "Search each bot for more",
    ]);
    const without = view({ query: "zephyr", messages: done({ truncated: true }) });
    expect(without.groups.map((group) => [group.id, group.actions.map((a) => a.first)])).toEqual([
      ["messages", ["Search each bot for more"]],
    ]);
    expect(without.status).toEqual(["No results for “zephyr”."]);
  });

  it("says what it left out: under Messages beside matches, as status lines without", () => {
    const flags = { indexing: true, archivedExcluded: 4 };
    const beside = view({ messages: done({ hits: [hit(1)], ...flags }) });
    expect(beside.groups.find((g) => g.id === "messages")!.lines).toEqual([
      "Some messages are still being indexed.",
      "Older messages in 4 tasks weren't searched.",
    ]);
    const without = view({ query: "zephyr", messages: done(flags) });
    expect(without.status).toEqual([
      "No results for “zephyr”.",
      "Some messages are still being indexed.",
      "Older messages in 4 tasks weren't searched.",
    ]);
  });

  it("a failure is its group's line in the danger tone, with Try again", () => {
    const shown = view({ query: "zephyr", messages: { status: "failed", error: "busy" } });
    expect(shown.groups.map((g) => [g.id, g.lines, g.tone, g.actions.map((a) => a.first)])).toEqual(
      [["messages", ["Couldn't search messages: busy."], "danger", ["Try again"]]],
    );
  });

  it("#1317: while it has failed, no line says there are no results, on screen or to VoiceOver", () => {
    const failed = view({ query: "zephyr", messages: { status: "failed", error: "busy" } });
    expect(failed.groups.map((group) => group.id)).toEqual(["messages"]);
    expect(failed.status).toEqual([]);
    expect(failed.said).toBe("Messages couldn't be searched.");
    // Asked again and answered with nothing, it says so.
    expect(view({ query: "zephyr", messages: done({}) }).status).toEqual([
      "No results for “zephyr”.",
    ]);
  });

  it("#8458: a bot cut short on an older engine keeps the count partial alongside a failed bot", () => {
    const reply = {
      hits: Array.from({ length: 25 }, (_, n) => hit(n)),
      titles: {},
      truncated: true,
      indexing: false,
      archivedExcluded: 0,
    };
    const messages: MessagesState = {
      status: "done",
      reply,
      listed: new Set(),
      each: {
        bots: [
          { botId: "otto", state: "done", reply },
          { botId: "pip", state: "failed", error: "busy" },
        ],
      },
    };
    const shown = view({ query: "zephyr", scope: "messages", messages });
    expect(shown.groups[0]!.heading).toBe("Messages · 25+");
    expect(shown.groups[0]!.actions.map((row) => row.first)).toEqual([
      "Show more messages",
      "Try again for Pip",
    ]);
    expect(shown.said).toContain("At least 25 results: at least 25 messages.");
  });

  it("a bot whose own search failed keeps what the first search found in it, beside its Try again", () => {
    const messages = {
      ...done({ hits: [hit(1)], truncated: true }),
      each: { bots: [{ botId: "otto", state: "failed", error: "busy" }] },
    } as MessagesState;
    const group = view({ messages }).groups.find((g) => g.id === "messages")!;
    expect(rows(group).map((row) => row.second)).toContain("disk 1");
    expect(group.actions.map((a) => a.first)).toContain("Try again for Otto");
  });

  it("while the next bots are searched, what the bots settled before found stays, and nothing more is offered until they answer", () => {
    const reply = { hits: [hit(2)], titles: {}, truncated: false, indexing: false };
    const first = done({ hits: [hit(1, { botId: "pip" })], truncated: true });
    const ottoFound = { botId: "otto", state: "done", reply: { ...reply, archivedExcluded: 0 } };
    const ottoFailed = { botId: "otto", state: "failed", error: "busy" };
    const pipAsked = { botId: "pip", state: "pending" };
    const pipFound = {
      botId: "pip",
      state: "done",
      reply: { ...reply, hits: [], archivedExcluded: 0 },
    };
    const group = (...bots: object[]) => {
      const messages = { ...first, each: { bots } } as MessagesState;
      return view({ messages }).groups.find((g) => g.id === "messages")!;
    };
    // Otto's own find, and the first search's in Pip, which is still being asked.
    expect(rows(group(ottoFound, pipAsked)).map((row) => row.second)).toEqual(["disk 2", "disk 1"]);
    expect(group(ottoFound, pipAsked).actions).toEqual([]);
    expect(
      view({ messages: { ...first, each: { bots: [ottoFound, pipAsked] } } as MessagesState })
        .pending,
    ).toBe(true);
    // A bot that failed before waits too: its Try again comes once the others have answered.
    expect(group(ottoFailed, pipAsked).actions).toEqual([]);
    expect(group(ottoFailed, pipFound).actions.map((a) => a.first)).toContain("Try again for Otto");
  });

  it("while it searches, says Searching… and draws no Messages group", () => {
    const shown = view({ messages: { status: "searching" } });
    expect(shown.groups.map((group) => group.id)).toEqual(["tasks"]);
    expect([shown.status, shown.pending]).toEqual([["Searching…"], true]);
  });
});

describe("nothing found, stale and offline", () => {
  it("nothing found says so, and nothing else", () => {
    expect(view({ query: "zephyr" }).status).toEqual(["No results for “zephyr”."]);
  });

  it("offline, Messages wasn't searched, and the phone's own groups still filter", () => {
    const shown = view({
      state: state({ connection: { ...state().connection, status: "reconnecting" } }),
      messages: { status: "offline" },
    });
    expect(shown.groups.map((group) => group.id)).toEqual(["tasks"]);
    expect(shown.status).toEqual([
      "Messages, files and routines weren't searched: home.example:18789 isn't connected.",
    ]);
  });

  it("Bots asks nothing of the gateway, so offline it says nothing of it", () => {
    const shown = view({
      query: "ott",
      scope: "bots",
      state: state({ connection: { ...state().connection, status: "reconnecting" } }),
      messages: { status: "idle" },
    });
    expect(shown.status).toEqual([]);
  });

  it("a list that couldn't be read is said beside a match, and as a status line without", () => {
    const failed = state({ discovery: { ...initialState.discovery, status: "error" } });
    const beside = view({ state: failed });
    expect(beside.groups.find((g) => g.id === "tasks")!.lines).toEqual([
      "Couldn't load the task list. Titles in the tasks loaded before.",
    ]);
    expect(view({ query: "zephyr", state: failed }).status).toEqual([
      "No results for “zephyr”.",
      "Couldn't load the gateway's bots. Searched the bots loaded before.",
      "Couldn't load the task list. Searched the titles of the tasks loaded before.",
    ]);
  });
});

describe("what VoiceOver hears once it settles", () => {
  it("how many results there are, and of which kinds, for the chosen scope", () => {
    expect(view({ messages: done({ hits: [hit(1), hit(2), hit(3)] }) }).said).toBe(
      "5 results: 2 tasks, 3 messages.",
    );
    expect(view({ query: "ott", scope: "bots" }).said).toBe("1 result: 1 bot.");
  });

  it("the lines on screen, and nothing while a source is pending", () => {
    expect(view({ query: "zephyr", messages: done({ indexing: true }) }).said).toBe(
      "No results for “zephyr”. Some messages are still being indexed.",
    );
    expect(view({ query: "zephyr", messages: { status: "failed", error: "busy" } }).said).toBe(
      "Messages couldn't be searched.",
    );
    expect(view({ messages: { status: "searching" } })).toMatchObject({ pending: true });
  });
});

describe("credentials the phone holds", () => {
  it("are scrubbed from every name, title, snippet, address and line before it matches or draws", () => {
    const leaky = state({
      bots: [bot("otto", `Otto ${SECRET}`, `ops ${SECRET}`)],
      tasksByBot: { otto: [task(DISK.key, "otto", `Disk ${SECRET}`)] },
      transcripts: {
        [DISK.key]: history(DISK.key, "m-link", `https://disk.example/?t=${SECRET}`),
      },
      connection: { ...state().connection, status: "reconnecting" },
    });
    const shown = view({
      query: "o",
      state: leaky,
      messages: done({
        hits: [hit(1, { snippet: `disk ${SECRET}` })],
        titles: { other: `Other ${SECRET}` },
      }),
    });
    const drawn = JSON.stringify(shown);
    expect(drawn).not.toContain(SECRET);
    expect(drawn).toContain(REDACTED);
    // The credential itself matches nothing.
    expect(view({ query: SECRET.slice(0, 12), state: leaky }).groups).toEqual([]);
    const failed = view({
      query: "zephyr",
      messages: { status: "failed", error: `refused ${SECRET}` },
    });
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  });

  it("are scrubbed from a link's row, its key included, and the row is drawn", () => {
    const leaky = state({
      transcripts: {
        [DISK.key]: history(DISK.key, "m-link", `https://disk.example/?t=${SECRET}`),
      },
    });
    const shown = view({ query: "disk.example", state: leaky });
    const links = shown.groups.find((g) => g.id === "links")!;
    expect(rows(links).map((row) => row.address)).toEqual([`https://disk.example/?t=${REDACTED}`]);
    expect(JSON.stringify(shown)).not.toContain(SECRET);
  });

  it("are scrubbed from a link's address that carries one percent-encoded, the whole address as an action's, before it is matched, drawn or said; its key carries no address and it opens the same message", () => {
    const encoded = [...SECRET].map((ch) => `%${ch.charCodeAt(0).toString(16)}`).join("");
    const address = `https://disk.example/?t=${encoded}`;
    const leaky = state({
      transcripts: { [DISK.key]: history(DISK.key, "m-link", `See ${address} now`) },
    });
    // What is left of it to match is what the chat draws of it: neither its host nor its escapes.
    expect(view({ query: "disk.example", state: leaky }).groups).toEqual([]);
    expect(view({ query: encoded.slice(0, 12), state: leaky }).groups).toEqual([]);
    const shown = view({ query: REDACTED, state: leaky });
    const [row] = rows(shown.groups.find((g) => g.id === "links")!);
    expect(row).toMatchObject({
      key: `link:${DISK.key}:m-link:0`,
      first: "disk.example",
      address: REDACTED,
      open: { kind: "message", hit: { key: DISK.key, messageId: "m-link" } },
    });
    expect(JSON.stringify(row)).not.toContain(encoded);
    expect(row!.spoken).toContain(REDACTED);
  });

  it("F-240: a link key keeps its ordinal within the message when another transcript loads", () => {
    const own = history(DISK.key, "m-link", "https://first.example/ https://second.example/");
    const otherKey = "agent:otto:other";
    const other = history(otherKey, "m-other", "https://other.example/");
    const key = (transcripts: ClawtrateState["transcripts"], query: string) =>
      rows(view({ query, state: state({ transcripts }) }).groups.find((g) => g.id === "links")!)[0]
        ?.key;
    const shown = key({ [DISK.key]: own }, "second.example");
    expect(shown).toBe(`link:${DISK.key}:m-link:1`);
    expect(key({ [otherKey]: other, [DISK.key]: own }, "second.example")).toBe(shown);
  });

  it("are scrubbed where core cut a task's title through one, in its row and its link's row", () => {
    const cut = `Disk check ${SECRET.slice(0, 12)}`;
    const leaky = state({
      tasksByBot: { otto: [task(DISK.key, "otto", cut)] },
      transcripts: { [DISK.key]: history(DISK.key, "m-link", "https://disk.example/") },
    });
    const shown = view({ query: "disk", state: leaky });
    const [taskRow] = rows(shown.groups.find((g) => g.id === "tasks")!);
    const [linkRow] = rows(shown.groups.find((g) => g.id === "links")!);
    expect(taskRow!.first).toBe(`Disk check ${REDACTED}`);
    expect(linkRow!.second).toContain(`Disk check ${REDACTED}`);
    expect(JSON.stringify(shown)).not.toContain(SECRET.slice(0, 12));
  });

  it("are scrubbed from the no-results line once, before it is drawn or said", () => {
    const shown = view({ query: `disk ${SECRET}` });
    expect(shown.status).toEqual([`No results for “disk ${REDACTED}”.`]);
    expect(shown.said).toBe(`No results for “disk ${REDACTED}”.`);
  });

  it("are scrubbed from a snippet as the gateway sent it, before its white space is made one", () => {
    const messages = done({ hits: [hit(1, { snippet: `the token is ${SPACED}, keep it` })] });
    const [row] = rows(view({ messages }).groups.find((g) => g.id === "messages")!);
    expect(row!.second).toBe(`the token is ${REDACTED}, keep it`);
  });

  it("are scrubbed where a snippet's edge cut through one, and an ordinary edge stays", () => {
    const snippets = [
      `the token is ${SECRET.slice(0, 15)}…`,
      `${SECRET.slice(6)} was the token`,
      "the disk is good",
    ];
    const messages = done({ hits: snippets.map((snippet, n) => hit(n + 1, { snippet })) });
    const shown = rows(view({ messages }).groups.find((g) => g.id === "messages")!);
    expect(shown.map((row) => row.second)).toEqual([
      `the token is ${REDACTED}…`,
      `${REDACTED} was the token`,
      "the disk is good",
    ]);
  });
  it("are scrubbed at an edge the gateway's spaced marker cut, and a spaced piece after a marker too", () => {
    const own = createSecrets();
    own.learn("deviceToken:wss://a.example", JSON.stringify({ token: "abcdefgh12345678" }));
    own.learn("connection", JSON.stringify({ url: "wss://a.example", token: "k3y-start xyz" }));
    expect(own.excerpt(" … efgh12345678 was it")).toBe(` … ${REDACTED} was it`);
    expect(own.excerpt("the abcdefgh123 … ")).toBe(`the ${REDACTED} … `);
    // The piece's own space makes it long enough to tell.
    expect(own.excerpt("… xyz and more")).toBe(`…${REDACTED} and more`);
  });
});

describe("another connection", () => {
  it("draws nothing for another gateway, from the moment core names it", () => {
    const other = state({
      connection: { ...state().connection, gatewayUrl: "wss://cabin.example", target: 2 },
    });
    expect(view({ state: other, on: state().connection, query: "pip" })).toMatchObject({
      groups: [],
      status: [],
      said: "",
    });
  });

  it("draws no answer the gateway gave on the connection before", () => {
    const dropped = state({ connection: { ...state().connection, status: "reconnecting" } });
    const shown = view({
      state: dropped,
      on: state().connection,
      messages: done({ hits: [hit(1)] }),
    });
    expect(shown.groups.map((group) => group.id)).toEqual(["tasks"]);
    expect(shown.status).toEqual([
      "Messages, files and routines weren't searched: home.example:18789 isn't connected.",
    ]);
    // Connected again, it waits for Search to ask again.
    const back = view({
      state: state(),
      on: dropped.connection,
      messages: done({ hits: [hit(1)] }),
    });
    expect([back.groups.map((group) => group.id), back.pending]).toEqual([["tasks"], true]);
  });

  it("names the connection its rows were drawn for", () => {
    expect(view().from).toMatchObject({ gatewayUrl: "wss://home.example:18789" });
  });
});
