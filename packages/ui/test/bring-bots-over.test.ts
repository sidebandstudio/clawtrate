// Bring your bots over: every bot ticked and one press; what each runs on; counts with zeros left
// out; routines paused by their reason; a source that can't be read; where the bots are found; and
// the line where a conversation brought over ends, which is no message. Then the desk's round 2: the
// door on a machine's page, the notice, after Undo, the "i", homes' names, "Couldn't be read", and
// the sentence for a source in the way. Then round 3: "this Mac", Bring them over leading wherever
// bots are found, "Runs on" from plain model names, why a source is in the way, a chat from a newer
// version, Choose folder, and where a paused routine came from.
import {
  AVATAR_COLORS,
  choiceFromPicture,
  defaultAvatar,
  type Bot,
  type EngineAgent,
  type ImportBotPreview,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClawtrateBridge } from "@clawtrate/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineLine } from "../src/EngineLine.tsx";
import { engineLineWords } from "../src/engine-lines.ts";
import { CHOSEN_LINK, CHOSEN_MISSING, CHOSEN_REFUSED } from "../../engine/src/import/record.ts";
import { REVIEW_AGAIN as ENGINE_REVIEW_AGAIN } from "../../engine/src/wire/frames.ts";
import { REVIEW_AGAIN } from "../src/bots/reviewed-start.ts";
import {
  BringBotsOver,
  BringNotice,
  BringOverRow,
  FolderNote,
} from "../src/import/BringBotsOver.tsx";
import {
  creatureOf,
  ENGINE_CHOSEN_LINK,
  ENGINE_CHOSEN_MISSING,
  ENGINE_CHOSEN_REFUSED,
  noticeOf,
  runsOn,
  type BringOver,
  type BringRun,
  type Found,
  type FoundHome,
} from "../src/import/run.ts";
import { BRING_WORDS, countsWords, homeName, leftGroups } from "../src/import/words.ts";
import { FirstRun } from "../src/setup/FirstRun.tsx";

const agent = (kind: EngineAgent["agent"], state: EngineAgent["state"]): EngineAgent => ({
  agent: kind,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});
const ONE = [agent("claude", "not-found"), agent("codex", "ready")];
const BOTH = [agent("claude", "ready"), agent("codex", "ready")];

const preview = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `openclaw:home:${name.toLowerCase()}`,
  name,
  skills: 0,
  schedules: 0,
  chats: 0,
  left: {},
  before: false,
  ...more,
});
const OTTO = preview("Otto", { chats: 112, schedules: 3, skills: 5 });
const FOUR = [
  OTTO,
  preview("Juniper", { chats: 48, schedules: 1, skills: 2 }),
  preview("Marlow", { chats: 9 }),
  preview("Pip", { schedules: 2, skills: 1 }),
];
const HOME = "openclaw-0123456789abcdef";
const found = (bots: ImportBotPreview[] | null, hermes = false): Found => ({
  status: "ready",
  homes: [
    { id: HOME, product: "openclaw", name: ".openclaw", bots },
    ...(hermes
      ? [
          {
            id: "hermes-0123456789abcdef",
            product: "hermes" as const,
            name: ".hermes",
            bots: [preview("Wren"), preview("Ivy")],
          },
        ]
      : []),
  ],
});

const idle: BringOver = {
  run: null,
  start: () => {},
  stop: () => {},
  undo: async () => ({ kept: 0, changed: 0 }),
  clear: () => {},
  retry: () => {},
  finish: () => false,
  starts: [],
  prevent: async () => {},
  closeStart: () => {},
  retryStart: () => {},
  checkAgain: () => {},
  dismissNotice: () => {},
};

function sheet(options: {
  found?: Found;
  agents?: EngineAgent[];
  where?: string;
  choose?: boolean;
  left?: boolean;
  every?: boolean;
  run?: BringRun;
  removed?: string;
  folder?: boolean;
  typed?: boolean;
  folderNote?: "refused" | "empty";
  updates?: boolean;
  bots?: Bot[];
}) {
  return renderToStaticMarkup(
    createElement(BringBotsOver, {
      found: options.found ?? found(FOUR),
      over: { ...idle, run: options.run ?? null },
      agents: options.agents ?? ONE,
      running: undefined,
      bots: options.bots ?? [],
      where: options.where ?? "this Mac",
      initial: options.choose
        ? { at: "choose", home: HOME }
        : options.left
          ? { at: "left" }
          : options.every
            ? { at: "items" }
            : { at: "sources", ...(options.removed ? { removed: options.removed } : {}) },
      onAgain: () => {},
      ...(options.folder ? { onChooseFolder: async () => null } : {}),
      ...(options.typed ? { onTypeFolder: async () => null } : {}),
      ...(options.folderNote ? { folderNote: options.folderNote } : {}),
      ...(options.updates ? { onUpdates: () => {} } : {}),
      onOpen: () => {},
      onClose: () => {},
    }),
  );
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "\n")
    .replace(/\n+/g, "\n")
    .replaceAll("&#x27;", "'");

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

