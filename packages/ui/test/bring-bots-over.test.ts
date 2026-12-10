// Bring your bots over: every bot ticked and one press; what each runs on; counts with zeros left
// out; routines paused by their reason; a source that can't be read; where the bots are found; and
// the line where a conversation brought over ends, which is no message.
import type { EngineAgent, ImportBotPreview } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClawtrateBridge } from "@clawtrate/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineLine } from "../src/EngineLine.tsx";
import { engineLineWords } from "../src/engine-lines.ts";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import { runsOn, type BringOver, type BringRun, type Found } from "../src/import/run.ts";
import { countsWords, leftGroups } from "../src/import/words.ts";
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
    { id: HOME, product: "openclaw", bots },
    ...(hermes
      ? [
          {
            id: "hermes-0123456789abcdef",
            product: "hermes" as const,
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
  undo: async () => {},
  clear: () => {},
};

function sheet(options: {
  found?: Found;
  agents?: EngineAgent[];
  where?: string;
  choose?: boolean;
  run?: BringRun;
}) {
  return renderToStaticMarkup(
    createElement(BringBotsOver, {
      found: options.found ?? found(FOUR),
      over: { ...idle, run: options.run ?? null },
      agents: options.agents ?? ONE,
      running: undefined,
      bots: [],
      where: options.where ?? "this computer",
      initial: options.choose ? { at: "choose", home: HOME } : { at: "sources" },
      onAgain: () => {},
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
    expect(one).not.toContain("<select");
    expect(one.match(/class="bring-word">Codex</g)).toHaveLength(4);
    const two = sheet({ choose: true, agents: BOTH });
    expect(two.match(/<select/g)).toHaveLength(4);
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
      "\nOpenClaw\nIt wasn't closed cleanly. Open OpenClaw, close it once, then try again.\nTry again\n",
    );
    expect(rows[0]!.match(/<button/g)).toHaveLength(1);
    expect(text(rows[1]!)).toContain("\nHermes\n2 bots on this computer\nBring over\n");
  });

  it("names the machine its engine is on", () => {
    expect(text(sheet({}))).toContain("\n4 bots on this computer\n");
    expect(text(sheet({ where: "devbox1" }))).toContain("\n4 bots on devbox1\n");
  });
});

describe("what came over", () => {
  const run = (paused: number, schedules: number): BringRun => ({
    home: HOME,
    product: "openclaw",
    bots: [{ ...OTTO, agent: "codex" }],
    queue: [],
    imports: ["i1"],
    current: null,
    stopped: false,
    results: [
      {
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
    ],
    undone: false,
  });

  it("says routines are paused from their reason, never from their words", () => {
    const html = text(sheet({ run: run(3, 3) }));
    expect(html).toContain("\n1 bot is here\n");
    expect(html).toContain("\n112 chats · 3 routines, paused · 5 skills\n");
    expect(html).toContain(
      "\nRoutines and check-ins are paused so nothing runs twice. Turn them on here once they're off in OpenClaw.\n",
    );
    expect(html).toContain("\nUndo\n");
    const none = text(sheet({ run: run(0, 3) }));
    expect(none).toContain("\n112 chats · 3 routines · 5 skills\n");
    expect(none).not.toContain("are paused so nothing runs twice");
  });

  it("counts what stayed behind in plain groups, a person's own changes left out", () => {
    expect(text(sheet({ run: run(3, 3) }))).toContain("\n45 things stayed behind\n");
    expect(leftGroups({ messagePictures: 38, skillSecretFiles: 6, mystery: 1 }).groups).toEqual([
      expect.objectContaining({ title: "Sign-ins and keys", count: 6 }),
      expect.objectContaining({ title: "Pictures and files inside messages", count: 38 }),
      expect.objectContaining({ title: "Could not be read", count: 1 }),
    ]);
    // The engine's names for these (#2248): a made-up `left` until it is merged.
    const engineLeft = {
      messagesNotReadYet: 3,
      chatsCutShort: 1,
      skillsIncomplete: 1,
      eventsOverLimit: 7,
      workspacesNotFound: 2,
    };
    expect(leftGroups(engineLeft).groups).toEqual([
      expect.objectContaining({ title: "Messages not read this time", count: 4 }),
      expect.objectContaining({ title: "Skills not finished copying", count: 1 }),
      expect.objectContaining({ title: "The oldest messages of very long chats", count: 7 }),
      expect.objectContaining({ title: "Files not found", count: 2 }),
    ]);
  });
});

describe("where a conversation brought over ends", () => {
  const line = { kind: "fresh-start", product: "openclaw", at: Date.UTC(2026, 11, 7, 12) } as const;

  it("is a line drawn from its fields, with nothing to press", () => {
    const html = renderToStaticMarkup(createElement(EngineLine, { line, bot: "Otto" }));
    expect(text(html)).toMatch(
      /\nBrought over from OpenClaw on .+\nOtto starts fresh from here, with its memory\.\n/,
    );
    expect(html).not.toContain("<button");
    expect(engineLineWords(line, "Otto")?.before).toMatch(/^Brought over from OpenClaw on /);
  });
});

describe("the first run's block", () => {
  const page = (options: { found: Found; machine?: boolean; ready?: boolean }) =>
    text(
      renderToStaticMarkup(
        createElement(
          BridgeProvider,
          { bridge },
          createElement(FirstRun, {
            agents: options.ready === false ? [agent("codex", "not-found")] : ONE,
            accounts: [],
            computer: options.machine ? "devbox1" : "this Mac",
            machine: options.machine ? { lingerCommand: null } : null,
            found: options.found,
            onStart: () => {},
            onClose: () => {},
          }),
        ),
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

  it("on a machine's ready page, names it; Start becomes Make a new bot", () => {
    const html = page({ found: found(FOUR), machine: true });
    expect(html).toContain("\nFound 4 in OpenClaw on devbox1\n");
    expect(html).toContain("\nMake a new bot\n");
    expect(html).not.toContain("\nStart\n");
    const none = page({ found: found([]), machine: true });
    expect(none).toContain("\nNo bots found in OpenClaw on devbox1.\n");
    expect(none).toContain("\nStart\n");
  });
});
