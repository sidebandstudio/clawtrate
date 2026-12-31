// What needs the person, in the rail's words, and the plan's limits kept apart from the runs
// counted: each row leads with its decision and what answering changes; a limit with no figure to
// show says why; the counts are sums of the engine's own record, never a share of a plan.
import {
  initialState,
  type ApprovalAction,
  type LimitWindow,
  type TaskAsking,
  type WorkCounts,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { allowedOn } from "../src/format.ts";
import { foldNeedsYou, settledAfter, type ListedRow } from "../src/needs-you/fold.ts";
import { needsYouWords, NO_LONGER_WAITING, type NeedsYouRow } from "../src/needs-you/words.ts";
import { groupRuns, LIMIT_STALE_MS, planState, readWhen, RUNS_NOTE } from "../src/usage/words.ts";

const asking = (requestId: string, kind: TaskAsking["kind"], prompt: string, more = {}) =>
  ({ requestId, kind, prompt, createdAt: 1, ...more }) as TaskAsking;
const row = (ask: TaskAsking, taskKey = `task-${ask.requestId}`): NeedsYouRow => ({
  asking: ask,
  botId: "fern",
  botName: "Fern",
  taskKey,
  taskTitle: "Water the beds",
});

describe("#3783: a row of what needs you", () => {
  it("leads with the question, says what answering changes and names the task it came from", () => {
    const words = needsYouWords(row(asking("q1", "question", "Which bed\n  should I water?")));
    expect(words).toEqual({
      kind: "Question",
      decision: "Which bed should I water?",
      change: "Your answer lets Fern go on.",
      from: "Fern · Water the beds",
      label:
        "Question: Which bed should I water? Your answer lets Fern go on. From Fern · Water the beds. Opens the task to answer.",
    });
  });

  it("#4731: a question's link is its words, also cut by an older engine; an approval stays as written", () => {
    const decision = (kind: TaskAsking["kind"], prompt: string) =>
      needsYouWords(row(asking("q", kind, prompt))).decision;
    const link = "[the guide](https://plants.example.com/beds)";
    expect(decision("question", `Read ${link}. Move the **pots**?`)).toBe(
      "Read the guide. Move the pots?",
    );
    expect(decision("question", "Read [the guide](https://plants.example.com/be…")).toBe(
      "Read the guide…",
    );
    expect(decision("approval", `Open ${link}?`)).toBe(`Open ${link}?`);
  });

  it("#4731: a question the engine sent as its words isn't read as Markdown again", () => {
    const prompt = "Rename __init__.py and *.log?";
    const words = needsYouWords(row(asking("q", "question", prompt, { inWords: true })));
    expect(words.decision).toBe(prompt);
  });

  it("#4144: a bot asking to turn its Ask before changes off leads with that, and says it gives more access", () => {
    const prompt = "Let Fern work without asking you first? From its next run, Fern changes…";
    const words = needsYouWords(row(asking("a", "approval", prompt, { stopAsking: true })));
    expect(words).toMatchObject({
      kind: "Approval",
      decision: "Let Fern work without asking you first?",
      change: "Allowing gives Fern more access.",
    });
  });

  it("#5794: Needs you keeps the exact tool name with the readable one", () => {
    const action = { kind: "tool", server: "notes__two", tool: "add_note" };
    expect(needsYouWords(row(asking("a", "approval", "Save it?", { action })))).toMatchObject({
      decision: "Save it? notes__two: add_note",
      change: "Allowing lets Fern use notes__two: add note.",
      whole: true,
    });
  });

  it("says what allowing an approval does, from what the engine says it would do, and nothing more", () => {
    const change = (action?: TaskAsking["action"]) =>
      needsYouWords(row(asking("a", "approval", "Go ahead?", action ? { action } : {}))).change;
    expect(change({ kind: "command", command: "sprinkler   --zone back" })).toBe(
      "Allowing runs sprinkler --zone back.",
    );
    expect(change({ kind: "file_change", paths: ["/beds/notes.md"] })).toBe(
      "Allowing changes notes.md.",
    );
    expect(change({ kind: "file_change", paths: ["/a.md", "/b.md"] })).toBe(
      "Allowing changes 2 files.",
    );
    // Many files: the engine carries none of their paths, and no number is made up.
    expect(change({ kind: "file_change" })).toBe("Allowing lets Fern change files.");
    expect(change({ kind: "tool", tool: "mcp__mail__send_draft" })).toBe(
      "Allowing lets Fern use mail: send draft.",
    );
    // #4315: a built-in tool by what it does.
    expect(change({ kind: "tool", tool: "WebSearch" })).toBe("Allowing lets Fern search the web.");
    expect(change({ kind: "tool", tool: "WebFetch" })).toBe("Allowing lets Fern open a web page.");
    expect(change({ kind: "access" })).toBe("Allowing gives Fern more access.");
    expect(change({ kind: "access", computer: "consent" })).toBe(
      "Allowing lets Fern use this computer.",
    );
    expect(change()).toBe("Fern waits until you allow or decline it.");
  });

  it("#6585: a command that deletes a folder leads with the folder, over the command itself", () => {
    const command = 'rm -r "/srv/bots/old_seeds"';
    const title = "Delete old_seeds, and everything inside if it's a folder?";
    const waits = row(
      asking("a", "approval", command, { action: { kind: "command", command }, title }),
    );
    expect(needsYouWords(waits)).toMatchObject({
      decision: title,
      change: `Allowing runs ${command}.`,
    });
    expect(needsYouWords(waits, true).decision).toBe(title);
  });

  it("#3873: a card in lines for the owner leads with its first, then says the rest, or where it can be allowed", () => {
    const prompt = "Add mini-2 to your computers\nClawtrate connects to it over SSH.";
    const words = (more = {}, on?: string) =>
      needsYouWords(row(asking("a", "approval", prompt, more)), false, on);
    expect(words({ ownerOnly: true })).toMatchObject({
      decision: "Add mini-2 to your computers",
      change: "Clawtrate connects to it over SSH.",
    });
    expect(words({ ownerOnly: true }, "Studio").change).toBe(
      "Fern waits until you allow it on Studio.",
    );
    // A setting's card has no owner's mark without a team.
    expect(words({ setting: "uses-mac" }).change).toBe("Clawtrate connects to it over SSH.");
  });

  it("#4657: a View only bot's request says it would see the Mac, and one for more that it would control it", () => {
    const words = (action: Partial<ApprovalAction>, on?: string) =>
      needsYouWords(
        row(
          asking("a", "approval", "Fern wants to see this Mac", {
            action: { kind: "access", ...action },
          }),
        ),
        false,
        on,
      );
    const looks = { computer: "consent", macLevel: "view" } as const;
    expect(words(looks)).toMatchObject({
      decision: "Fern wants to see this Mac",
      change: "Allowing lets Fern see this computer.",
    });
    expect(words(looks, "studio")).toMatchObject({
      decision: "Fern wants to see studio",
      change: "Allowing lets Fern see studio.",
    });
    expect(words({ macControl: "asked" })).toMatchObject({
      decision: "Let Fern control this Mac?",
      change: "Allowing lets Fern control this computer.",
    });
    expect(words({ macControl: "asked" }, "studio")).toMatchObject({
      decision: "Let Fern control studio?",
      change: "Allowing lets Fern control studio.",
    });
  });

  it("#6665: the Mac app's list says whether the bot could click and type, or only see the screen", () => {
    const change = (action: Partial<ApprovalAction>, on?: string) =>
      needsYouWords(
        row(
          asking("a", "approval", "Fern wants to use this Mac", {
            action: { kind: "access", ...action },
          }),
        ),
        false,
        on,
        true,
      ).change;
    const use = { computer: "consent" } as const;
    const look = { computer: "consent", macLevel: "view" } as const;
    expect(change(use)).toBe("Allowing lets Fern see this Mac’s screen, click and type.");
    expect(change(look)).toBe("Allowing lets Fern see this Mac’s screen.");
    expect(change(use, "studio")).toBe("Allowing lets Fern see studio’s screen, click and type.");
    expect(change(look, allowedOn({ scopes: ["read"] }))).toBe(
      "Allowing lets Fern see the screen of the computer it runs on.",
    );
    expect(change({ macControl: "asked" })).toBe("Allowing lets Fern control this computer.");
  });

  it("#6456: a request that waits for its Mac says what the Mac needs, by name on another device", () => {
    const words = (on?: string) =>
      needsYouWords(
        row(
          asking("a", "approval", "studio is locked. Check again?", {
            action: { kind: "access", macBlocked: "locked" },
          }),
        ),
        false,
        on,
      );
    const change = "Fern waits until someone checks again.";
    expect(words()).toMatchObject({ decision: "This Mac is locked", change });
    expect(words("studio")).toMatchObject({ decision: "studio is locked", change });
  });

  it("#4299: an approval only the owner may allow says, on another device, where to allow it", () => {
    const change = (more: Partial<TaskAsking>, on?: string) =>
      needsYouWords(row(asking("a", "approval", "Open the page?", more)), false, on).change;
    const both = "Fern waits until you allow or decline it.";
    expect(change({ ownerOnly: true }, "studio")).toBe("Fern waits until you allow it on studio.");
    // On the owner's own app, and for an approval any device may allow.
    expect(change({ ownerOnly: true })).toBe(both);
    expect(change({}, "studio")).toBe(both);
  });

  const web = (prompt: string, tool = "WebFetch") =>
    row(asking("a", "approval", prompt, { action: { kind: "tool", tool } }));

  it("#5080: a read from a connected service, or a list of what it offers, leads with what it is", () => {
    for (const asked of ["Read from shelf: note://one", "List what shelf offers"])
      expect(needsYouWords(web(asked, "mcp__shelf"))).toMatchObject({
        decision: asked,
        change: "Allowing lets Fern use shelf.",
      });
  });

  it("#4904: a request to open a web page leads with its address and names its site", () => {
    expect(needsYouWords(web("WebFetch: https://example.com@example.org/beds"))).toEqual({
      kind: "Approval",
      whole: true,
      decision: "https://example.com@example.org/beds",
      change: "Allowing lets Fern open example.org.",
      from: "Fern · Water the beds",
      label:
        "Approval: https://example.com@example.org/beds Allowing lets Fern open example.org. From Fern · Water the beds. Opens the task to answer.",
    });
    const site = `${"beds.".repeat(30)}example.com`;
    const long = web(`WebFetch: https://${site}/${"a".repeat(80)}/end`);
    for (const settled of [false, true]) {
      const { decision } = needsYouWords(long, settled);
      expect(decision).toContain(`https://${site}/a`);
      expect(decision).toMatch(/…a+\/end$/u);
    }
    const usual = web(`WebFetch: https://example.com/${"a".repeat(180)}/end`);
    expect(needsYouWords(usual).decision).toHaveLength(100);
    expect(needsYouWords(usual, true).decision).toHaveLength(40);
  });

  it("#4904: an address an engine from before cut in its site names no site", () => {
    expect(needsYouWords(web("WebFetch: https://example.com…"))).toMatchObject({
      decision: "https://example.com…",
      change: "Allowing lets Fern open a web page.",
    });
    expect(needsYouWords(web("WebFetch: https://example.com/beds?ro…"))).toMatchObject({
      decision: "https://example.com/beds?ro…",
      change: "Allowing lets Fern open example.com.",
    });
  });

  it("#4904: a search leads with its words, a file change with its file, a helper in plain words", () => {
    const decision = (prompt: string, action: ApprovalAction) =>
      needsYouWords(row(asking("a", "approval", prompt, { action })));
    expect(decision("WebSearch: tall beans", { kind: "tool", tool: "WebSearch" })).toMatchObject({
      decision: "tall beans",
      change: "Allowing lets Fern search the web.",
    });
    const path = "/garden/plans/shopping.txt";
    expect(decision(`Write: ${path}`, { kind: "file_change", paths: [path] })).toMatchObject({
      decision: "Change shopping.txt",
      change: "Allowing changes shopping.txt.",
    });
    expect(decision("Agent", { kind: "tool", tool: "Agent" })).toMatchObject({
      decision: "Start a helper",
      change: "Allowing lets Fern start a helper.",
    });
    // A command, an email and any other tool's request keep their own words.
    for (const [prompt, action] of [
      ["sprinkler --zone back", { kind: "command", command: "sprinkler --zone back" }],
      ["Send this email?", { kind: "access" }],
      ["Skill: water", { kind: "tool", tool: "Skill" }],
    ] satisfies [string, ApprovalAction][]) {
      const words = decision(prompt, action);
      expect(words.decision).toBe(prompt);
      expect(words).not.toHaveProperty("whole");
    }
  });

  describe("#4904: the card", () => {
    const drawn = (prompt: string, tool: string, answered = false) => {
      const request: AgentRequest = {
        id: "a",
        turnId: "t1",
        taskId: "task-a",
        kind: "approval",
        prompt,
        action: { kind: "tool", tool },
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: answered ? "answered" : "open",
        answer: answered ? { optionId: "allow_once" } : null,
        createdAt: 1,
      };
      const connection = {
        ...initialState.connection,
        status: "connected" as const,
        engine: true as const,
      };
      const env = {
        taskKey: "task-a",
        bot: { id: "fern", name: "Fern" },
        bots: [],
        connection,
        connected: true,
        runOf: () => undefined,
      };
      return renderToStaticMarkup(
        createElement(
          CardEnvContext.Provider,
          { value: env as unknown as CardEnv },
          createElement(ApprovalCardView, { card: approvalCard(request, null), domId: "card" }),
        ),
      );
    };
    const face = (html: string) => /<p class="request-asked"[^>]*>(.*?)<\/p>/u.exec(html)?.[1];

    it("#5794: a connected tool has its full name under the heading and in Details", () => {
      const tool = "mcp__notes__add_note";
      const html = drawn("Keep it?", tool);
      expect(html).toContain(">Fern wants to use notes: add note</h2>");
      expect(face(html)).toBe("<code>" + tool + "</code>");
      expect(html.split(tool)).toHaveLength(3);
    });

    it("#4904: names the site, with the whole address under it, as text that opens nothing", () => {
      const html = drawn("WebFetch: https://example.com/beds?row=2", "WebFetch");
      expect(html).toContain(">Fern wants to open example.com</h2>");
      expect(face(html)).toBe("<code>https://example.com/beds?row=2</code>");
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("WebFetch: ");
    });

    it("#4904: a long address is cut on the card and whole in Details", () => {
      const address = `https://example.com/${"a".repeat(400)}/end`;
      const html = drawn(`WebFetch: ${address}`, "WebFetch");
      expect(face(html)).toMatch(/^<code>https:\/\/example\.com\/a+…a+\/end<\/code>$/u);
      expect(html).toContain(`<code>${address}</code>`);
    });

    it("#4904: a search shows its words, and any other tool's call stays behind Details", () => {
      const search = drawn("WebSearch: tall beans", "WebSearch");
      expect(search).toContain(">Fern wants to search the web</h2>");
      expect(face(search)).toBe("<code>tall beans</code>");
      const skill = drawn("Skill: water", "Skill");
      expect(face(skill)).toBeUndefined();
      expect(skill).toContain("<code>Skill: water</code>");
    });

    it("#4904: once answered, its line is the address, cut in its middle", () => {
      const html = drawn(`WebFetch: https://example.com/${"a".repeat(400)}/end`, "WebFetch", true);
      const line = /<span class="request-line" data-whole="true"[^>]*>(.*?)<\/span>/u.exec(html);
      expect(line?.[1]).toMatch(/^https:\/\/example\.com\/a+…a+\/end$/u);
      expect(line?.[1]).toHaveLength(72);
      expect(drawn("Skill: water", "Skill", true)).not.toContain("data-whole");
    });
  });

  const MAC = "Fern wants to use this Mac";
  const consent = { kind: "access", computer: "consent" } as const;

  it("#4445: on another device a request to use the Mac names that computer, and on its own it is unchanged", () => {
    const words = (on?: string, settled = false) =>
      needsYouWords(row(asking("a", "approval", MAC, { action: consent })), settled, on);
    expect(words("studio")).toMatchObject({
      decision: "Fern wants to use studio",
      change: "Allowing lets Fern use studio.",
      label:
        "Approval: Fern wants to use studio Allowing lets Fern use studio. From Fern · Water the beds. Opens the task to answer.",
    });
    expect(words("studio", true).decision).toBe("Fern wants to use studio");
    // With no name for it, never "the bot's computer": after a bot's name that reads as another's.
    expect(words(allowedOn({ scopes: ["read"] }))).toMatchObject({
      decision: "Fern wants to use the computer it runs on",
      change: "Allowing lets Fern use the computer it runs on.",
    });
    expect(words()).toMatchObject({
      decision: MAC,
      change: "Allowing lets Fern use this computer.",
    });
    // Another request's own words are never touched.
    const said = asking("a", "approval", "Move it to this Mac", { action: { kind: "access" } });
    expect(needsYouWords(row(said), false, "studio").decision).toBe("Move it to this Mac");
    // With a team its words go on after the Mac.
    const forSam = asking("a", "approval", `${MAC} for Sam's message`, { action: consent });
    expect(needsYouWords(row(forSam), false, "studio").decision).toBe(
      "Fern wants to use studio for Sam's message",
    );
  });

  it("#3873: on another device a card about using the Mac without asking names that computer, and on its own it says this Mac", () => {
    const words = (prompt: string, setting: string, on?: string) =>
      needsYouWords(row(asking("a", "approval", prompt, { setting })), false, on).decision;
    const free = "Let Fern use this Mac without asking?\nIn all its chats and routines.";
    expect(words(free, "uses-mac", "Studio")).toBe("Let Fern use Studio without asking?");
    expect(words(free, "uses-mac", allowedOn({ scopes: ["read"] }))).toBe(
      "Let Fern use the computer it runs on without asking?",
    );
    expect(words(free, "uses-mac")).toBe("Let Fern use this Mac without asking?");
    const asks = "Make Fern ask before it uses this Mac?";
    expect(words(asks, "uses-mac", "Studio")).toBe("Make Fern ask before it uses Studio?");
    // Another setting's words are never touched.
    expect(words("Use this Mac?", "new-bots-start", "Studio")).toBe("Use this Mac?");
  });

  it.each([
    ["one that may allow it", ["read", "operate", "manage"], "studio", "Fern wants to use studio"],
    ["one that may not", ["read", "operate"], "studio", "Fern wants to use studio"],
    [
      "one that knows no name for the computer",
      ["read", "operate", "manage"],
      "this computer",
      "Fern wants to use the computer it runs on",
    ],
    ["the bot's own computer", ["read", "operate", "manage", "owner"], "this Mac", MAC],
  ])("#4445: the card and Needs you say the same on %s", (_device, scopes, computer, title) => {
    const connection = {
      ...initialState.connection,
      status: "connected" as const,
      engine: true as const,
      computer,
      macComputer: scopes.includes("manage") && !scopes.includes("owner"),
      scopes,
    };
    const request: AgentRequest = {
      id: "a",
      turnId: "t1",
      taskId: "task-a",
      kind: "approval",
      prompt: MAC,
      action: consent,
      options: [
        { id: "allow_once", label: "Allow for this task" },
        { id: "always_allow", label: "Always allow" },
      ],
      status: "open",
      answer: null,
      createdAt: 1,
    };
    const env = { taskKey: "task-a", bot: undefined, bots: [], connection, connected: true };
    const html = renderToStaticMarkup(
      createElement(
        CardEnvContext.Provider,
        { value: { ...env, runOf: () => undefined } as unknown as CardEnv },
        createElement(ApprovalCardView, { card: approvalCard(request, null), domId: "card" }),
      ),
    );
    expect(html).toContain(`>${title}</h2>`);
    const listed = row(asking("a", "approval", MAC, { action: consent }));
    expect(needsYouWords(listed, false, allowedOn(connection)).decision).toBe(title);
  });

  it.each([
    ["accessibility", "Allow Accessibility for Clawtrate"],
    ["recording", "Allow Screen Recording for Clawtrate"],
  ])("#6456: a wait for %s is setup in macOS, not a yes to the bot", (computer, prompt) => {
    const listed = row(asking("a", "approval", prompt, { action: { kind: "access", computer } }));
    for (const [on, mac] of [
      [undefined, "this Mac"],
      ["studio", "studio"],
    ] as const) {
      const words = needsYouWords(listed, false, on);
      expect(words).toMatchObject({
        ...{ kind: "Mac setup", decision: prompt },
        change: `macOS has to allow this on ${mac} before Fern can go on.`,
      });
      expect(words.label).toContain(`Mac setup: ${prompt} macOS has to allow this on ${mac}`);
      expect(words.label).not.toContain("Allowing lets");
    }
  });

  it("settled, it is quiet: no longer waiting, with no line of what answering would change", () => {
    const words = needsYouWords(row(asking("q1", "question", "Which bed?")), true);
    expect(words.kind).toBe(NO_LONGER_WAITING);
    expect(words.change).toBeNull();
    expect(words.label).toBe(
      "No longer waiting: Which bed? From Fern · Water the beds. Opens the task.",
    );
  });
});

describe("#3783: the list's order and fold", () => {
  const listed = (ask: TaskAsking, settled = false): ListedRow => ({ ...row(ask), settled });

  it("puts open approvals first and never folds one away, then questions, then the settled", () => {
    const rows = [
      listed(asking("q1", "question", "One?")),
      listed(asking("q2", "question", "Two?")),
      listed(asking("old", "approval", "Done?"), true),
      ...["a1", "a2", "a3", "a4"].map((id) => listed(asking(id, "approval", "Allow?"))),
    ];
    const folded = foldNeedsYou(rows, false);
    expect(folded.shown.map((each) => each.asking.requestId)).toEqual(["a1", "a2", "a3", "a4"]);
    expect(folded).toMatchObject({ hidden: 3, folds: true });
    const open = foldNeedsYou(rows, true);
    expect(open.shown.map((each) => each.asking.requestId)).toEqual([
      ...["a1", "a2", "a3", "a4", "q1", "q2"],
      "old",
    ]);
    expect(open.hidden).toBe(0);
    expect(foldNeedsYou(rows.slice(0, 3), false)).toMatchObject({ hidden: 0, folds: false });
  });

  const done = () => "done" as const;

  it("keeps a request that went as settled until its task asks again", () => {
    const q1 = row(asking("q1", "question", "One?"));
    const q2 = row(asking("q2", "question", "Two?"), "other");
    const { settled } = settledAfter([q1, q2], [q2], [], [], done);
    expect(settled.map((each) => each.asking.requestId)).toEqual(["q1"]);
    // Asked again in the same task: the new request is open, and the old one leaves.
    const again = row(asking("q3", "question", "Three?"), q1.taskKey);
    expect(settledAfter([q2], [q2, again], settled, [], () => "waiting").settled).toEqual([]);
    // Each request once, the newest first, at most three.
    const many = ["s1", "s2", "s3", "s4"].map((id) => row(asking(id, "question", "?")));
    expect(
      settledAfter(many, [], settled, [], done).settled.map((each) => each.asking.requestId),
    ).toEqual(["s1", "s2", "s3"]);
  });

  it("never settles a request its task may still have open: while it waits on another, runs or is queued", () => {
    const q1 = row(asking("q1", "question", "One?"), "task");
    const a2 = row(asking("a2", "approval", "Allow?"), "task");
    // q1 left the list because a2 took its place: the task waits, so q1 is kept aside.
    let now = settledAfter([q1], [a2], [], [], () => "waiting");
    expect(now).toEqual({ settled: [], aside: [q1] });
    // a2 answered, a run goes on, then another is queued: still aside, never settled.
    for (const status of ["running", "queued"] as const) {
      now = settledAfter([a2], [], now.settled, now.aside, () => status);
      expect(now.settled).toEqual([]);
      expect(now.aside.map((each) => each.asking.requestId)).toEqual(["a2", "q1"]);
    }
    // The run ends and the task waits on q1 again: q1 is open, and only a2 stays aside.
    now = settledAfter([], [q1], now.settled, now.aside, () => "waiting");
    expect(now).toEqual({ settled: [], aside: [a2] });
    // q1 answered and the task done: on the record nothing is open, and both are settled.
    now = settledAfter([q1], [], now.settled, now.aside, done);
    expect(now.settled.map((each) => each.asking.requestId)).toEqual(["q1", "a2"]);
    expect(now.aside).toEqual([]);
    // A task gone from the list settles its rows too.
    expect(settledAfter([q1], [], [], [], () => undefined).settled).toEqual([q1]);
  });
});

describe("#3783: a plan's limit, apart from the runs counted", () => {
  const now = Date.UTC(2026, 11, 20, 15, 0);
  const window = (more: Partial<LimitWindow> = {}): LimitWindow => ({
    label: "Weekly",
    usedPercent: 38,
    resetAt: now + 86_400_000,
    readAt: now - 60_000,
    ...more,
  });
  const plan = (windows: LimitWindow[], more = {}) =>
    planState({
      name: "Your Claude plan",
      provider: "claude",
      status: "ok",
      windows,
      online: true,
      machine: "this Mac",
      now,
      ...more,
    });
  const figure = /\d+%|\d+ of/;

  it("shows a fresh figure with when it was read", () => {
    const shown = plan([window()]);
    expect(shown.kind).toBe("shown");
    if (shown.kind !== "shown") return;
    expect(shown.card.percent).toBe("38%");
    expect(shown.read).toMatch(/^Read \d+:\d\d\s[AP]M$/);
  });

  it("says plainly, with no number, when it is stale, missing or its source is out of reach", () => {
    const states = {
      stale: plan([window({ readAt: now - LIMIT_STALE_MS - 1 })]),
      reset: plan([window({ resetAt: now - 1, readAt: now - 2 * 86_400_000 })]),
      missing: plan([]),
      signedOut: plan([window()], { status: "missing" }),
      notThere: plan([window()], { status: "not-found" }),
      offline: plan([window()], { online: false }),
    };
    expect(Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.kind]))).toEqual({
      stale: "stale",
      reset: "stale",
      missing: "missing",
      signedOut: "signed-out",
      notThere: "not-installed",
      offline: "offline",
    });
    for (const state of Object.values(states)) {
      expect(state.kind).not.toBe("shown");
      if (state.kind !== "shown") expect(state.line).not.toMatch(figure);
    }
    expect(states.missing.kind !== "shown" && states.missing.line).toBe(
      "Claude hasn't shared this plan's limits yet.",
    );
    expect(states.signedOut.kind !== "shown" && states.signedOut.line).toBe(
      "Signed out of Claude, so its limits can't be read.",
    );
    expect(states.notThere.kind !== "shown" && states.notThere.line).toBe(
      "Claude Code isn't on this Mac, so its limits can't be read.",
    );
    // #5684: a launcher of it is there, and can't be started.
    const refused = plan([window()], { status: "not-found", refused: true });
    expect(refused.kind !== "shown" && refused.line).toBe(
      "Clawtrate can't start Claude Code on this Mac, so its limits can't be read.",
    );
    expect(states.offline.kind !== "shown" && states.offline.line).toMatch(
      /^Can't reach this Mac, so no limits are shown now\. Last read \d+:\d\d\s[AP]M\.$/,
    );
    expect(states.stale.kind !== "shown" && states.stale.line).toMatch(
      /^Last read \d+:\d\d\s[AP]M, too long ago to go by\. It's read again when a bot next runs on this plan\.$/,
    );
  });

  it("is stale once the reset it shows has passed, or after six hours, whichever comes first", () => {
    // Read a minute ago, but the most-used window, the one the card leads with, has reset: no
    // other window stands in for it.
    const reset = plan([
      window({ usedPercent: 80, resetAt: now - 1 }),
      window({ label: "5-hour", usedPercent: 10 }),
    ]);
    expect(reset.kind).toBe("stale");
    // Its reset still ahead, a reading of exactly six hours holds, and a moment more is stale.
    expect(plan([window({ readAt: now - LIMIT_STALE_MS })]).kind).toBe("shown");
    expect(plan([window({ readAt: now - LIMIT_STALE_MS - 1 })]).kind).toBe("stale");
    // Only a less-used window has reset: the card still shows the one that leads.
    const lesser = plan([window(), window({ label: "5-hour", usedPercent: 5, resetAt: now - 1 })]);
    expect(lesser.kind === "shown" && lesser.card.percent).toBe("38%");
  });

  it("names the reading that made it stale, never a fresher one beside it", () => {
    const at = (ms: number) => readWhen(ms, now);
    const line = (state: ReturnType<typeof plan>) => (state.kind === "shown" ? "" : state.line);
    // A weekly figure read seven hours ago, and a five-hour one read a minute ago.
    const old = now - 7 * 3_600_000;
    const fresh = now - 60_000;
    const mixed = plan([
      window({ usedPercent: 83, readAt: old }),
      window({ label: "5-hour", usedPercent: 11, readAt: fresh, resetAt: now + 3_600_000 }),
    ]);
    expect(mixed.kind).toBe("stale");
    expect(line(mixed)).toContain(`Last read ${at(old)}, too long ago to go by.`);
    expect(line(mixed)).not.toContain(at(fresh));
    // The leading window's reset passed, and another window was read since: the reset one is named.
    const resetRead = now - 2 * 3_600_000;
    const reset = plan([
      window({ usedPercent: 80, resetAt: now - 1, readAt: resetRead }),
      window({ label: "5-hour", usedPercent: 10, readAt: fresh }),
    ]);
    expect(line(reset)).toContain(`Last read ${at(resetRead)}, too long ago to go by.`);
    // A fresh window that leads, beside a less-used one read too long ago: the old one is named.
    const beside = plan([
      window({ usedPercent: 60, readAt: fresh }),
      window({ label: "5-hour", usedPercent: 20, readAt: old, resetAt: now + 3_600_000 }),
    ]);
    expect(line(beside)).toContain(`Last read ${at(old)}, too long ago to go by.`);
    expect(line(beside)).not.toContain(at(fresh));
  });

  it("says the day it was last read when that isn't today, and only the time when it is", () => {
    const twoDays = now - 2 * 86_400_000;
    const old = plan([window({ readAt: twoDays })]);
    expect(old.kind !== "shown" && old.line).toMatch(
      /^Last read Dec 18, \d+:\d\d\s[AP]M, too long ago to go by\./,
    );
    const offline = plan([window({ readAt: twoDays })], { online: false });
    expect(offline.kind !== "shown" && offline.line).toMatch(
      / Last read Dec 18, \d+:\d\d\s[AP]M\.$/,
    );
    const today = plan([window({ readAt: now - LIMIT_STALE_MS - 1 })]);
    expect(today.kind !== "shown" && today.line).toMatch(/^Last read \d+:\d\d\s[AP]M, /);
    const yesterday = plan([window({ readAt: now - 86_400_000, resetAt: now - 1 })]);
    expect(yesterday.kind !== "shown" && yesterday.line).toMatch(/^Last read Dec 19, /);
  });

  it("sums the runs by bot, routine or source from the counts alone, and says they are no share", () => {
    const rows: WorkCounts["rows"] = [
      { botId: "fern", routineId: null, source: "person", runs: 3 },
      { botId: "fern", routineId: "watering", source: "routine", runs: 2 },
      { botId: "moss", routineId: null, source: "bot", runs: 1 },
      { botId: "gone", routineId: "removed", source: "routine", runs: 1 },
    ];
    const names = {
      bot: (id: string) => ({ fern: "Fern", moss: "Moss" })[id] ?? null,
      routine: (id: string) => ({ watering: "Watering check" })[id] ?? null,
    };
    expect(groupRuns(rows, "bot", names)).toEqual([
      { key: "fern", name: "Fern", runs: 5 },
      { key: "gone", name: "A removed bot", runs: 1 },
      { key: "moss", name: "Moss", runs: 1 },
    ]);
    expect(groupRuns(rows, "routine", names).map(({ name, runs }) => [name, runs])).toEqual([
      ["Not from a routine", 4],
      ["Watering check", 2],
      ["A removed routine", 1],
    ]);
    expect(groupRuns(rows, "source", names).map(({ name, runs }) => [name, runs])).toEqual([
      ["Routines", 3],
      ["Your messages", 3],
      ["Messages from other bots", 1],
    ]);
    // Every grouping sums to the same runs: nothing is shared out or estimated.
    for (const by of ["bot", "routine", "source"] as const)
      expect(groupRuns(rows, by, names).reduce((sum, each) => sum + each.runs, 0)).toBe(7);
    expect(RUNS_NOTE).toContain("never how much of a plan a bot used");
  });

  it("#5833: a read leads the Mac's row with its file and where it is, so two of one name read apart", () => {
    const words = (action: Partial<ApprovalAction>, settled = false) =>
      needsYouWords(
        row(asking("a", "approval", "Read: /x/june.pdf", { action: { kind: "tool", ...action } })),
        settled,
      );
    const reads = (folder: string) => ({ tool: "Read", place: { name: "june.pdf", folder } });
    expect(words(reads("~/Documents")).place).toEqual({
      ...{ whole: true, decision: "Read june.pdf" },
      change: "In ~/Documents. Allowing lets Fern read it.",
      label:
        "Approval: Read june.pdf In ~/Documents. Allowing lets Fern read it. From Fern · Water the beds. Opens the task to answer.",
    });
    expect(words(reads("~/Desktop")).place?.label).not.toBe(
      words(reads("~/Documents")).place?.label,
    );
    const place = { name: "Invoices", folder: "~", search: true } as const;
    expect(words({ tool: "Grep", place }).place).toMatchObject({
      decision: "Search in Invoices",
      change: "In ~. Allowing lets Fern search it.",
    });
    expect(words(reads("~/Desktop"), true)).not.toHaveProperty("place");
  });

  it("#5833: the shared words, which the iPhone's row shows, are those without the place, which has its own", () => {
    // A search, and a read whose path is a link to another file.
    for (const [tool, prompt, place, named] of [
      [
        ...(["Grep", "Grep"] as const),
        { name: "Invoices", folder: "~/Documents", search: true },
        "Search in Invoices",
      ],
      [
        ...(["Read", "Read: /x/june.pdf"] as const),
        { name: "secret.txt", folder: "~/keys" },
        "Read secret.txt",
      ],
    ] as const) {
      const words = (more: Pick<ApprovalAction, "place">, settled: boolean) =>
        needsYouWords(
          row(asking("a", "approval", prompt, { action: { kind: "tool", tool, ...more } })),
          settled,
        );
      const change = `Allowing lets Fern use ${tool}.`;
      const { place: own, ...shared } = words({ place }, false);
      expect(shared).toEqual({
        ...{ kind: "Approval", decision: prompt, change, from: "Fern · Water the beds" },
        label: `Approval: ${prompt} ${change} From Fern · Water the beds. Opens the task to answer.`,
      });
      expect(shared).toEqual(words({}, false));
      expect(own?.decision).toBe(named);
      expect(words({ place }, true)).toEqual(words({}, true));
    }
  });
});