const bridge = {
  getState: () => ({}),
  subscribe: () => () => {},
  send: () => new Promise(() => {}),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

describe("choosing the bots to bring over", () => {
  it("ticks every bot, and the press says how many go over", () => {
    const html = sheet({ choose: true });
    expect(html.match(/type="checkbox"/g)).toHaveLength(4);
    expect(html.match(/checked=""/g)).toHaveLength(4);
    expect(text(html)).toContain("\nBring 4 bots over\n");
  });

  it("runs each bot on its old model's agent, else the one signed in here", () => {
    expect(runsOn("openai/gpt-5.4", ["claude", "codex"])).toBe("codex");
    expect(runsOn("anthropic/claude-opus-4-6", ["claude", "codex"])).toBe("claude");
    // Its maker's agent isn't signed in here: the one that is.
    expect(runsOn("anthropic/claude-opus-4-6", ["codex"])).toBe("codex");
    expect(runsOn(undefined, ["codex"])).toBe("codex");
    expect(runsOn(undefined, [])).toBeNull();
  });

  it("with one agent on the computer, says it; with two, offers the choice", () => {
    const one = sheet({ choose: true, agents: ONE });
    expect(one).not.toContain('aria-label="Runs on, ');
    expect(one.match(/class="bring-word">Codex</g)).toHaveLength(4);
    const two = sheet({ choose: true, agents: BOTH });
    expect(two.match(/aria-label="Runs on, [^"]+: (Claude Code|Codex)"/g)).toHaveLength(4);
  });

  it("leaves zeros out of a bot's counts", () => {
    expect(countsWords({ chats: 9, routines: 0, skills: 0 })).toBe("9 chats");
    expect(countsWords({ chats: 0, routines: 2, skills: 1 })).toBe("2 routines · 1 skill");
    expect(countsWords({ chats: 1, routines: 1, skills: 0 })).toBe("1 chat · 1 routine");
    expect(text(sheet({ choose: true }))).toContain("\n2 routines · 1 skill\n");
  });
});

describe("the sources found", () => {
  it("keeps a source that can't be read, with one sentence and one button; the others stay usable", () => {
    const html = sheet({ found: { ...found(null, true) } });
    const rows = html.split('data-testid="bring-source"').slice(1);
    expect(rows).toHaveLength(2);
    expect(text(rows[0]!)).toContain(
      "\nOpenClaw\nCouldn't read OpenClaw on this Mac. Press Try again.\nTry again\n",
    );
    expect(rows[0]!.match(/<button/g)).toHaveLength(1);
    expect(text(rows[1]!)).toContain("\nHermes\n2 bots on this Mac\nBring over\n");
  });

  it("names the machine its engine is on", () => {
    expect(text(sheet({}))).toContain("\n4 bots on this Mac\n");
    expect(text(sheet({ where: "homelab" }))).toContain("\n4 bots on homelab\n");
  });

  it("names OpenClaw in nothing found only where its home was found, empty", () => {
    const hermes = { id: "hermes-0123456789abcdef", product: "hermes" as const, name: ".hermes" };
    const none = (homes: FoundHome[]) =>
      text(sheet({ where: "homelab", found: { status: "ready", homes } }));
    expect(none([])).toContain("\nNo bots found on homelab.\n");
    expect(none([{ ...hermes, bots: [] }])).toContain("\nNo bots found on homelab.\n");
    expect(none(found([]).homes)).toContain("\nNo bots found in OpenClaw on homelab.\n");
  });

  it("puts each row's line in a polite live region, so its count is heard when it comes back", () => {
    const line = (status: Found["status"]) =>
      sheet({ found: { ...found(FOUR), status } }).match(/<p class="fr-line"[^>]*>/)![0];
    expect(line("looking")).toContain('aria-live="polite"');
    expect(line("ready")).toContain('aria-live="polite"');
  });

  it("knows a chosen folder's refusal by the engine's own sentence, so any other error is a failed check", () => {
    expect(ENGINE_CHOSEN_REFUSED).toBe(CHOSEN_REFUSED);
    expect(ENGINE_CHOSEN_LINK).toBe(CHOSEN_LINK);
    expect(ENGINE_CHOSEN_MISSING).toBe(CHOSEN_MISSING);
    expect(REVIEW_AGAIN).toBe(ENGINE_REVIEW_AGAIN);
  });
});

describe("what came over", () => {
  const run = (paused: number, schedules: number): BringRun => ({
    home: HOME,
    product: "openclaw",
    bots: [{ ...OTTO, agent: "codex" }],
    current: null,
    stopped: false,
    result: {
      id: "i1",
      status: "done",
      bots: [
        {
          source: OTTO.source,
          botId: "otto",
          came: { chats: 112, schedules, skills: 5 },
          left: { messagePictures: 38, skillSecretFiles: 6, mystery: 1, filesKept: 2 },
          paused,
        },
      ],
    },
    undoing: false,
  });

  it("#7897: Choose and the result say when routines could not be checked without guessing a count", () => {
    const list = found([preview("Otto")]);
    list.homes[0]!.routineWarning = "unchecked";
    const choose = text(sheet({ choose: true, found: list }));
    expect(choose).toContain("Clawtrate couldn't check for routines, so none will come over.");
    expect(choose).not.toContain("Routines arrive paused.");
    const done = run(0, 0);
    done.result!.bots[0]!.left = {};
    expect(text(sheet({ run: done }))).not.toContain("couldn't check for routines");
    done.result!.routineWarning = "unchecked";
    const result = text(sheet({ run: done }));
    expect(result).toContain(
      "Clawtrate couldn't check for routines, so none came over. Bring your bots over again later to get them.",
    );
    expect(result).not.toContain("stayed behind");
  });

  it("#7900: missing bots' routines are counted once for the home on Choose and in the result", () => {
    const list = found(FOUR);
    list.homes[0]!.routineWarning = { withoutBot: 1 };
    expect(text(sheet({ choose: true, found: list }))).toContain(
      "1 routine stays in OpenClaw because its bot isn't there any more.",
    );
    const done = run(0, 0);
    done.result!.routineWarning = { withoutBot: 2 };
    const result = text(sheet({ run: done }));
    expect(result).toContain(
      "2 routines stay in OpenClaw because their bots aren't there any more.",
    );
    expect(result).toContain("47 things stayed behind");
    expect(noticeOf(done)?.text).toContain("47 things stayed behind");
    expect(text(sheet({ run: done, left: true }))).toContain("Routines without a bot");
  });

  it("says routines are paused from their reason, never from their words", () => {
    const html = text(sheet({ run: run(3, 3) }));
    expect(html).toContain("\n1 bot is here\n");
    expect(html).toContain("\n112 chats · 3 routines, paused · 5 skills\n");
    expect(html).toContain(
      "\nRoutines are paused so nothing runs twice. Turn them on here once they're off in OpenClaw.\n",
    );
    expect(html).toContain("\nUndo\n");
    const none = text(sheet({ run: run(0, 3) }));
    expect(none).toContain("\n112 chats · 3 routines · 5 skills\n");
    expect(none).not.toContain("are paused so nothing runs twice");
  });

  it("lists every item that stayed behind under its group, from Show every item", () => {
    const listed = run(3, 3);
    listed.result!.bots[0]!.items = [
      { code: "skillSecretFiles", where: "workspace/skills/brew/.env" },
      { code: "messagePictures", where: "Morning plans", count: 38 },
      { code: "mystery", where: "agents/main/sessions/old.jsonl" },
      { code: "filesKept", where: "workspace/MEMORY.md" },
    ];
    // An engine that lists no item gives only the groups.
    expect(text(sheet({ run: run(3, 3), left: true }))).not.toContain("Show every item");
    expect(text(sheet({ run: listed, left: true }))).toContain("\nShow every item\n");
    const every = text(sheet({ run: listed, every: true }));
    expect(every).toContain(
      "\nEvery item\nSkill files that look like keys\nworkspace/skills/brew/.env\nPictures and files inside messages\nMorning plans\n38\nCouldn't be read\nagents/main/sessions/old.jsonl\n",
    );
    // 45 counted, 40 of them listed; a person's own change kept here is neither.
    expect(every).toContain("\n5 more aren't listed.\n");
    expect(every).not.toContain("MEMORY.md");
  });

  it("opens Every item from a list whose items are all kept changes, to say what isn't listed", () => {
    const kept = run(3, 3);
    kept.result!.bots[0]!.items = [{ code: "filesKept", where: "workspace/MEMORY.md" }];
    expect(text(sheet({ run: kept, left: true }))).toContain("\nShow every item\n");
    expect(text(sheet({ run: kept, every: true }))).toContain("\n45 more aren't listed.\n");
  });

  it("#7899: separates unsaved files, size limits and time zones from read failures", () => {
    const listed = run(0, 0);
    const bot = listed.result!.bots[0]!;
    bot.left = { filesUnwritten: 1, filesTooLarge: 1, scheduleZones: 1, filesUnreadable: 1 };
    bot.items = [
      { code: "filesUnwritten", where: "SOUL.md" },
      { code: "filesTooLarge", where: "MEMORY.md" },
      { code: "scheduleZones", where: "Morning review" },
      { code: "filesUnreadable", where: "USER.md" },
    ];
    expect(text(sheet({ run: listed }))).toContain("4 things stayed behind");
    expect(text(sheet({ run: listed, every: true }))).toContain(
      "\nFiles Clawtrate couldn't save here\nSOUL.md\nFiles over the size limit\nMEMORY.md\nRoutines with a time zone Clawtrate can't use\nMorning review\nCouldn't be read\nUSER.md\n",
    );
  });

  it("#5873: never says of a bot deleted while it was brought over that it couldn't be read", () => {
    expect(leftGroups({ botRemoved: 1 }, "openclaw")).toEqual({ groups: [], total: 0 });
  });

  it("#8737: names skills turned off in Hermes, and folders of skills outside it", () => {
    const { groups, total } = leftGroups({ skillsOff: 2, skillFolders: 1 }, "hermes");
    expect(total).toBe(3);
    expect(groups.map(({ title, line, count }) => [title, line, count])).toEqual([
      [
        "Skills turned off in Hermes",
        "To bring one over, turn it on in Hermes, then bring over again.",
        2,
      ],
      [
        "Folders with more skills outside Hermes",
        "They stay where they are. Copy the skills your bot needs by hand.",
        1,
      ],
    ]);
  });

  it("counts what stayed behind in plain groups, a person's own changes left out", () => {
    expect(text(sheet({ run: run(3, 3) }))).toContain("\n45 things stayed behind\n");
    expect(
      leftGroups({ messagePictures: 38, skillSecretFiles: 6, mystery: 1 }, "openclaw").groups,
    ).toEqual([
      expect.objectContaining({ title: "Skill files that look like keys", count: 6 }),
      expect.objectContaining({ title: "Pictures and files inside messages", count: 38 }),
      expect.objectContaining({ title: "Couldn't be read", count: 1 }),
    ]);
    // The engine's names for these (#2248): a made-up `left` until it is merged.
    const engineLeft = {
      messagesNotReadYet: 3,
      chatsCutShort: 1,
      skillsIncomplete: 1,
      eventsOverLimit: 7,
      workspacesNotFound: 2,
    };
    expect(leftGroups(engineLeft, "openclaw").groups).toEqual([
      expect.objectContaining({ title: "Messages not read this time", count: 4 }),
      expect.objectContaining({ title: "Skills not finished copying", count: 1 }),
      expect.objectContaining({ title: "The oldest messages of very long chats", count: 7 }),
      expect.objectContaining({ title: "Files not found", count: 2 }),
    ]);
    expect(leftGroups({ skillNameTaken: 1 }, "openclaw").groups).toEqual([
      expect.objectContaining({
        title: "Skills with a name already used",
        line: "Your bot already has a different skill with this name.",
        count: 1,
      }),
    ]);
    // An older line a correction here replaced is kept out on purpose, not left behind (#3736).
    expect(leftGroups({ memoryCorrected: 2, filesKept: 1 }, "hermes")).toEqual({
      groups: [],
      total: 0,
    });
  });
});

describe("bring-over rough spots (#2931)", () => {
  const PIP = preview("Pip", { chats: 4 });
  const result = (
    source: string,
    botId: string | null,
    items: { code: string; where: string; count?: number }[],
  ) => ({
    source,
    botId,
    came: botId === null ? {} : { chats: 1 },
    left: Object.fromEntries(items.map((item) => [item.code, item.count ?? 1])),
    items,
    paused: 0,
  });
  const run = (product: "openclaw" | "hermes", bots: ReturnType<typeof result>[]): BringRun => ({
    home: HOME,
    product,
    bots: [
      { ...OTTO, agent: "codex" },
      { ...PIP, agent: "codex" },
    ],
    current: null,
    stopped: false,
    result: { id: "i1", status: "done", bots },
    undoing: false,
  });

  it("#7898: a chat with only pictures keeps its name and count without promising messages", () => {
    const album = run("openclaw", [
      result(OTTO.source, "otto", [{ code: "messagePictures", where: "Album", count: 2 }]),
    ]);
    expect(text(sheet({ run: album, left: true }))).toContain(
      "\nOnly the words come over. Messages with just pictures or files stay behind.\n2\n",
    );
    expect(text(sheet({ run: album, every: true }))).toContain(
      "\nPictures and files inside messages\nAlbum\n2\n",
    );
  });

  it("#6391: a chat that couldn't be saved is named, and said to be tried again, with nothing changed where it came from", () => {
    const failed = run("hermes", [
      result(OTTO.source, "otto", [{ code: "chatsFailed", where: "Garden plans" }]),
    ]);
    expect(text(sheet({ run: failed, left: true }))).toContain(
      "\nChats Clawtrate couldn't save completely\nNothing in Hermes was changed. The next time you bring the bot over, Clawtrate tries them again.\n1\n",
    );
    expect(text(sheet({ run: failed, every: true }))).toContain(
      "\nChats Clawtrate couldn't save completely\nGarden plans\n",
    );
  });

  it("names the source the person chose in messages not read this time", () => {
    const line = (product: "openclaw" | "hermes") =>
      leftGroups({ messagesNotReadYet: 2 }, product).groups[0]!.line;
    expect(line("hermes")).toBe(
      "Hermes was writing while they were read. Bring over again to fetch them.",
    );
    expect(line("openclaw")).toBe(
      "OpenClaw was writing while they were read. Bring over again to fetch them.",
    );
    const hermes = run("hermes", [
      result(OTTO.source, "otto", [{ code: "messagesNotReadYet", where: "Weekly review" }]),
    ]);
    const left = text(sheet({ run: hermes, left: true }));
    expect(left).toContain("\nHermes was writing while they were read.");
    expect(left).not.toContain("OpenClaw");
  });

  it("says no bots came over in a sentence, and what to do next, never 0 bots are here", () => {
    const none = run("openclaw", [
      result(OTTO.source, null, [{ code: "botNotOffered", where: "Otto" }]),
      result(PIP.source, null, [{ code: "botNotOffered", where: "Pip" }]),
    ]);
    const html = text(sheet({ run: none }));
    expect(html).toContain(
      "\nNo bots came over\nOpen what stayed behind to see why, then bring them over again.\n2 things stayed behind\n",
    );
    expect(html).not.toContain("0 bots");
    expect(noticeOf(none)?.text).toBe("No bots came over from OpenClaw. 2 things stayed behind.");
    const nothing = run("openclaw", [result(OTTO.source, null, []), result(PIP.source, null, [])]);
    expect(text(sheet({ run: nothing }))).toContain(
      "\nNo bots came over\nBring them over again to try once more.\n",
    );
    expect(noticeOf(nothing)?.text).toBe("No bots came over from OpenClaw.");
  });

  it("makes each bot's row on Choose its checkbox's label, the checkbox keeping its own name", () => {
    const html = sheet({ choose: true });
    const rows = html.match(/<li class="bring-row"[^>]*data-testid="bring-bot">.*?<\/li>/g)!;
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      // One label holds the whole row, and the checkbox is the only control it labels.
      expect(row).toMatch(/^<li[^>]*><label class="fr-row bring-toggle"><input type="checkbox"/);
      expect(row).toMatch(/<\/label><\/li>$/);
      expect(row.match(/<input/g)).toHaveLength(1);
    }
    expect(rows[0]).toContain('aria-label="Otto"');
  });

  it("opens what stayed behind and every item from chevron rows inside their cards", () => {
    const listed = run("openclaw", [
      result(OTTO.source, "otto", [{ code: "messagePictures", where: "Morning plans" }]),
    ]);
    const landed = sheet({ run: listed });
    expect(landed).toMatch(
      /<li class="bring-row"><button type="button" class="fr-row wbl-open"><span class="fr-grow"><span class="fr-name">1 thing stayed behind<\/span><\/span><svg[^>]*class="icon wbl-chev"[^]*?<\/button><\/li><\/ul>/,
    );
    expect(sheet({ run: listed, left: true })).toMatch(
      /<span class="fr-name">Show every item<\/span><\/span><svg[^>]*class="icon wbl-chev"[^]*?<\/button><\/li><\/ul>/,
    );
  });

  it("says which bot each item came from when more than one bot came over", () => {
    const two = run("openclaw", [
      result(OTTO.source, "otto", [{ code: "messagePictures", where: "Morning plans" }]),
      result(PIP.source, "pip", [{ code: "messagePictures", where: "Garden notes", count: 3 }]),
    ]);
    expect(text(sheet({ run: two, every: true }))).toContain(
      "\nPictures and files inside messages\nMorning plans\nOtto\nGarden notes\nPip\n3\n",
    );
    const one = run("openclaw", [
      result(OTTO.source, "otto", [{ code: "messagePictures", where: "Morning plans" }]),
    ]);
    expect(text(sheet({ run: one, every: true }))).toContain(
      "\nPictures and files inside messages\nMorning plans\n",
    );
    expect(text(sheet({ run: one, every: true }))).not.toContain("\nOtto\n");
  });
});

describe("a bot's workspace folder that wasn't found", () => {
  // Otto and Wren, each with a folder that couldn't be found or read; `here` says which came.
  const missing = (here: { otto: boolean; wren: boolean }): BringRun => ({
    home: HOME,
    product: "openclaw",
    bots: [
      { ...OTTO, agent: "codex" },
      { ...preview("Wren", { chats: 4 }), agent: "codex" },
    ],
    current: null,
    stopped: false,
    result: {
      id: "i1",
      status: "done",
      bots: (["otto", "wren"] as const).map((id) => ({
        source: id === "otto" ? OTTO.source : preview("Wren").source,
        botId: here[id] ? id : null,
        came: here[id] ? { chats: id === "otto" ? 112 : 4 } : {},
        // One that didn't come was a kind this version doesn't offer: nothing was written.
        left: here[id] ? { workspacesNotFound: 1 } : { botNotOffered: 1, workspacesNotFound: 1 },
        paused: 0,
      })),
    },
    undoing: false,
  });
  const shown = (here: { otto: boolean; wren: boolean }) =>
    text(
      sheet({
        run: missing(here),
        bots: [
          ...(here.otto ? [{ id: "otto", name: "Otto" } as Bot] : []),
          ...(here.wren ? [{ id: "wren", name: "Wren" } as Bot] : []),
        ],
        left: true,
      }),
    );

  for (const [label, here] of [
    ["no bot came over", { otto: false, wren: false }],
    ["one bot came over, one didn't", { otto: true, wren: false }],
    ["every bot came over", { otto: true, wren: true }],
  ] as const) {
    it(`says what happened to the folder, and promises nothing more (${label})`, () => {
      const html = shown(here);
      expect(html).toContain("\nFiles not found\n");
      expect(html).toContain("\nClawtrate couldn't find or read the workspace folder.\n");
      expect(html).not.toContain("came over.\n");
      expect(html).not.toContain("The bot and its chats came over");
    });
  }
});

describe("where a conversation brought over ends", () => {
  const line = { kind: "fresh-start", product: "openclaw", at: Date.UTC(2026, 11, 7, 12) } as const;

  it("is a line drawn from its fields, with nothing to press", () => {
    const html = renderToStaticMarkup(createElement(EngineLine, { line, bot: "Otto" }));
    expect(text(html)).toMatch(
      /\nBrought over from OpenClaw on .+\nOtto can read these messages when you ask\.\n/,
    );
    const goesOn = createElement(EngineLine, { line: { ...line, goesOn: true }, bot: "Otto" });
    expect(text(renderToStaticMarkup(goesOn))).toMatch(
      /\nBrought over from OpenClaw on .+\nOtto goes on from here, with its memory and the last messages above\.\n/,
    );
    expect(html).not.toContain("<button");
    expect(engineLineWords(line, "Otto")?.before).toMatch(/^Brought over from OpenClaw on /);
  });
});

describe("the first run's block", () => {
  const page = (options: { found: Found; machine?: boolean; ready?: boolean }) =>
    text(
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(FirstRun, {
            agents: options.ready === false ? [agent("codex", "not-found")] : ONE,
            accounts: [],
            computer: options.machine ? "homelab" : "this Mac",
            machine: options.machine ? { lingerCommand: null } : null,
            found: options.found,
            onStart: () => {},
            onClose: () => {},
          }),
        }),
      ),
    );

  it("says what was found, with Bring them over once one agent is ready", () => {
    const html = page({ found: found(FOUR, true) });
    expect(html).toContain("\nBring your bots over\nFound 4 in OpenClaw and 2 in Hermes\n");
    expect(html).toContain("\nBring them over\n");
    expect(page({ found: found(FOUR), ready: false })).toContain("\nAfter one is ready.\n");
  });

  it("has no block when nothing is found", () => {
    expect(page({ found: found([]) })).not.toContain("Bring your bots over");
  });

  it("on a machine's ready page, names it; Set up your first bot becomes Make a new bot", () => {
    const html = page({ found: found(FOUR), machine: true });
    expect(html).toContain("\nFound 4 in OpenClaw on homelab\n");
    expect(html).toContain("\nMake a new bot\n");
    expect(html).not.toContain("\nSet up your first bot\n");
    const none = page({ found: found([]), machine: true });
    expect(none).toContain("\nNo bots found in OpenClaw on homelab.\n");
    expect(none).toContain("\nSet up your first bot\n");
  });
});

describe("the desk's round 2", () => {
  const ended = (status: "done" | "failed", landed: number, stopped = false): BringRun => ({
    home: HOME,
    product: "openclaw",
    bots: FOUR.map((bot) => ({ ...bot, agent: "codex" as const })),
    current: null,
    stopped,
    result: {
      id: "i1",
      status,
      bots: FOUR.map((bot, at) => ({
        source: bot.source,
        botId: at < landed ? `bot-${at}` : null,
        came: {},
        left: at === 0 ? { messagePictures: 40, unreadableChats: 8 } : {},
        paused: 0,
      })),
    },
    undoing: false,
  });

  it("the door on a machine's page: its name, for a person who can manage it", () => {
    const row = (canManage: boolean) =>
      text(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: {
              ...bridge,
              getState: () => ({ connection: { canManage } }),
            } as unknown as ClawtrateBridge,
            children: createElement(BringOverRow, { name: "this Mac", onClose: () => {} }),
          }),
        ),
      );
    expect(row(true)).toContain("\nBring your bots over\n");
    expect(row(false)).not.toContain("Bring your bots over");
    expect(BRING_WORDS.noneYet("homelab")).toBe("None found on homelab yet");
  });

  it("the notice when the sheet was closed: done, things left behind, partway; none after Stop", () => {
    expect(noticeOf(ended("done", 4))).toEqual({
      text: "4 bots are here from OpenClaw. 48 things stayed behind.",
      partway: false,
    });
    const clean = ended("done", 4);
    clean.result!.bots[0]!.left = {};
    expect(noticeOf(clean)?.text).toBe("4 bots are here from OpenClaw.");
    expect(noticeOf(ended("failed", 2))).toEqual({
      text: "Bringing bots over stopped partway. 2 of 4 are here.",
      partway: true,
    });
    expect(noticeOf(ended("done", 2, true))).toBeNull();
    const notice = (run: BringRun) =>
      text(
        renderToStaticMarkup(
          createElement(BringNotice, {
            run,
            onShow: () => {},
            onRetry: () => {},
            onClose: () => {},
          }),
        ),
      );
    expect(notice(ended("done", 4))).toContain("\nShow\n");
    expect(notice(ended("failed", 2))).toContain("\nTry again\n");
  });

  it("after Undo, the sources with what went, in the lede's place", () => {
    const html = text(sheet({ removed: BRING_WORDS.removed(4, 0, 0, 0, "openclaw") }));
    expect(html).toContain(
      "\nBring your bots over\nRemoved the 4 bots brought over. Nothing changed in OpenClaw.\n",
    );
    expect(html).not.toContain(BRING_WORDS.lede);
  });

  it("the footnote's \"i\", with what comes and what doesn't", () => {
    const html = sheet({ choose: true });
    expect(text(html)).toContain(
      "\nEach bot's main chat arrives in its conversation; its other chats as finished tasks. Routines arrive paused. The sign-ins and keys that OpenClaw keeps stay behind. A key saved in a chat, note, routine or skill can come along.\n",
    );
    expect(html).toContain('aria-label="About Bring your bots over"');
    expect(text(html)).toContain("Bots here use the agents on this Mac.");
  });

  it("#6688: says which files come with a bot before the press, and lists the others after", () => {
    const opened = text(sheet({ choose: true }));
    expect(opened).toContain(
      "\nA bot's instructions, picture, memory and skills with their files come with it. Its other files, such as a CSV or PDF, stay where they are. It hasn't read",
    );
    expect(opened).not.toContain("memory, skills and files come with it");
    expect(leftGroups({ filesBeside: 2 }, "openclaw").groups).toMatchObject([
      {
        title: "Other files in a bot's folder",
        line: "They stay where they are. Copy the ones your bot needs by hand.",
        count: 2,
      },
    ]);
  });

  it("#2112: says which sign-ins and keys stay behind, and which keys can come along", () => {
    const can = "A key saved in a chat, note, routine or skill can come along.";
    const stay = (kept: string) => `The sign-ins and keys that ${kept} keeps stay behind. ${can}`;
    // Before a source is chosen, both programs; after, the one chosen.
    expect(text(sheet({}))).toContain(`\n${stay("OpenClaw or Hermes")}\n`);
    expect(BRING_WORDS.footnote("openclaw")).toMatch(new RegExp(`paused\\. ${stay("OpenClaw")}$`));
    expect(BRING_WORDS.footnote("hermes")).toMatch(new RegExp(`paused\\. ${stay("Hermes")}$`));
    // Of what stayed, only the skills' own key files are counted.
    expect(leftGroups({ skillSecretFiles: 1 }, "openclaw").groups).toMatchObject([
      {
        title: "Skill files that look like keys",
        line: "Clawtrate leaves the ones it recognizes where they are.",
        count: 1,
      },
    ]);
  });

  it("names two homes of one product apart", () => {
    expect(homeName("openclaw", ".openclaw")).toBe("OpenClaw");
    expect(homeName("openclaw", ".openclaw-work")).toBe("OpenClaw · work");
    expect(homeName("openclaw", ".openclaw-clawtrate")).toBe("OpenClaw · set up by Clawtrate");
    expect(homeName("openclaw", "copied-openclaw")).toBe("OpenClaw · copied-openclaw");
    expect(homeName("hermes", ".hermes")).toBe("Hermes");
    expect(homeName("hermes", "hermes-old")).toBe("Hermes · hermes-old");
    const homes: FoundHome[] = [
      { id: HOME, product: "openclaw", name: ".openclaw", bots: FOUR },
      {
        id: "openclaw-1123456789abcdef",
        product: "openclaw",
        name: ".openclaw-clawtrate",
        bots: FOUR,
      },
    ];
    const rows = sheet({ found: { status: "ready", homes } }).split('data-testid="bring-source"');
    expect(text(rows[1]!)).toContain("\nOpenClaw\n");
    expect(text(rows[2]!)).toContain("\nOpenClaw · set up by Clawtrate\n");
  });

  it('"Couldn\'t be read" goes last, with its line, holding unreadable chats', () => {
    const { groups } = leftGroups({ unreadableChats: 8, eventsOverLimit: 3 }, "hermes");
    expect(groups.at(-1)).toEqual({
      title: "Couldn't be read",
      line: "They stay as they are in Hermes.",
      count: 8,
      has: expect.any(Function),
    });
  });

  it("a source in the way says it couldn't be read there, with Try again", () => {
    expect(BRING_WORDS.cantRead("hermes", "homelab")).toBe(
      "Couldn't read Hermes on homelab. Press Try again.",
    );
  });
});

describe("the desk's round 3", () => {
  const firstRun = (options: { found: Found; machine?: boolean; folder?: boolean }) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: ONE,
          accounts: [],
          computer: options.machine ? "homelab" : "this Mac",
          machine: options.machine ? { lingerCommand: null } : null,
          found: options.found,
          ...(options.folder ? { onChooseFolder: () => {} } : {}),
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    );
  /** The words of the page's one main button. */
  const main = (html: string) =>
    [...html.matchAll(/data-variant="primary"[^>]*>([^<]*)</g)].map((match) => match[1]);

  it("found bots make Bring them over the one main button, on this Mac as on a machine", () => {
    for (const machine of [false, true]) {
      const html = firstRun({ found: found(FOUR, true), machine });
      expect(main(html)).toEqual(["Bring them over"]);
      expect(text(html)).toContain("\nMake a new bot\n");
      expect(text(html)).not.toContain("\nSet up your first bot\n");
    }
  });

  it("with nothing found, Set up your first bot stays the main button and there's no Make a new bot", () => {
    for (const machine of [false, true]) {
      const html = firstRun({ found: found([]), machine });
      expect(main(html)).toEqual(["Set up your first bot"]);
      expect(text(html)).not.toContain("Make a new bot");
    }
  });

  it('says "this Mac" where the bots are found', () => {
    expect(text(sheet({}))).toContain("\nOpenClaw\n4 bots on this Mac\nBring over\n");
    expect(text(sheet({ found: found(null) }))).toContain(
      "\nCouldn't read OpenClaw on this Mac. Press Try again.\n",
    );
  });

  it("runs each bot on its plain model name's agent; an unknown one on the agent signed in", () => {
    const both = ["claude", "codex"] as const;
    expect(runsOn("gpt-5.4", both)).toBe("codex");
    expect(runsOn("o3", both)).toBe("codex");
    expect(runsOn("claude-sonnet-4-6", ["codex", "claude"])).toBe("claude");
    expect(runsOn("opus", ["codex", "claude"])).toBe("claude");
    expect(runsOn("gemini-2.5-pro", ["codex", "claude"])).toBe("codex");
    expect(runsOn("gemini-2.5-pro", both)).toBe("claude");
  });

  it("says why a source is in the way, when the engine says", () => {
    const home = (why: "folder" | "settings"): Found => ({
      status: "ready",
      homes: [{ id: HOME, product: "openclaw", name: ".openclaw", bots: null, why }],
    });
    expect(text(sheet({ found: home("folder") }))).toContain(
      "\nYour user can't open OpenClaw's folder on this Mac. Fix its owner or permissions, then press Try again.\nTry again\n",
    );
    expect(text(sheet({ found: home("settings"), where: "homelab" }))).toContain(
      "\nOpenClaw's settings file on homelab couldn't be read. Check that OpenClaw starts there, then press Try again.\nTry again\n",
    );
  });

  it("a chat from a newer OpenClaw is its own group, with Check for updates", () => {
    const { groups, total } = leftGroups(
      { messagePictures: 2, storesFromNewer: 1, unreadableStores: 3 },
      "openclaw",
    );
    expect(groups.map((group) => [group.title, group.count])).toEqual([
      ["Pictures and files inside messages", 2],
      ["A chat from a newer OpenClaw", 1],
      ["Couldn't be read", 3],
    ]);
    expect(total).toBe(6);
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: [{ ...OTTO, agent: "codex" }],
      current: null,
      stopped: false,
      result: {
        id: "i1",
        status: "done",
        bots: [
          {
            source: OTTO.source,
            botId: "otto",
            came: {},
            left: { storesFromNewer: 1 },
            paused: 0,
          },
        ],
      },
      undoing: false,
    };
    expect(text(sheet({ run, left: true, updates: true }))).toContain(
      "\nA chat from a newer OpenClaw\nUpdate Clawtrate, then bring over what's new.\nCheck for updates\n",
    );
  });

  it("offers Undo for the chats a run added to a bot already here, and says what went and stayed", () => {
    const filled = (added?: number): BringRun => ({
      home: HOME,
      product: "openclaw",
      bots: [{ ...preview("Otto"), before: true, agent: "claude" }],
      current: null,
      stopped: false,
      result: {
        id: "i1",
        status: "done",
        bots: [
          {
            source: preview("Otto").source,
            botId: "otto",
            came: { chats: 2 },
            left: {},
            paused: 0,
            ...(added === undefined ? {} : { added }),
          },
        ],
      },
      undoing: false,
    });
    expect(text(sheet({ run: filled(2) }))).toContain("\nUndo\n");
    // A run recorded before the engine kept its chats: nothing of it to undo.
    expect(text(sheet({ run: filled() }))).not.toContain("\nUndo\n");
    expect(text(sheet({ run: { ...filled(2), undone: { removed: 0, total: 0 } } }))).toContain(
      "\nUndo didn't finish. Press Undo to try again.\n",
    );
    expect(BRING_WORDS.removed(0, 2, 0, 0, "openclaw")).toBe(
      "Removed the 2 chats brought over. Nothing changed in OpenClaw.",
    );
    expect(BRING_WORDS.removed(4, 1, 2, 0, "openclaw")).toBe(
      "Removed the 4 bots and 1 chat brought over. Kept 2 chats that have new messages. Nothing changed in OpenClaw.",
    );
    expect(BRING_WORDS.removed(0, 0, 1, 1, "hermes")).toBe(
      "Kept 1 chat that has new messages. Kept 1 chat that changed after it was brought over. Nothing changed in Hermes.",
    );
    expect(BRING_WORDS.removed(1, 0, 0, 2, "openclaw")).toBe(
      "Removed the 1 bot brought over. Kept 2 chats that changed after they were brought over. Nothing changed in OpenClaw.",
    );
  });

  it("an Undo that stopped says how many bots went on the landed panel, never that all did", () => {
    const landed = (undone?: { removed: number; total: number }): BringRun => ({
      home: HOME,
      product: "openclaw",
      bots: [
        { ...preview("Otto"), agent: "claude" },
        { ...preview("Wren"), agent: "claude" },
      ],
      current: null,
      stopped: false,
      result: {
        id: "i1",
        status: "done",
        bots: ["Otto", "Wren"].map((name) => ({
          source: preview(name).source,
          botId: name.toLowerCase(),
          came: {},
          left: {},
          paused: 0,
        })),
      },
      undoing: false,
      ...(undone ? { undone } : {}),
    });
    expect(text(sheet({ run: landed({ removed: 1, total: 2 }) }))).toContain(
      "\nUndo stopped after removing 1 of 2 bots. Press Undo to remove the rest.\n",
    );
    expect(text(sheet({ run: landed({ removed: 0, total: 2 }) }))).toContain(
      "\nUndo didn't finish, and no bots were removed. Press Undo to try again.\n",
    );
    for (const run of [landed({ removed: 1, total: 2 }), landed()])
      expect(text(sheet({ run }))).not.toContain("Removed the");
    expect(sheet({ run: landed() })).not.toContain("bring-undo-stopped");
  });

  it("a removal the engine never confirmed is said by the bot's name, or for all of them, and an unconfirmed start offers no Undo", () => {
    const run = (more: Partial<BringRun>): BringRun => ({
      home: HOME,
      product: "openclaw",
      bots: [
        { ...preview("Otto"), agent: "claude" },
        { ...preview("Wren"), agent: "claude" },
      ],
      current: null,
      stopped: false,
      result: {
        id: "i1",
        status: "done",
        bots: ["Otto", "Wren"].map((name) => ({
          source: preview(name).source,
          botId: name.toLowerCase(),
          came: {},
          left: {},
          paused: 0,
        })),
      },
      undoing: false,
      ...more,
    });
    const one = run({ unsure: [preview("Otto").source], undone: { removed: 0, total: 2 } });
    expect(text(sheet({ run: one }))).toContain(
      "\nWe couldn't confirm whether Otto was removed. Check the bot list before trying Undo again.\n",
    );
    expect(text(sheet({ run: one }))).not.toContain("Undo stopped after");
    const both = run({ unsure: ["Otto", "Wren"].map((name) => preview(name).source) });
    expect(text(sheet({ run: both }))).toContain(
      "\nWe couldn't confirm which bots were removed. Check the bot list before trying Undo again.\n",
    );
    // Otto was here before, and only the chats brought to it were being removed.
    const chats = run({
      bots: [
        { ...preview("Otto"), agent: "claude", before: true },
        { ...preview("Wren"), agent: "claude" },
      ],
      unsure: [preview("Otto").source],
    });
    expect(text(sheet({ run: chats }))).toContain("\nOtto\nChat removal unconfirmed\n");
    expect(text(sheet({ run: chats }))).toContain(
      "\nWe couldn't confirm whether the chats brought over to Otto were removed. Check Otto before trying Undo again.\n",
    );
    expect(text(sheet({ run: { ...chats, unsure: both.unsure ?? [] } }))).toContain(
      "\nWe couldn't confirm which bots and chats were removed. Check the bot list before trying Undo again.\n",
    );
    expect(text(sheet({ run: run({}) }))).toContain("\nUndo\n");
    expect(text(sheet({ run: run({ unconfirmed: true }) }))).not.toContain("\nUndo\n");
  });

  it("a Stop the engine didn't take says whether the import still runs, and Stop can be pressed again", () => {
    const running = (stopNote: "running" | "unsure"): BringRun => ({
      home: HOME,
      product: "openclaw",
      bots: [{ ...preview("Otto"), agent: "claude" }],
      current: "i1",
      stopped: false,
      undoing: false,
      stopNote,
    });
    expect(text(sheet({ run: running("running") }))).toContain(
      "\nThe import is still running. Try Stop again.\n",
    );
    expect(text(sheet({ run: running("unsure") }))).toContain(
      "\nWe couldn't confirm whether the import stopped.\n",
    );
    expect(sheet({ run: running("running") })).not.toMatch(/<button[^>]*disabled[^>]*>Stop</);
  });

  it("a run whose end couldn't be read says so where it runs, with Check again and Stop, and no Undo", () => {
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: [{ ...preview("Otto"), agent: "claude" }],
      current: null,
      stopped: false,
      undoing: false,
      unsettled: "i1",
    };
    const shown = text(sheet({ run, where: "homelab" }));
    expect(shown).toContain("\nWe couldn't check whether the import finished on homelab.\n");
    expect(shown).toContain("\nCheck again\n");
    expect(shown).toContain("\nStop\n");
    expect(shown).not.toContain("\nUndo\n");
    const notice = text(
      renderToStaticMarkup(
        createElement(BringNotice, {
          run,
          onShow: () => {},
          onRetry: () => {},
          onClose: () => {},
          where: "homelab",
        }),
      ),
    );
    expect(notice).toContain("We couldn't check whether the import finished on homelab.");
    expect(notice).toContain("Check again");
    expect(notice).not.toContain("Try again");
  });

  it("an import whose end isn't known is titled Import status: its unconfirmed rows by name alone, no Next, no carrying on", () => {
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: [
        { ...preview("Otto"), agent: "claude" },
        { ...preview("Wren"), agent: "codex" },
      ],
      current: null,
      stopped: false,
      undoing: false,
      unsettled: "i1",
    };
    const shown = text(sheet({ run }));
    expect(shown).toContain("\nImport status\n");
    expect(shown).toContain("\nOtto\n");
    expect(shown).not.toContain("\nHere\n");
    expect(shown).toContain("\nWren\n");
    expect(shown).not.toMatch(/\bNext\b|carries on|bots are here|\bUndo\b|Try again/);
    expect(shown).toContain("\nCheck again\n");
    expect(shown).toContain("\nStop\n");
  });

  it("an unconfirmed start says so in the open sheet at once, with no bots claimed or actions offered", () => {
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: [
        { ...preview("Otto"), agent: "claude" },
        { ...preview("Wren"), agent: "codex" },
      ],
      current: null,
      stopped: false,
      undoing: false,
      unconfirmed: true,
    };
    const html = sheet({ run });
    const shown = text(html);
    expect(shown).toContain("\nImport status\n");
    expect(shown).toContain(
      "\nWe couldn't confirm whether the import started on this Mac. It may still be running.\n",
    );
    expect(shown).not.toContain("\nOtto\n");
    expect(shown).not.toMatch(
      /bots are here|\bUndo\b|Try again|Check again|\bStop\b|\bOpen\b|\bDone\b/,
    );
  });

  it("an Undo that stopped hides what went, says an unsure bot by name alone, and lets only a bot still listed be opened", () => {
    const names = ["Otto", "Wren", "Pip", "Ivy"];
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: names.map((name) => ({ ...preview(name), agent: "claude" as const })),
      current: null,
      stopped: false,
      result: {
        id: "i1",
        status: "done",
        bots: names.map((name) => ({
          source: preview(name).source,
          botId: name.toLowerCase(),
          came: { schedules: name === "Pip" || name === "Ivy" ? 0 : 2 },
          left: name === "Otto" ? { skillSecretFiles: 3 } : {},
          paused: name === "Pip" || name === "Ivy" ? 0 : 2,
        })),
      },
      undoing: false,
      went: [preview("Otto").source],
      unsure: [preview("Wren").source],
      undone: { removed: 1, total: 4 },
    };
    const listed = [{ id: "pip", name: "Pip" } as Bot];
    const shown = text(sheet({ run, bots: listed }));
    expect(shown).toContain("\nUndo stopped\n");
    expect(shown).not.toMatch(/bots are here|\bOtto\b|Routines are paused|stayed behind/);
    expect(shown).toContain("\nWren\nRemoval unconfirmed\n");
    expect(shown.match(/\bOpen\b/g)).toHaveLength(1);
    expect(shown).toContain("\nPip\n");
    // Not in the bot list: not shown as here, and nothing of it counted, until the list has it.
    expect(shown).not.toContain("\nIvy\n");
    expect(shown).toContain("\nUndo\n");
    // While another Undo runs: Undoing…, on the sheet and its notice, with no Open.
    const undoing = { ...run, undoing: true };
    const during = text(sheet({ run: undoing, bots: listed }));
    expect(during).toContain("\nUndoing…\n");
    expect(during).not.toMatch(/bots are here|\bOpen\b|Undo stopped/);
    expect(noticeOf(undoing)?.text).toBe("Undoing…");
    // What stayed behind, in its drill-down too, counts only the bots still listed.
    const both = [...listed, { id: "ivy", name: "Ivy" } as Bot];
    const detail = sheet({
      run: {
        ...run,
        result: {
          ...run.result!,
          bots: run.result!.bots.map((bot) =>
            bot.botId === "pip"
              ? { ...bot, left: { workspacesNotFound: 2 } }
              : bot.botId === "ivy"
                ? { ...bot, left: { linkedFiles: 4 } }
                : bot,
          ),
        },
      },
      bots: both,
      left: true,
    });
    const counts = [...detail.matchAll(/class="bring-num">(\d+)</g)].map((m) => Number(m[1]));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(6);
    // Its notice, the sheet closed, says the same, with no total of what is here.
    expect(noticeOf(run)?.text).toBe(
      "We couldn't confirm whether Wren was removed. Check the bot list before trying Undo again.",
    );
  });

  it("F-782: a start that wasn't confirmed has its own notice, with only what it can do now", () => {
    const notice = (state: "unknown" | "preventable" | "refused" | "settled", canRetry = false) =>
      renderToStaticMarkup(
        createElement(BringNotice, {
          run: null,
          onShow: () => {},
          onRetry: () => {},
          onClose: () => {},
          where: "homelab",
          starts: {
            starts: [{ press: 1, state, canRetry }],
            prevent: async () => {},
            closeStart: () => {},
            retryStart: () => {},
          },
        }),
      );
    const unsure =
      "We couldn't confirm whether the import started on homelab. It may still be running.";
    // Nothing known yet: its words and Close only.
    expect(text(notice("unknown"))).toContain(unsure);
    expect(text(notice("unknown"))).not.toMatch(/Try again|Prevent a late start/);
    expect(notice("unknown")).toContain('aria-label="Close"');
    // No start yet, read on this connection: the same words, and Prevent a late start.
    expect(text(notice("preventable"))).toContain(unsure);
    expect(text(notice("preventable"))).toContain("Prevent a late start");
    expect(text(notice("preventable"))).not.toContain("Prevent a late start…");
    expect(text(notice("preventable"))).not.toContain("Try again");
    // Known: its own words, Try again only for the bringing over still held.
    expect(text(notice("refused"))).toContain("This import didn't start on homelab.");
    expect(text(notice("settled"))).toContain(
      "This import didn't start on homelab and won't start later.",
    );
    expect(text(notice("refused"))).not.toContain("Try again");
    expect(text(notice("refused", true))).toContain("Try again");
    expect(text(notice("settled", true))).toContain("Try again");
    expect(text(notice("settled", true))).not.toContain("Prevent a late start");
  });

  it("Choose folder only where the app can choose one: under the sources, and on an empty OpenClaw", () => {
    const row =
      "\nA folder Clawtrate didn't find\nOpenClaw or Hermes kept somewhere unusual, or copied from another computer.\nChoose folder\n";
    expect(text(sheet({ folder: true }))).toContain(row);
    expect(text(sheet({}))).not.toContain("Choose folder");
    const empty = text(firstRun({ found: found([]), folder: true }));
    expect(empty).toContain("\nNo bots found in OpenClaw on this Mac.\nChoose folder\n");
    expect(text(firstRun({ found: found([]) }))).not.toContain("No bots found");
  });

  it("a source in the way is a grey sentence and its button", () => {
    const home = (why?: "folder" | "settings"): Found => ({
      status: "ready",
      homes: [
        { id: HOME, product: "openclaw", name: ".openclaw", bots: null, ...(why ? { why } : {}) },
      ],
    });
    // Whether the button goes under a long one on a phone is measured in the page (visual tests).
    for (const why of [undefined, "folder", "settings"] as const) {
      expect(sheet({ found: home(why) })).not.toContain("bring-warn");
      expect(text(sheet({ found: home(why) }))).toContain("\nTry again\n");
    }
  });

  it("on a machine, the folder's path is typed: one sentence, a field named for the machine and Look in folder, no Choose folder", () => {
    const html = sheet({ typed: true, where: "homelab", folderNote: "refused" });
    expect(text(html)).toContain(
      "\nA folder Clawtrate didn't find\nType the full path of an OpenClaw or Hermes folder kept somewhere unusual on homelab.\n",
    );
    expect(html).toMatch(/<input type="text" aria-label="Folder path on homelab"/);
    expect(html).toMatch(/<button type="submit"[^>]* disabled="">Look in folder<\/button>/);
    // An answer is for the path it was given: with nothing typed here, none is under the field.
    expect(html).not.toContain("bring-folder-note");
    expect(text(html)).not.toContain("Choose folder");
  });

  it("a refused folder says so in grey under Choose folder, the same for every refusal", () => {
    const html = sheet({ folder: true, folderNote: "refused" });
    const note = /<p class="([^"]*)" data-testid="bring-folder-note">([^<]*)</.exec(html);
    expect(note?.[1]).toBe("fr-line bring-folder-note");
    expect(note?.[2]?.replaceAll("&#x27;", "'")).toBe(
      "That folder can't be used. Choose an OpenClaw or Hermes folder your user owns.",
    );
    expect(text(html)).toContain("\nChoose folder\n");
  });

  it("a folder through a link says a linked folder can't be used, and to give the one it points to", () => {
    const note = (note: "link" | "missing", typed: boolean) =>
      text(renderToStaticMarkup(createElement(FolderNote, { note, typed }))).trim();
    expect(note("link", true)).toBe("A linked folder can't be used. Type the folder it points to.");
    expect(note("link", false)).toBe(
      "A linked folder can't be used. Choose the folder it points to.",
    );
    expect(note("missing", true)).toBe("There's no folder at that path.");
  });

  it("#2112: a folder chosen on Windows says it isn't available there yet, never to try again", () => {
    const note = (typed: boolean) =>
      text(renderToStaticMarkup(createElement(FolderNote, { note: "windows", typed }))).trim();
    expect(note(false)).toBe(
      "Bringing bots over from a folder you choose isn't available on Windows yet.",
    );
    // Typed for a machine, which runs macOS or Linux, such a path is no folder there.
    expect(note(true)).toBe("That folder isn't an OpenClaw or Hermes folder your user owns.");
  });

  it("a folder with no bots says so in grey, and Choose folder stays", () => {
    const html = sheet({ folder: true, folderNote: "empty" });
    const note = /<p class="([^"]*)" data-testid="bring-folder-note">([^<]*)</.exec(html);
    expect(note?.[1]).toBe("fr-line bring-folder-note");
    expect(note?.[2]).toBe("No OpenClaw or Hermes bots in that folder.");
    expect(html).toMatch(/<button[^>]*>Choose folder<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Choose folder/);
    expect(sheet({ folder: true })).not.toContain("bring-folder-note");
  });

  it("a paused routine names where it came from", () => {
    expect(BRING_WORDS.routinePaused("hermes")).toBe(
      "Paused when it came over. Turn it on once it's off in Hermes.",
    );
    expect(BRING_WORDS.routinePaused("openclaw")).toBe(
      "Paused when it came over. Turn it on once it's off in OpenClaw.",
    );
  });
});

describe("a bot's creature", () => {
  const bot: Bot = {
    id: "otto-2",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const run = (left: Record<string, number> = {}): BringRun => ({
    home: HOME,
    product: "openclaw",
    bots: [{ ...OTTO, agent: "codex" }],
    current: null,
    stopped: false,
    result: {
      id: "i1",
      status: "done",
      bots: [
        {
          source: OTTO.source,
          botId: bot.id,
          came: { chats: 112 },
          left,
          paused: 0,
        },
      ],
    },
    undoing: false,
  });
  /** The creature drawn, by its family and colour: none other is drawn in the sheet. */
  const drawn = (html: string) => {
    const choice = defaultAvatar("otto");
    return (
      html.includes(`data-family="${choice.family}"`) && html.includes(AVATAR_COLORS[choice.color])
    );
  };

  it("is the one the earlier app drew for its id, listed and sent with it", () => {
    // Its id there, not its source or the id it gets here.
    expect(
      choiceFromPicture(creatureOf("openclaw:openclaw-0123456789abcdef:clawtrate-main-bot")),
    ).toEqual(defaultAvatar("clawtrate-main-bot"));
    expect(defaultAvatar("otto")).not.toEqual(defaultAvatar(bot.id));
    expect(drawn(sheet({ choose: true, found: found([OTTO]) }))).toBe(true);
  });

  it("stays on a bot that is here until its own picture is read, which draws the same", () => {
    expect(drawn(sheet({ bots: [bot], run: run() }))).toBe(true);
    const picture = creatureOf(OTTO.source) as string;
    expect(drawn(sheet({ bots: [{ ...bot, avatarUrl: picture }], run: run() }))).toBe(true);
  });
});

describe("routines that can't run here yet", () => {
  const sheetWith = (left: Record<string, number>) =>
    text(
      sheet({
        left: true,
        run: {
          home: HOME,
          product: "openclaw",
          bots: [{ ...OTTO, agent: "codex" }],
          current: null,
          stopped: false,
          undoing: false,
          result: {
            id: "i1",
            status: "done",
            bots: [{ source: OTTO.source, botId: "otto", came: {}, left, paused: 0 }],
          },
        },
      }),
    );

  it('is one row with its line and count, before "Couldn\'t be read"', () => {
    expect(
      leftGroups({ scheduleKinds: 2, unreadableChats: 1 }, "openclaw").groups.map((g) => g.title),
    ).toEqual(["Routines that can't run here yet", "Couldn't be read"]);
    expect(sheetWith({ scheduleKinds: 2 })).toContain(
      "\nRoutines that can't run here yet\nClawtrate can't run their schedule yet. They stay in OpenClaw.\n2\n",
    );
    const one = sheetWith({ scheduleKinds: 1 });
    expect(one).toContain(
      "\nRoutines that can't run here yet\nClawtrate can't run its schedule yet. It stays in OpenClaw.\n1\n",
    );
    // A routine kind left behind never reads "Couldn't be read".
    expect(one).not.toContain("Couldn't be read");
  });
});

describe("bots on an agent this version can't run", () => {
  const NOT_RUN = { ...preview("Wren"), agent: "codex" as const };
  /** A run with Otto here and the bots of `notRun` not brought over: their `botId` is null. */
  const runWith = (notRun: number, more: Partial<BringRun> = {}, left = {}): BringRun => {
    const others = Array.from({ length: notRun }, (_, at) => ({
      ...NOT_RUN,
      source: `${NOT_RUN.source}-${at}`,
      name: `Wren ${at}`,
    }));
    return {
      home: HOME,
      product: "openclaw",
      bots: [{ ...OTTO, agent: "codex" }, ...others],
      current: null,
      stopped: false,
      undoing: false,
      result: {
        id: "i1",
        status: "done",
        bots: [
          { source: OTTO.source, botId: "otto", came: { chats: 2 }, left, paused: 0 },
          ...others.map((bot) => ({
            source: bot.source,
            botId: null,
            came: {},
            left: { botNotOffered: 1 },
            paused: 0,
          })),
        ],
      },
      ...more,
    };
  };

  it("is its own row for one bot, in the words for one", () => {
    const { groups, total } = leftGroups({ botNotOffered: 1 }, "openclaw");
    expect(groups).toEqual([
      {
        title: "A bot that uses an unsupported agent",
        line: "This version of Clawtrate can't run its agent. Nothing changed for this bot.",
        count: 1,
        has: expect.any(Function),
      },
    ]);
    expect(total).toBe(1);
    expect(text(sheet({ left: true, run: runWith(1) }))).toContain(
      "\nA bot that uses an unsupported agent\nThis version of Clawtrate can't run its agent. Nothing changed for this bot.\n1\n",
    );
  });

  it("is its own row for several, in the words for several", () => {
    expect(text(sheet({ left: true, run: runWith(3) }))).toContain(
      "\nBots that use an unsupported agent\nThis version of Clawtrate can't run their agent. Nothing changed for these bots.\n3\n",
    );
  });

  it("is counted apart from other reasons, which keep their own rows and counts", () => {
    const { groups, total } = leftGroups(
      { botNotOffered: 2, unreadableChats: 1, scheduleKinds: 1, messagePictures: 4 },
      "openclaw",
    );
    expect(groups.map((group) => [group.title, group.count])).toEqual([
      ["Pictures and files inside messages", 4],
      ["Bots that use an unsupported agent", 2],
      ["Routines that can't run here yet", 1],
      ["Couldn't be read", 1],
    ]);
    expect(total).toBe(8);
    // Two unsupported bots and one unreadable chat: two rows, 2 and 1, never one row of 3.
    expect(
      leftGroups({ botNotOffered: 2, unreadableChats: 1 }, "openclaw").groups.map((group) => [
        group.title,
        group.count,
      ]),
    ).toEqual([
      ["Bots that use an unsupported agent", 2],
      ["Couldn't be read", 1],
    ]);
  });

  it("lists such a bot as nowhere here, with no Open, while the rest came", () => {
    const shown = text(sheet({ run: runWith(1) }));
    expect(shown).toContain("\n1 bot is here\n");
    expect(shown).toContain("\n1 thing stayed behind\n");
    expect(shown).not.toContain("Wren 0");
  });

  it("is said by an older engine's results not at all, and nothing else changes", () => {
    expect(
      leftGroups({ unreadableChats: 1 }, "openclaw").groups.map((group) => group.title),
    ).toEqual(["Couldn't be read"]);
  });

  it("feeds nothing after an Undo: only the bots still listed are counted", () => {
    const after = runWith(2, { went: [], unsure: [], undone: { removed: 0, total: 1 } });
    const listed = [{ id: "otto", name: "Otto" } as Bot];
    expect(text(sheet({ run: after, bots: listed }))).not.toContain("stayed behind");
    expect(text(sheet({ run: after, bots: listed, left: true }))).not.toContain(
      "unsupported agent",
    );
  });
});

describe("#2112: a bot whose folder is missing or can't be confirmed", () => {
  const MISSING_OPENCLAW =
    "The bot's chats are still in OpenClaw. Put the bot's own folder back, then bring it over again.";
  const doubt =
    "Clawtrate can't tell whether the folder is this bot's, because its settings file (bot.json) can't be read, or is damaged or missing.";
  const backup =
    "The bot's chats are still in OpenClaw. Check that Clawtrate can open the folder. If it is this bot's folder and the file is damaged or missing, put back only that file from a backup. Then bring the bot over again.";

  it.each([
    [{ botMissing: 1 }, "A bot's folder is missing", MISSING_OPENCLAW],
    [
      { botReplaced: 1 },
      "A bot's folder is missing",
      `Nothing was changed in the folder that's there now. ${MISSING_OPENCLAW}`,
    ],
    // Stopped part way: the folder can be the one that some of it came to.
    [
      { folderReplaced: 1 },
      "A bot's folder is missing",
      `Nothing more was changed in the folder that's there now. ${MISSING_OPENCLAW}`,
    ],
    [
      { botReplaced: 2, folderReplaced: 1 },
      "Folders of some bots are missing",
      "Nothing more was changed in any folder that's there now. The bots' chats are still in OpenClaw. Put each bot's own folder back, then bring them over again.",
    ],
    [
      { botUnconfirmed: 1 },
      "A bot's folder can't be confirmed",
      `${doubt} Nothing was changed in it. ${backup}`,
    ],
    // Stopped part way, when some of it had come.
    [
      { folderUnconfirmed: 1 },
      "A bot's folder can't be confirmed",
      `${doubt} Nothing more was changed in it. ${backup}`,
    ],
    [
      { botMissing: 1, botReplaced: 1 },
      "Folders of some bots are missing",
      "Nothing was changed in any folder that's there now. The bots' chats are still in OpenClaw. Put each bot's own folder back, then bring them over again.",
    ],
    [
      { botUnconfirmed: 2 },
      "Folders of some bots can't be confirmed",
      "Clawtrate can't tell whether the folders are these bots', because their settings files (bot.json) can't be read, or are damaged or missing. Nothing was changed in them. The bots' chats are still in OpenClaw. Check that Clawtrate can open the folders. If a folder is the bot's own and its file is damaged or missing, put back only that file from a backup. Then bring the bots over again.",
    ],
  ] as [Record<string, number>, string, string][])("says what helps: %j", (left, title, line) => {
    const { groups, total } = leftGroups({ ...left, unreadableChats: 1 }, "openclaw");
    expect(groups.map((group) => [group.title, group.count])).toEqual([
      [title, total - 1],
      ["Couldn't be read", 1],
    ]);
    expect(groups[0]!.line).toBe(line);
    const hermes = leftGroups(left, "hermes").groups[0]!.line;
    expect(hermes).toBe(line.replace("OpenClaw", "Hermes"));
  });

  it("names the bots, and one that got nothing isn't among the bots here", () => {
    const wren = { ...OTTO, source: "oc:wren", name: "Wren", agent: "codex" as const };
    const run: BringRun = {
      home: HOME,
      product: "openclaw",
      bots: [{ ...OTTO, agent: "codex" }, wren],
      current: null,
      stopped: false,
      undoing: false,
      result: {
        id: "i1",
        status: "done",
        bots: [
          { source: OTTO.source, botId: "otto", came: { files: 1 }, left: { folderReplaced: 1 } },
          { source: wren.source, botId: null, came: {}, left: { botMissing: 1 } },
        ],
      },
    };
    const here = text(sheet({ run }));
    expect(here).toContain("\n1 bot is here\n");
    expect(here).not.toContain("Wren");
    expect(text(sheet({ run, left: true }))).toContain(
      "\nFolders of some bots are missing\nOtto, Wren\nNothing more was changed in any folder",
    );
  });
});
