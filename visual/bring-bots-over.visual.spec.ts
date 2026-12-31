// Bring your bots over, against approved baselines, dark and light, at 1440 and at phone width: the
// first run's block (panel 1) and a machine's ready page, the sources (2) and one that can't be read
// (8), choosing (3) and again later (9), bringing over (4), what came (5) and what stayed behind
// (6), and the line where a conversation brought over ends (10). The engine's answers are the
// test's, as its client would give them; every bot and name is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type {
  ClawtrateState,
  EngineAgent,
  EngineImport,
  ImportBotPreview,
  ImportResult,
} from "../packages/core/src/index.ts";
import {
  ENGINE_CHOSEN_LINK,
  ENGINE_CHOSEN_MISSING,
  ENGINE_CHOSEN_REFUSED,
  LOOK_WAIT_MS,
} from "../packages/ui/src/import/run.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settingsPage,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import { OPEN, TASK, onEngine, reconnect, type Fixture } from "./link-chips-helpers.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
const OC = "openclaw-0123456789abcdef";
const HERMES = "hermes-0123456789abcdef";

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
const AGENTS = [agent("claude", "ready"), agent("codex", "not-found")];

const bot = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `openclaw:home:${name.toLowerCase()}`,
  name,
  skills: 0,
  schedules: 0,
  chats: 0,
  left: {},
  before: false,
  ...more,
});
const FOUR = [
  bot("Otto", { chats: 112, schedules: 3, skills: 5 }),
  bot("Juniper", { chats: 48, schedules: 1, skills: 2 }),
  bot("Marlow", { chats: 9 }),
  bot("Pip", { schedules: 2, skills: 1 }),
];
const AGAIN = [
  bot("Otto", { before: true, new: { files: 0, skills: 0, chats: 6, schedules: 0 } }),
  bot("Juniper", { before: true, new: { files: 0, skills: 0, chats: 0, schedules: 0 } }),
  bot("Wren", { chats: 3, skills: 1 }),
];
const HERMES_BOTS = [bot("Fennel", { chats: 4 }), bot("Ivy", { chats: 2 })];

const RUNNING: EngineImport = {
  id: "i1",
  product: "openclaw",
  bots: { done: 1, total: 4 },
  chats: { done: 112 + 31, total: 169 },
  messages: { done: 2300 },
};
const DONE: ImportResult = {
  id: "i1",
  status: "done",
  bots: [
    {
      source: FOUR[0]!.source,
      botId: "otto",
      made: true,
      came: { chats: 112, schedules: 3, skills: 5 },
      left: { skillSecretFiles: 4, messagePictures: 30, messagesNotReadYet: 4 },
      paused: 3,
    },
    {
      source: FOUR[1]!.source,
      botId: "juniper",
      made: true,
      came: { chats: 48, schedules: 1, skills: 2 },
      left: { skillSecretFiles: 2, messagePictures: 8, eventsOverLimit: 120 },
      paused: 1,
    },
    {
      source: FOUR[2]!.source,
      botId: "marlow",
      made: true,
      came: { chats: 9 },
      left: { linkedFiles: 3, skillsIncomplete: 1 },
      paused: 0,
    },
    {
      source: FOUR[3]!.source,
      botId: "pip",
      made: true,
      came: { schedules: 2, skills: 1 },
      left: { workspacesNotFound: 2 },
      paused: 2,
    },
  ],
};

/** Stopped with one bot whole, the second begun and the rest never reached. */
const PARTWAY: ImportResult = {
  id: "i1",
  status: "stopped",
  leavesRemoved: true,
  bots: [
    DONE.bots[0]!,
    {
      source: FOUR[1]!.source,
      botId: "juniper",
      made: true,
      came: { chats: 31, schedules: 1 },
      left: {},
      paused: 1,
      unfinished: true,
    },
    ...[FOUR[2]!, FOUR[3]!].map(({ source }) => ({
      source,
      botId: null,
      came: {},
      left: {},
      paused: 0,
      unfinished: true as const,
    })),
  ],
};
/** PARTWAY from an older engine, which leaves out the bots it never reached. */
const PARTWAY_OLDER: ImportResult = { ...PARTWAY, bots: PARTWAY.bots.slice(0, 2) };
/** What Finish brought after PARTWAY: messages for the bot already here, and the other two. */
const FINISHED: ImportResult = {
  id: "i2",
  status: "done",
  bots: [
    {
      source: FOUR[1]!.source,
      botId: "juniper",
      added: 17,
      came: { chats: 17, messages: 240, skills: 2 },
      left: {},
      paused: 1,
    },
    {
      source: FOUR[2]!.source,
      botId: "marlow",
      made: true,
      came: { chats: 9 },
      left: {},
      paused: 0,
    },
    {
      source: FOUR[3]!.source,
      botId: "pip",
      made: true,
      came: { schedules: 2, skills: 1 },
      left: {},
      paused: 2,
    },
  ],
};
/** The same source read again after PARTWAY. */
const LEFT_TO_BRING = [
  bot("Otto", { before: true, new: { files: 0, skills: 0, chats: 0, schedules: 0 } }),
  bot("Juniper", {
    before: true,
    unfinished: true,
    new: { files: 0, skills: 2, chats: 17, schedules: 0 },
  }),
  FOUR[2]!,
  FOUR[3]!,
];

/** DONE as an engine gives it that lists each thing that stayed behind. */
const LISTED: ImportResult = {
  ...DONE,
  bots: DONE.bots.map((bot, at) => ({
    ...bot,
    // Otto's folder also held two ordinary files.
    left: at === 0 ? { ...bot.left, filesBeside: 2 } : bot.left,
    items: [
      [
        { code: "skillSecretFiles", where: "workspace/skills/brew/.env" },
        { code: "skillSecretFiles", where: "workspace/skills/brew/id_ed25519" },
        { code: "skillSecretFiles", where: "workspace/skills/mail/credentials.json" },
        { code: "skillSecretFiles", where: "workspace/skills/mail/token.json" },
        { code: "messagePictures", where: "Morning plans", count: 12 },
        { code: "messagePictures", where: "Garden notes", count: 18 },
        { code: "messagesNotReadYet", where: "Weekly review", count: 4 },
        { code: "filesBeside", where: "workspace/TOOLS.md" },
        { code: "filesBeside", where: "workspace/packing-list.csv" },
      ],
      [
        { code: "skillSecretFiles", where: "workspace-juniper/skills/calendar/.env" },
        { code: "skillSecretFiles", where: "workspace-juniper/skills/calendar/auth.json" },
        { code: "messagePictures", where: "Trip ideas", count: 8 },
        { code: "eventsOverLimit", where: "Reading list", count: 120 },
      ],
      [
        { code: "linkedFiles", where: "workspace-marlow/notes/shared.md" },
        { code: "linkedFiles", where: "workspace-marlow/drafts/outline.md" },
        { code: "linkedFiles", where: "workspace-marlow/MEMORY.md" },
        { code: "skillsIncomplete", where: "workspace-marlow/skills/sketch" },
      ],
      [
        { code: "workspacesNotFound", where: "/Volumes/Archive/pip" },
        { code: "workspacesNotFound", where: "/Volumes/Archive/pip-old" },
      ],
    ][at]!,
  })),
};

/** A computer's own name: its stop's sentence, under 64 characters, runs past two lines beside Try again. */
const NAMED = "Otto's Mac mini";

/** Whether a source's button sits under its sentence, not beside it. */
async function buttonUnder(row: Locator) {
  const line = (await row.locator(".fr-line").boundingBox())!;
  const button = (await row.getByRole("button").boundingBox())!;
  return button.y >= line.y + line.height - 1;
}

/**
 * The engine's answers to the screens' import calls, by type; changed again as the test goes;
 * `{ each: [...] }` answers one item a call.
 * "refused", "link" and "missing" reject as the desktop's IPC delivers the engine's refusal of each,
 * "failed" as a dropped link does, "hold" never answers, and "later" answers when `answerLater` is
 * called.
 */
async function answers(page: Page, given: Record<string, unknown>) {
  await page.evaluate(
    ({ given, refusals }) => {
      const host = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        importAnswers?: Record<string, unknown>;
        importSent?: unknown;
        later?: (answer: unknown) => void;
        chosenPaths?: string[];
      };
      if (host.importAnswers === undefined) {
        const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
        host.importAnswers = {};
        host.clawtrateFixture.invoke = (command) => {
          if (command.type === "importStart") host.importSent = command;
          const table = host.importAnswers!;
          // A chosen folder's own answer: "refused" as the engine refuses it.
          const path = (command as { path?: string }).path;
          const chosen = path !== undefined;
          if (chosen && command.type === "importHomes") (host.chosenPaths ??= []).push(path);
          const type = chosen ? `${command.type}:chosen` : command.type;
          if (!(type in table)) return invoke(command);
          // `{ each: [...] }` is answered one item a call, its last kept.
          const listed = table[type] as { each?: unknown[] } | unknown;
          const each = (listed as { each?: unknown[] } | null)?.each;
          const answer = Array.isArray(each) ? (each.length > 1 ? each.shift() : each[0]) : listed;
          const rejected = (answer: unknown) =>
            typeof answer === "string" && Object.hasOwn(refusals, answer)
              ? new Error(
                  `Error invoking remote method 'clawtrate:command': Error: ${refusals[answer as keyof typeof refusals]}`,
                )
              : answer === "failed"
                ? new Error(
                    "Error invoking remote method 'clawtrate:command': Error: socket hang up",
                  )
                : null;
          if (rejected(answer)) return Promise.reject(rejected(answer)!);
          if (answer === "hold") return new Promise(() => {});
          if (answer === "later")
            return new Promise((resolve, reject) => {
              host.later = (given) => (rejected(given) ? reject(rejected(given)!) : resolve(given));
            });
          if (type === "importPreview") {
            const by = answer as Record<string, unknown>;
            return Promise.resolve(by[(command as unknown as { home: string }).home]);
          }
          return Promise.resolve(answer);
        };
      }
      Object.assign(host.importAnswers, given);
    },
    {
      given,
      refusals: {
        refused: ENGINE_CHOSEN_REFUSED,
        link: ENGINE_CHOSEN_LINK,
        missing: ENGINE_CHOSEN_MISSING,
      },
    },
  );
}

/** Answers the import call held by "later". */
const answerLater = (page: Page, answer: unknown) =>
  page.evaluate(
    (answer) => (window as unknown as { later: (answer: unknown) => void }).later(answer),
    answer,
  );

/** The engine's running import as its shell carries it; null once it has ended. */
async function running(page: Page, value: EngineImport | null) {
  await page.evaluate((value) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const { engineImport: _ended, ...rest } = state;
      return value === null ? rest : { ...rest, engineImport: value };
    });
  }, value);
}

/** The bot list as the engine's shell carries it, holding these of the brought bots. */
async function listed(page: Page, names: string[]) {
  await page.evaluate((names) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: [
        ...state.bots,
        ...names.map((name) => ({ ...state.bots[0]!, id: name.toLowerCase(), name })),
      ],
    }));
  }, names);
}

/** The bot list with these bots too, each with its label. */
async function named(page: Page, bots: { id: string; name: string; theme: string | null }[]) {
  await page.evaluate((bots) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: [...state.bots, ...bots.map((bot) => ({ ...state.bots[0]!, ...bot }))],
    }));
  }, bots);
}

const OC_CLAWTRATE = "openclaw-1123456789abcdef";

const homes = (hermes: boolean, readable = true, two = false, why?: "folder" | "settings") => [
  { id: OC, product: "openclaw", name: ".openclaw", readable, ...(why ? { why } : {}) },
  ...(two
    ? [{ id: OC_CLAWTRATE, product: "openclaw", name: ".openclaw-clawtrate", readable: true }]
    : []),
  ...(hermes ? [{ id: HERMES, product: "hermes", name: ".hermes", readable: true }] : []),
];

/**
 * The engine owner's first run on this Mac, with `bots` found in OpenClaw (and two in Hermes);
 * `folder`: the app can choose a folder, as the desktop app can.
 */
async function firstRun(
  page: Page,
  theme: Theme,
  options: {
    bots?: ImportBotPreview[];
    routineWarning?: ImportResult["routineWarning"];
    hermes?: boolean;
    readable?: boolean;
    two?: boolean;
    why?: "folder" | "settings";
    folder?: boolean;
    /** The install connected to an OpenClaw gateway on this Mac. */
    gateway?: boolean;
    /** The engine's answer to the homes' read, in place of the homes above. */
    homes?: unknown;
    /** This computer's name, where the bots are found. */
    computer?: string;
  } = {},
) {
  await openFixture(page, FIRST, theme);
  await answers(page, {
    importHomes:
      options.homes ??
      homes(options.hermes ?? true, options.readable ?? true, options.two ?? false, options.why),
    importPreview: {
      [OC]: {
        product: "openclaw",
        bots: options.bots ?? FOUR,
        routineWarning: options.routineWarning,
      },
      [OC_CLAWTRATE]: { product: "openclaw", bots: HERMES_BOTS },
      [HERMES]: { product: "hermes", bots: HERMES_BOTS },
    },
    importStart: { importId: "i1" },
    importResult: { id: "i1", status: "running", bots: [] },
    importStop: undefined,
    importUndo: undefined,
  });
  await page.evaluate(
    ({ agents, folder, gateway, computer }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: Fixture & {
          chooseFolder?: () => Promise<string | null>;
          info: { gatewayBefore?: { at: "here" } };
        };
      };
      // The folder the picker gives, set before the page draws: the page takes the picker then.
      if (folder) clawtrateFixture.chooseFolder = async () => "/Volumes/Backup/openclaw";
      if (gateway) clawtrateFixture.info.gatewayBefore = { at: "here" };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer,
          scopes: ["read", "operate", "manage", "owner"],
        },
        engineAgents: agents,
        reviewsStarts: true,
      }));
    },
    {
      agents: AGENTS,
      folder: options.folder ?? false,
      gateway: options.gateway ?? false,
      computer: options.computer ?? "this Mac",
    },
  );
  const shown = page.getByTestId("first-run");
  await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
  return shown;
}

/** The sheet, opened from the first run's Bring them over. */
async function sheet(page: Page, theme: Theme, options: Parameters<typeof firstRun>[2] = {}) {
  const shown = await firstRun(page, theme, options);
  await shown.getByRole("button", { name: "Bring them over" }).click();
  const opened = page.getByTestId("bring-bots-over");
  await expect(opened.getByRole("heading", { name: "Bring your bots over" })).toBeVisible();
  return opened;
}

async function choose(page: Page, theme: Theme, bots = FOUR) {
  const opened = await sheet(page, theme, { bots, hermes: false });
  await opened.getByRole("button", { name: "Bring over" }).click();
  await expect(opened.getByRole("heading", { name: "From OpenClaw" })).toBeVisible();
  return opened;
}

async function bringing(page: Page, theme: Theme) {
  const opened = await choose(page, theme);
  await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
  await running(page, RUNNING);
  await expect(opened.getByRole("heading", { name: "Bringing 4 bots over" })).toBeVisible();
  return opened;
}

async function landed(page: Page, theme: Theme, result = DONE) {
  const opened = await bringing(page, theme);
  await answers(page, { importResult: result });
  await running(page, null);
  await expect(opened.getByRole("heading", { name: "4 bots are here" })).toBeVisible();
  return opened;
}

async function undoBots(page: Page, opened: Locator) {
  await opened.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
}

/** The app on a machine set up over SSH, its first run going on there. */
async function readyPage(page: Page, theme: Theme, bots: ImportBotPreview[]) {
  await openFixture(page, `${FIRST}&other=connected`, theme);
  await answers(page, {
    importHomes: homes(false),
    importPreview: { [OC]: { product: "openclaw", bots } },
  });
  await page.evaluate((agents) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "homelab",
        scopes: ["read", "operate", "manage"],
        machine: {
          kept: { name: "homelab", current: true, revoked: false, removal: null },
          run: null,
        },
      },
      engineAgents: agents,
      reviewsStarts: true,
    }));
  }, AGENTS);
  const shown = page.getByTestId("first-run");
  await expect(shown.getByTestId("bring-found")).toBeVisible();
  return shown;
}

async function holdFolderPicker(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: Fixture & { chooseFolder?: () => Promise<string | null> };
      pick?: (path: string) => void;
    };
    host.clawtrateFixture.chooseFolder = () =>
      new Promise((resolve) => {
        host.pick = resolve;
      });
    host.clawtrateFixture.setState((state) => ({ ...state }));
  });
  return (path = "/Volumes/Backup/openclaw") =>
    page.evaluate(async (path) => {
      (window as unknown as { pick: (path: string) => void }).pick(path);
      // Let the picker continuation run before counting requests that it could have sent.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }, path);
}

const chosenPaths = (page: Page) =>
  page.evaluate(() => (window as unknown as { chosenPaths?: string[] }).chosenPaths ?? []);

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    const name = (scene: string) => `bring-bots-over-${scene}-${theme}-${size.name}.png`;

    test.describe(`Bring your bots over, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("1: the first run's block, what was found and Bring them over", async ({ page }) => {
        const shown = await firstRun(page, theme);
        const found = shown.getByTestId("bring-found");
        await expect(found).toContainText("Found 4 in OpenClaw and 2 in Hermes");
        await expect(found).toContainText("Copies them here. Nothing changes where they are now.");
        await expect(shown.locator('[data-variant="primary"]')).toHaveText("Bring them over");
        await expect(shown.getByRole("button", { name: "Make a new bot" })).toBeVisible();
        await picture(page, name("first-run"));
      });

      test("the machine's ready page: Bring them over, and Make a new bot beside it", async ({
        page,
      }) => {
        const shown = await readyPage(page, theme, FOUR);
        await expect(shown.getByTestId("bring-found")).toContainText(
          "Found 4 in OpenClaw on homelab",
        );
        await expect(shown.locator('[data-variant="primary"]')).toHaveText("Bring them over");
        await expect(shown.getByRole("button", { name: "Make a new bot" })).toBeVisible();
        await picture(page, name("ready-page"));
      });

      test("the machine's ready page with no bots in its OpenClaw: Type a folder path", async ({
        page,
      }) => {
        const shown = await readyPage(page, theme, []);
        const found = shown.getByTestId("bring-found");
        await expect(found).toContainText("No bots found in OpenClaw on homelab.");
        await expect(found.getByRole("button")).toHaveText("Type a folder path");
        await expect(shown.locator('[data-variant="primary"]')).toHaveText("Set up your first bot");
        await picture(page, name("ready-page-none"));
      });

      test("the machine's sheet: a folder's path typed, where this Mac's picker can't reach", async ({
        page,
      }) => {
        const shown = await readyPage(page, theme, FOUR);
        await shown.getByRole("button", { name: "Bring them over" }).click();
        const folder = page.getByTestId("bring-bots-over").getByTestId("bring-folder");
        await expect(folder).toContainText(
          "Type the full path of an OpenClaw or Hermes folder kept somewhere unusual on homelab.",
        );
        await expect(folder.getByRole("textbox", { name: "Folder path on homelab" })).toBeVisible();
        await expect(folder.getByRole("button")).toHaveText(["Look in folder"]);
        await expect(folder.getByRole("button")).toBeDisabled();
        await picture(page, name("machine-folder"));
      });

      test("2: each source found, Bring over on each", async ({ page }) => {
        const opened = await sheet(page, theme);
        await expect(opened.getByTestId("bring-source")).toHaveText([
          /OpenClaw4 bots on this MacBring over/,
          /Hermes2 bots on this MacBring over/,
        ]);
        await picture(page, name("sources"));
      });

      test("8: a source that can't be read keeps its row; the other stays usable", async ({
        page,
      }) => {
        const opened = await sheet(page, theme, { readable: false });
        const [openclaw, hermes] = [
          opened.getByTestId("bring-source").first(),
          opened.getByTestId("bring-source").last(),
        ];
        await expect(openclaw).toContainText(
          "Couldn't read OpenClaw on this Mac. Press Try again.",
        );
        await expect(openclaw.getByRole("button")).toHaveText("Try again");
        // Past two lines beside it at phone width: Try again goes under; at 1440 it stays beside.
        expect(await buttonUnder(openclaw)).toBe(size.name === "phone");
        await expect(hermes.getByRole("button")).toHaveText("Bring over");
        await picture(page, name("in-the-way"));
      });

      test("#7102: after Back, Bring sends only the bot and agent chosen before", async ({
        page,
      }) => {
        const opened = await choose(page, theme, FOUR.slice(0, 2));
        await page.evaluate(
          (engineAgents) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({ ...state, engineAgents }));
          },
          [agent("claude", "ready"), agent("codex", "ready")],
        );
        await opened.getByRole("checkbox", { name: "Juniper" }).uncheck();
        await opened.getByRole("button", { name: /^Runs on, Otto/ }).click();
        await page.getByRole("menuitemradio", { name: "Codex" }).click();
        await opened.getByRole("button", { name: "Back" }).click();
        await opened.getByRole("button", { name: "Bring over", exact: true }).click();
        await expect(opened.getByRole("checkbox", { name: "Juniper" })).not.toBeChecked();
        await expect(opened.getByRole("button", { name: "Runs on, Otto: Codex" })).toBeVisible();
        await opened.getByRole("button", { name: "Bring 1 bot over" }).click();
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { importSent?: unknown }).importSent),
          )
          .toMatchObject({
            home: OC,
            bots: [FOUR[0]!.source],
            agent: {
              [FOUR[0]!.source]: { agent: "codex", subscription: "codex", permissions: "full" },
            },
          });
      });

      test("F-750: every bot ticked, its counts, what it runs on, one press; a press on a row toggles it", async ({
        page,
      }) => {
        const opened = await choose(page, theme);
        // At phone width the press on Bring over leaves the pointer where the "i" is drawn next, and
        // its card, opened by that hover, stays a moment after the pointer leaves.
        await page.mouse.move(0, 0);
        await expect(
          opened.getByRole("button", { name: "About Bring your bots over" }),
        ).toHaveAttribute("aria-expanded", "false");
        await expect(opened.getByRole("checkbox")).toHaveCount(4);
        for (const box of await opened.getByRole("checkbox").all()) await expect(box).toBeChecked();
        await expect(opened.getByTestId("bring-bot").nth(3)).toContainText("2 routines · 1 skill");
        await expect(opened.locator(".bring-word")).toHaveText(Array(4).fill("Claude Code"));
        // A press anywhere on a bot's row toggles its checkbox; Space on the box still does.
        const otto = opened.getByTestId("bring-bot").first();
        const box = otto.getByRole("checkbox", { name: "Otto" });
        await otto.getByText("112 chats", { exact: false }).click();
        await expect(box).not.toBeChecked();
        await otto.locator(".bring-face").click();
        await expect(box).toBeChecked();
        await box.focus();
        await page.keyboard.press("Space");
        await expect(box).not.toBeChecked();
        await page.keyboard.press("Space");
        await expect(box).toBeChecked();
        await page.mouse.move(0, 0);
        await picture(page, name("choose"));
      });

      if (theme === "dark")
        test("#8666: losing support for Ask before changes leaves the import blocked", async ({
          page,
        }) => {
          const opened = await choose(page, theme);
          const ask = opened.getByRole("radio", { name: "Ask me first" });
          await ask.click();
          await expect(ask).toBeChecked();
          await page.evaluate(() => {
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
              (state) => {
                const { reviewsStarts: _previous, ...rest } = state;
                // The engine inside the app updates with the app. This one has its own update.
                const { bundledEngine: _inApp, ...connection } = state.connection;
                return {
                  ...rest,
                  connection: { ...connection, serverVersion: "9.0.0" },
                  engineUpdate: { phase: "available", current: "9.0.0", newest: "9.1.0" },
                };
              },
            );
          });
          // This engine can't review what each bot starts on, so every agent is chosen again.
          const bring = opened.getByRole("button", { name: "Bring 4 bots over" });
          await expect(bring).toBeDisabled();
          for (const { name } of FOUR) {
            await opened.getByRole("button", { name: `Runs on, ${name}: Choose` }).click();
            await page.getByRole("menuitemradio", { name: "Claude Code" }).click();
          }
          await expect(ask).toBeDisabled();
          await expect(
            opened.getByRole("radio", { name: "Let it work without asking" }),
          ).not.toBeChecked();
          await expect(bring).toBeDisabled();
          const view = opened.getByRole("button", { name: "View engine updates" });
          await expect(view).toBeVisible();
          await page.mouse.move(0, 0);
          await picture(page, name("engine-needed"));
          await view.click();
          await expect(opened).toHaveCount(0);
          await expect(settingsPage(page).getByTestId("updates-computers")).toContainText("9.1.0");
          expect(
            await page.evaluate(() =>
              (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.some(
                ({ type }) => type === "importStart",
              ),
            ),
          ).toBe(false);
        });

      test("#5850: the new bots start on working without asking, and with Ask me first a routine waits", async ({
        page,
      }) => {
        const opened = await choose(page, theme);
        const asks = opened.getByRole("radiogroup", { name: "Ask before changes" });
        await expect(asks.getByRole("radio", { name: "Let it work without asking" })).toBeChecked();
        await expect(opened.getByTestId("bring-works-free")).toHaveText(
          "The new bots can change or delete files and run commands on this Mac without checking with you.",
        );
        await asks.getByRole("radio", { name: "Ask me first" }).click();
        await expect(opened.getByText("A routine waits until you answer.")).toBeVisible();
        await expect(opened.getByTestId("bring-works-free")).toHaveCount(0);
        await expect(opened.getByRole("button", { name: "Bring 4 bots over" })).toBeEnabled();
        await page.mouse.move(0, 0);
        await picture(page, name("choose-ask-first"));
      });

      test("#6688: the “i” says which files come with a bot before the press", async ({ page }) => {
        const opened = await choose(page, theme);
        await opened.getByRole("button", { name: "About Bring your bots over" }).click();
        await expect(opened.getByRole("note")).toContainText(
          "Its other files, such as a CSV or PDF, stay where they are.",
        );
        await picture(page, name("choose-what-comes"));
      });

      test("F-750: with two agents signed in, each row picks one, its arrow inside its field", async ({
        page,
      }) => {
        const opened = await choose(page, theme);
        await page.evaluate(
          (agents) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({ ...state, engineAgents: agents }));
          },
          [agent("claude", "ready"), agent("codex", "ready")],
        );
        const picks = opened.getByRole("button", { name: /^Runs on, / });
        await expect(picks).toHaveCount(4);
        await page.mouse.move(0, 0);
        await expect(
          opened.getByRole("button", { name: "About Bring your bots over" }),
        ).toHaveAttribute("aria-expanded", "false");
        await picture(page, name("choose-two-agents"));
        // A press on the choice, inside the row's label, opens it and leaves the checkbox as it was;
        // so does one in its menu (#5148).
        await picks.first().click();
        const menu = page.getByRole("menu");
        await expect(menu.getByRole("menuitemradio")).toHaveText(["Claude Code", "Codex"]);
        await expect(opened.getByRole("checkbox", { name: "Otto" })).toBeChecked();
        await picture(page, name("choose-agent-open"));
        await menu.click({ position: { x: 100, y: 2 } });
        await expect(opened.getByRole("checkbox", { name: "Otto" })).toBeChecked();
        await menu.getByRole("menuitemradio", { name: "Codex" }).click();
        await expect(opened.getByRole("checkbox", { name: "Otto" })).toBeChecked();
        await expect(picks.first()).toHaveAccessibleName("Runs on, Otto: Codex");
        await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
        await running(page, {
          ...RUNNING,
          bots: { done: 0, total: 4 },
          chats: { done: 31, total: 169 },
        });
        await expect(opened.getByTestId("bring-landing")).toHaveText([
          /Otto31 of 112 chats/,
          /JuniperNext/,
          /MarlowNext/,
          /PipNext/,
        ]);
        await picture(page, name("bringing-two-agents"));
      });

      test("#6462: with only OpenCode's free models, each bot waits for its own choice, the warning shown", async ({
        page,
      }) => {
        const opened = await choose(page, theme);
        const only = (freeModels: "offered" | "chosen") =>
          page.evaluate(
            (agents) => {
              const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
              clawtrateFixture.setState((state) => ({ ...state, engineAgents: agents }));
            },
            [
              agent("claude", "not-found"),
              agent("codex", "not-found"),
              { ...agent("opencode", "unknown"), freeModels },
            ],
          );
        await only("offered");
        const press = opened.getByRole("button", { name: "Bring 4 bots over" });
        await expect(press).toBeDisabled();
        await expect(opened.locator(".bring-word")).toHaveText(Array(4).fill("Not set up"));
        await expect(opened.getByRole("button", { name: "Set up OpenCode" })).toBeVisible();
        await picture(page, name("choose-free-models-off"));
        await only("chosen");
        const picks = opened.getByRole("button", { name: /^Runs on, / });
        await expect(picks).toHaveCount(4);
        await expect(press).toBeDisabled();
        await picks.first().click();
        await page.getByRole("menuitemradio", { name: "OpenCode" }).click();
        await expect(opened.getByTestId("bring-next-step")).toHaveText(
          "Choose what 3 bots run on.",
        );
        await picture(page, name("choose-free-models"));
      });

      test("9: again later, only what is new", async ({ page }) => {
        const opened = await sheet(page, theme, {
          bots: AGAIN,
          hermes: false,
          routineWarning: "unchecked",
        });
        await opened.getByRole("button", { name: "Bring over" }).click();
        await expect(
          opened.getByText("Clawtrate couldn't check for routines, so none will come over."),
        ).toBeVisible();
        await expect(opened.getByTestId("bring-bot")).toHaveText([
          /Already here · 6 new chats/,
          /Already here · nothing new/,
          /New · 3 chats · 1 skill/,
        ]);
        await expect(opened.getByRole("checkbox").nth(1)).not.toBeChecked();
        await expect(
          opened.getByRole("button", { name: "Bring over what's new and add 1 bot", exact: true }),
        ).toBeVisible();
        await picture(page, name("again"));
      });

      test("4: bringing over, each bot as it lands; it carries on after Close", async ({
        page,
      }) => {
        const opened = await bringing(page, theme);
        await expect(opened.getByTestId("bring-landing")).toHaveText([
          /Otto.*Here/,
          /Juniper31 of 48 chats/,
          /MarlowNext/,
          /PipNext/,
        ]);
        await picture(page, name("bringing"));
      });

      test("5: what came, Open each, Undo, and what stayed behind", async ({ page }) => {
        const opened = await landed(page, theme, { ...DONE, routineWarning: { withoutBot: 2 } });
        await expect(
          opened.getByText("2 routines stay in OpenClaw because their bots aren't there any more."),
        ).toBeVisible();
        await expect(opened.getByTestId("bring-here").first()).toContainText(
          "112 chats · 3 routines, paused · 5 skills",
        );
        await expect(
          opened.getByText("Routines are paused so nothing runs twice.", {
            exact: false,
          }),
        ).toBeVisible();
        await expect(opened.getByRole("button", { name: "Undo" })).toBeVisible();
        await picture(page, name("done"));
      });

      test("F-750: no bots came over says so, and what to do next", async ({ page }) => {
        const none: ImportResult = {
          ...DONE,
          bots: DONE.bots.map(({ source }) => ({
            source,
            botId: null,
            came: {},
            left: { botNotOffered: 1 },
            paused: 0,
          })),
        };
        const opened = await bringing(page, theme);
        await answers(page, { importResult: none });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "No bots came over" })).toBeVisible();
        await expect(opened).toContainText(
          "Open what stayed behind to see why, then bring them over again.",
        );
        await expect(opened).not.toContainText("0 bots");
        await expect(opened.getByRole("button", { name: "4 things stayed behind" })).toBeVisible();
        await expect(opened.getByRole("button", { name: "Undo" })).toHaveCount(0);
        await picture(page, name("none-came"));
      });

      test("#7295: Undo names the bots and warns about later work before removing anything", async ({
        page,
      }) => {
        const opened = await landed(page, theme);
        const undo = opened.getByRole("button", { name: "Undo" });
        await undo.click();
        const question = page.getByRole("alertdialog", { name: "Remove 4 bots again?" });
        await expect(question.getByRole("button", { name: "Keep" })).toBeFocused();
        await picture(question, name("undo-confirm"));
        await page.keyboard.press("Escape");
        await expect(undo).toBeFocused();
        await expect(opened.getByTestId("bring-here")).toHaveCount(4);
      });

      test("#7295: Undo shows the full name and label of a bot with a namesake", async ({
        page,
      }) => {
        const long = "P".repeat(80);
        const label = "From OpenClaw";
        const opened = await choose(page, theme, [
          { ...FOUR[0]!, name: long, namesakeLabel: label },
        ]);
        await opened.getByRole("button", { name: "Bring 1 bot over" }).click();
        await running(page, { ...RUNNING, bots: { done: 0, total: 1 } });
        await expect(opened.getByRole("heading", { name: "Bringing 1 bot over" })).toBeVisible();
        await named(page, [
          { id: "first", name: long, theme: null },
          { id: "second", name: long, theme: label },
        ]);
        await answers(page, {
          importResult: { ...DONE, bots: [{ ...DONE.bots[0]!, botId: "second" }] },
        });
        await running(page, null);
        await opened.getByRole("button", { name: "Undo" }).click();
        const question = page.getByRole("alertdialog");
        const heading = question.getByRole("heading");
        await expect(heading).toHaveText(`Remove ${long} · ${label} again?`);
        expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await expect(question.getByRole("button", { name: "Keep" })).toBeFocused();
      });

      test("Undo that stopped partway says how many went", async ({ page }) => {
        const opened = await landed(page, theme);
        await listed(page, ["Juniper", "Marlow", "Pip"]);
        await answers(page, {
          importUndo: {
            each: [
              { removed: 1, notRemoved: 0, unsure: 0 },
              { removed: 0, notRemoved: 1, unsure: 0 },
            ],
          },
        });
        await undoBots(page, opened);
        await expect(opened.getByTestId("bring-undo-stopped")).toHaveText(
          "Undo stopped after removing 1 of 4 bots. Press Undo to remove the rest.",
        );
        await picture(page, name("undo-stopped"));
      });

      test("Undo the engine never confirmed, for one bot and for several", async ({ page }) => {
        const opened = await landed(page, theme);
        await listed(page, ["Juniper", "Marlow", "Pip"]);
        await answers(page, { importUndo: { removed: 0, notRemoved: 0, unsure: 1 } });
        await undoBots(page, opened);
        await expect(opened.getByTestId("bring-undo-unsure")).toHaveText(
          "We couldn't confirm whether Otto was removed. Check the bot list before trying Undo again.",
        );
        await picture(page, name("undo-unsure-one"));
        // No bot list read on this connection yet: Otto's removal can't be settled from it either.
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            discovery: { ...state.discovery, botsRead: null },
          }));
        });
        await undoBots(page, opened);
        await expect(opened.getByTestId("bring-undo-unsure")).toHaveText(
          "We couldn't confirm which bots were removed. Check the bot list before trying Undo again.",
        );
        await picture(page, name("undo-unsure-several"));
      });

      test("a Stop the engine didn't take, while the import still runs", async ({ page }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importStop: "refused" });
        await opened.getByRole("button", { name: "Stop" }).click();
        await expect(opened.getByTestId("bring-stop-note")).toHaveText(
          "The import is still running. Try Stop again.",
        );
        await expect(opened.getByRole("button", { name: "Stop" })).toBeEnabled();
        await picture(page, name("stop-still-running"));
      });

      test("a Stop the engine didn't take, when the import can't be read", async ({ page }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importStop: "refused", importResult: "failed" });
        await opened.getByRole("button", { name: "Stop" }).click();
        await expect(opened.getByTestId("bring-stop-note")).toHaveText(
          "We couldn't confirm whether the import stopped.",
        );
        await picture(page, name("stop-unsure"));
      });

      test("#6481: stopped partway, the bot that isn't complete and those that couldn't be confirmed; Check again ticks what's left", async ({
        page,
      }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importResult: PARTWAY_OLDER });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "Stopped partway" })).toBeVisible();
        await expect(opened).not.toContainText("are here");
        await picture(page, name("stopped-partway"));
        await answers(page, {
          importPreview: { [OC]: { product: "openclaw", bots: LEFT_TO_BRING } },
        });
        await opened.getByRole("button", { name: "Check again" }).click();
        await expect(opened.getByTestId("bring-bot")).toHaveCount(4);
        await expect(opened.getByRole("checkbox").nth(0)).not.toBeChecked();
        for (const at of [1, 2, 3])
          await expect(opened.getByRole("checkbox").nth(at)).toBeChecked();
        await expect(
          opened.getByRole("button", { name: "Bring over what's new and add 2 bots", exact: true }),
        ).toBeVisible();
        await picture(page, name("stopped-partway-checked"));
      });

      test("#6444: Finish brings the bots that aren't complete, and says how many new messages came", async ({
        page,
      }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importResult: PARTWAY });
        await running(page, null);
        await expect(opened.getByTestId("bring-here").nth(1)).toContainText("not complete yet");
        await expect(opened.getByTestId("bring-missing")).toHaveCount(2);
        await expect(opened.getByRole("button", { name: "Check again" })).toHaveCount(0);
        await picture(page, name("not-complete"));

        await answers(page, {
          importStart: { importId: "i2" },
          importResult: { ...PARTWAY, id: "i2", status: "running", bots: [] },
        });
        await opened.getByRole("button", { name: "Finish" }).click();
        await running(page, { ...RUNNING, id: "i2", bots: { done: 0, total: 3 } });
        await expect(opened.getByRole("heading", { name: "Bringing 3 bots over" })).toBeVisible();
        await answers(page, { importResult: FINISHED });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "3 bots are here" })).toBeVisible();
        await expect(opened.getByTestId("bring-here").first()).toContainText("240 new messages");
        await expect(opened.getByRole("button", { name: "Undo" })).toBeVisible();
        await picture(page, name("finished"));

        await listed(page, ["Otto", "Juniper", "Marlow", "Pip"]);
        await opened.getByRole("button", { name: "Undo" }).click();
        const question = page.getByRole("alertdialog", { name: "Remove 2 bots again?" });
        await expect(question).toContainText(
          "This removes only the bots you just brought over. The ones from before stay.",
        );
        await picture(question, name("finished-undo"));
      });

      test("an import whose end couldn't be read, with Check again", async ({ page }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importResult: "failed" });
        await running(page, null);
        await expect(opened.getByTestId("bring-check-failed")).toHaveText(
          "We couldn't check whether the import finished on this Mac.",
          { timeout: 20_000 },
        );
        await expect(opened.getByRole("button", { name: "Check again" })).toBeVisible();
        await expect(opened.getByRole("heading", { name: "Import status" })).toBeVisible();
        await expect(opened).not.toContainText("carries on");
        await expect(opened).not.toContainText("Next");
        await picture(page, name("check-again"));
      });

      test("a start that couldn't be confirmed, said at once in the open sheet, then in its notice", async ({
        page,
      }) => {
        const opened = await choose(page, theme);
        await answers(page, { importStart: { importId: null, unconfirmed: true } });
        await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
        // In the sheet as it is, before anything closes it: no total, nothing to press but Close.
        await expect(opened.getByRole("heading", { name: "Import status" })).toBeVisible();
        await expect(opened.getByTestId("bring-start-unsure")).toHaveText(
          "We couldn't confirm whether the import started on this Mac. It may still be running.",
        );
        await expect(opened.getByRole("button", { name: /Undo|Done|Stop|Try again/ })).toHaveCount(
          0,
        );
        await picture(page, name("start-unsure-sheet"));
        await opened.getByRole("button", { name: "Close" }).click();
        await expect(opened).toHaveCount(0);
        await page
          .getByTestId("first-run")
          .getByRole("button", { name: "Make a new bot" })
          .waitFor();
        await page.keyboard.press("Escape");
        const notice = page.getByTestId("bring-notice");
        await expect(notice).toHaveText(
          "We couldn't confirm whether the import started on this Mac. It may still be running.",
        );
        await expect(notice.getByRole("button", { name: "Close" })).toBeVisible();
        await picture(page, name("start-unsure-notice"));
      });

      test("F-765: a later run's notice above a start that couldn't be confirmed", async ({
        page,
      }) => {
        let opened = await choose(page, theme);
        await answers(page, { importStart: { importId: null, unconfirmed: true } });
        await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
        await expect(opened.getByTestId("bring-start-unsure")).toBeVisible();
        await opened.getByRole("button", { name: "Close" }).click();
        const shown = page.getByTestId("first-run");
        await shown.getByRole("button", { name: "Bring them over" }).click();
        opened = page.getByTestId("bring-bots-over");
        await opened.getByRole("button", { name: "Bring over" }).click();
        await answers(page, { importStart: { importId: "i1" } });
        await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
        await running(page, RUNNING);
        await expect(opened.getByRole("heading", { name: "Bringing 4 bots over" })).toBeVisible();
        await opened.getByRole("button", { name: "Close" }).click();
        await expect(opened).toHaveCount(0);
        await shown.getByRole("button", { name: "Make a new bot" }).waitFor();
        await page.keyboard.press("Escape");
        await answers(page, {
          importResult: {
            ...DONE,
            status: "failed",
            bots: DONE.bots.map((bot, at) =>
              at < 2 ? bot : { source: bot.source, botId: null, came: {}, left: {} },
            ),
          },
        });
        await running(page, null);
        const notices = page.getByTestId("bring-notice");
        await expect(notices).toHaveText([
          /^Bringing bots over stopped partway\. 2 of 4 are here\./,
          "We couldn't confirm whether the import started on this Mac. It may still be running.",
        ]);
        await picture(page, name("two-notices"));
        await notices.first().getByRole("button", { name: "Close" }).click();
        await expect(notices).toHaveText([
          "We couldn't confirm whether the import started on this Mac. It may still be running.",
        ]);
      });

      /** A start whose answer never came, its notice shown with the sheet closed. */
      async function unconfirmed(page: Page, read: unknown[]) {
        const opened = await choose(page, theme);
        await answers(page, {
          importStart: { importId: null, unconfirmed: true, ref: "a".repeat(32) },
          importStarted: { each: read },
          importSettle: null,
          importRelease: null,
        });
        await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
        await expect(opened.getByTestId("bring-start-unsure")).toBeVisible();
        await opened.getByRole("button", { name: "Close" }).click();
        await page
          .getByTestId("first-run")
          .getByRole("button", { name: "Make a new bot" })
          .waitFor();
        await page.keyboard.press("Escape");
        return page.getByTestId("bring-notice");
      }
      /** Back on the engine on another connection: the start is read again there. */
      async function back(page: Page) {
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, hello: state.connection.hello + 1, canManage: true },
          }));
        });
      }
      const UNSURE =
        "We couldn't confirm whether the import started on this Mac. It may still be running.";

      test("F-782: a start that couldn't be confirmed, read on the way back: Prevent a late start, at once, and kept from starting", async ({
        page,
      }) => {
        const notice = await unconfirmed(page, [{ state: "no-receipt" }, { state: "settled" }]);
        await expect(notice).toHaveText(UNSURE);
        await expect(notice.getByRole("button", { name: "Prevent a late start" })).toHaveCount(0);
        await back(page);
        const prevent = notice.getByRole("button", { name: "Prevent a late start" });
        await expect(prevent).toBeVisible();
        await expect(notice.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await picture(page, name("start-prevent-notice"));
        // At once: no question, and what the read after it found.
        await prevent.click();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expect(notice).toHaveText(
          "This import didn't start on this Mac and won't start later.Try again",
        );
        await expect(notice.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, name("start-settled"));
      });

      test("F-782: a start that couldn't be confirmed, read on the way back as refused, with Try again", async ({
        page,
      }) => {
        const notice = await unconfirmed(page, [{ state: "refused" }]);
        await back(page);
        await expect(notice).toHaveText("This import didn't start on this Mac.Try again");
        await expect(notice.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect(notice.getByRole("button", { name: "Prevent a late start" })).toHaveCount(0);
        await picture(page, name("start-refused"));
      });

      test("an import whose end couldn't be read, its notice with the sheet closed", async ({
        page,
      }) => {
        const opened = await bringing(page, theme);
        await answers(page, { importResult: "failed" });
        await running(page, null);
        await expect(opened.getByTestId("bring-check-failed")).toBeVisible({ timeout: 20_000 });
        await opened.getByRole("button", { name: "Close" }).click();
        await expect(opened).toHaveCount(0);
        await page
          .getByTestId("first-run")
          .getByRole("button", { name: "Make a new bot" })
          .waitFor();
        await page.keyboard.press("Escape");
        const notice = page.getByTestId("bring-notice");
        await expect(notice).toContainText(
          "We couldn't check whether the import finished on this Mac.",
        );
        await expect(notice.getByRole("button", { name: "Check again" })).toBeVisible();
        await expect(notice.getByRole("button", { name: "Close" })).toBeVisible();
        await picture(page, name("check-again-notice"));
      });

      test("Undo that stopped with one bot gone, one unconfirmed and the rest still here", async ({
        page,
      }) => {
        const opened = await landed(page, theme);
        // Marlow and Pip are in the bot list.
        await listed(page, ["Marlow", "Pip"]);
        await answers(page, {
          importUndo: {
            each: [
              { removed: 1, notRemoved: 0, unsure: 0 },
              { removed: 0, notRemoved: 0, unsure: 1 },
            ],
          },
        });
        await undoBots(page, opened);
        await expect(opened.getByRole("heading", { name: "Undo stopped" })).toBeVisible();
        await expect(opened.getByTestId("bring-here")).toHaveText([
          /^Juniper\s*Removal unconfirmed$/,
          /^Marlow.*Open$/,
          /^Pip.*Open$/,
        ]);
        await expect(opened.getByRole("button", { name: "Open" })).toHaveCount(2);
        await expect(opened.getByRole("button", { name: "6 things stayed behind" })).toBeVisible();
        await picture(page, name("undo-mixed"));
        // A real Open on a bot still here: the sheet goes, to that bot.
        await opened.getByTestId("bring-here").nth(1).getByRole("button", { name: "Open" }).click();
        await expect(opened).toHaveCount(0);
      });

      test("Undoing: no Open and no second Undo while it runs", async ({ page }) => {
        const opened = await landed(page, theme);
        await listed(page, ["Otto", "Juniper", "Marlow", "Pip"]);
        await answers(page, { importUndo: "hold" });
        await undoBots(page, opened);
        await expect(opened.getByRole("heading", { name: "Undoing…" })).toBeVisible();
        await expect(opened.getByRole("button", { name: "Open" })).toHaveCount(0);
        await expect(opened.getByRole("button", { name: "Undo" })).toBeDisabled();
        await picture(page, name("undoing"));
      });

      if (theme === "dark") {
        test("#6691: a note that couldn't be read shows at its bot, until trying again brings it", async ({
          page,
        }) => {
          const juniper = FOUR[1]!;
          const nothing = { files: 0, skills: 0, chats: 0, schedules: 0 };
          const looked = (unread: number, files: number) => ({
            [OC]: {
              product: "openclaw",
              bots: FOUR.map((each) => ({
                ...each,
                ...{ before: true, botId: each.name.toLowerCase(), new: nothing },
                ...(each === juniper && {
                  left: { filesUnreadable: unread },
                  new: { ...nothing, files },
                }),
              })),
            },
          });
          const opened = await landed(page, theme, {
            ...DONE,
            bots: DONE.bots.map((each) =>
              each.botId === "juniper"
                ? { ...each, left: { ...each.left, filesUnreadable: 1 } }
                : each,
            ),
          });
          const row = opened.getByTestId("bring-here").nth(1);
          await expect(row).toContainText(
            "1 file couldn't be read. Check that your user can open it, then press Try again.",
          );
          await expect(opened.getByRole("button", { name: /^Try again/ })).toHaveCount(1);
          const again = row.getByRole("button", { name: "Try again, Juniper" });
          // Beside the sentence, and under it on a phone.
          const line = (await row.locator(".fr-line").last().boundingBox())!;
          expect((await again.boundingBox())!.y >= line.y + line.height - 1).toBe(
            size.name === "phone",
          );
          await picture(page, name("unread"));

          // Still unreadable: that bot alone is ticked, and its row says why.
          await answers(page, { importPreview: looked(1, 0) });
          await again.click();
          await expect(opened.getByRole("heading", { name: "From OpenClaw" })).toBeVisible();
          await expect(opened.getByTestId("bring-bot").nth(0)).toContainText(
            "Already here · Check for new messages",
          );
          await expect(opened.getByTestId("bring-bot").nth(1)).toContainText(
            "Already here · Check for new messages · 1 file can't be read",
          );
          await expect(opened.getByRole("checkbox", { checked: true })).toHaveCount(1);
          await expect(opened.getByRole("checkbox", { name: "Juniper" })).toBeChecked();
          await picture(page, name("unread-again"));

          // Readable by now: it comes, and nothing at the bot says it is missing.
          const retry: EngineImport = {
            ...RUNNING,
            id: "i2",
            bots: { done: 0, total: 1 },
            chats: { done: 0, total: 0 },
            messages: { done: 0 },
          };
          await answers(page, {
            importStart: { importId: retry.id },
            importResult: { id: retry.id, status: "running", bots: [] },
          });
          await opened.getByRole("button", { name: "Bring over what's new" }).click();
          await running(page, retry);
          await expect(opened.getByRole("heading", { name: "Bringing 1 bot over" })).toBeVisible();
          await answers(page, {
            importResult: {
              ...DONE,
              id: retry.id,
              bots: [
                {
                  source: juniper.source,
                  botId: "juniper",
                  came: { files: 1 },
                  left: {},
                  paused: 0,
                },
              ],
            },
          });
          await running(page, null);
          await expect(opened.getByRole("heading", { name: "1 bot is here" })).toBeVisible();
          await expect(opened.getByTestId("bring-here")).not.toContainText("read");
          await expect(opened.getByRole("button", { name: /^Try again/ })).toHaveCount(0);
        });

        test("#6690: a bot whose name is taken stays separate, by its label before and after", async ({
          page,
        }) => {
          const label = "From OpenClaw";
          const opened = await choose(page, theme, [
            { ...FOUR[0]!, namesakeLabel: label },
            ...FOUR.slice(1),
          ]);
          await named(page, [{ id: "otto", name: "Otto", theme: null }]);
          await expect(opened.getByTestId("bring-separate")).toHaveText([
            "You already have a bot named Otto. This one stays separate, labeled From OpenClaw.",
          ]);
          await expect(opened.getByRole("checkbox", { name: "Otto" })).toHaveAccessibleDescription(
            /This one stays separate/,
          );
          await picture(page, name("same-name"));

          await opened.getByRole("button", { name: "Bring 4 bots over" }).click();
          await running(page, RUNNING);
          await expect(opened.getByRole("heading", { name: "Bringing 4 bots over" })).toBeVisible();
          await named(page, [{ id: "otto-2", name: "Otto", theme: label }]);
          await answers(page, {
            importResult: {
              ...DONE,
              bots: DONE.bots.map((each, at) => (at === 0 ? { ...each, botId: "otto-2" } : each)),
            },
          });
          await running(page, null);
          await expect(opened.getByRole("heading", { name: "4 bots are here" })).toBeVisible();
          await expect(opened.getByTestId("bring-separate")).toHaveText([
            "Separate from your other Otto, labeled From OpenClaw.",
          ]);
          await picture(page, name("same-name-here"));
          // The bots list keeps telling them apart.
          if (size.name === "1440")
            await expect(page.locator(".bot-label", { hasText: label })).toHaveCount(1);
        });

        test("#6690: brought over again, the row names the bot of the two it goes to", async ({
          page,
        }) => {
          // Wren is new: with nothing new found, the first run offers nothing to bring over.
          const again = [{ ...AGAIN[0]!, botId: "otto-2" }, AGAIN[2]!];
          const opened = await choose(page, theme, again);
          await named(page, [
            { id: "otto", name: "Otto", theme: null },
            { id: "otto-2", name: "Otto", theme: "From OpenClaw" },
          ]);
          await expect(opened.getByTestId("bring-bot")).toHaveText([
            /Already here as Otto · From OpenClaw · 6 new chats/,
            /New · 3 chats · 1 skill/,
          ]);
          await expect(opened.getByTestId("bring-separate")).toHaveCount(0);
        });
      }

      test("6: what stayed behind, in plain groups", async ({ page }) => {
        const opened = await landed(page, theme);
        await opened.getByRole("button", { name: "174 things stayed behind" }).click();
        await expect(opened.getByRole("heading", { name: "What stayed behind" })).toBeVisible();
        await expect(opened.getByTestId("bring-left")).toHaveCount(7);
        await picture(page, name("left"));
      });

      test("F-727: every item that stayed behind, under its group and its bot, from Show every item", async ({
        page,
      }) => {
        const opened = await landed(page, theme, LISTED);
        await opened.getByRole("button", { name: "176 things stayed behind" }).click();
        await expect(opened.getByTestId("bring-left")).toHaveCount(8);
        await picture(page, name("left-listed"));
        await opened.getByRole("button", { name: "Show every item" }).click();
        await expect(opened.getByRole("heading", { name: "Every item" })).toBeVisible();
        await expect(opened.getByRole("heading", { level: 3 })).toHaveText([
          "Skill files that look like keys",
          "Pictures and files inside messages",
          "Other files in a bot's folder",
          "Links to files kept elsewhere",
          "Messages not read this time",
          "Skills not finished copying",
          "The oldest messages of very long chats",
          "Files not found",
        ]);
        await expect(opened.getByTestId("bring-item")).toHaveCount(19);
        await expect(
          opened.getByTestId("bring-item").filter({ hasText: "Reading list" }),
        ).toHaveText("Reading listJuniper120");
        // Four bots came over: each item says its bot.
        await expect(
          opened.getByTestId("bring-item").filter({ hasText: "/Volumes/Archive/pip-old" }),
        ).toContainText("Pip");
        await picture(page, name("every-item"));
        await opened.getByRole("button", { name: "Back" }).click();
        await expect(opened.getByRole("heading", { name: "What stayed behind" })).toBeVisible();
      });

      test("6: bots on an agent this version can't run, a row of their own", async ({ page }) => {
        // Marlow and Pip ran on an agent this version can't run: not brought over, ids none.
        const notRun: ImportResult = {
          ...DONE,
          bots: DONE.bots.map((bot, at) =>
            at < 2
              ? bot
              : {
                  source: bot.source,
                  botId: null,
                  came: {},
                  left: { botNotOffered: 1 },
                  paused: 0,
                },
          ),
        };
        const opened = await bringing(page, theme);
        await answers(page, { importResult: notRun });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "2 bots are here" })).toBeVisible();
        await opened.getByRole("button", { name: "170 things stayed behind" }).click();
        await expect(opened.getByRole("heading", { name: "What stayed behind" })).toBeVisible();
        await expect(
          opened
            .getByTestId("bring-left")
            .filter({ hasText: "Bots that use an unsupported agent" }),
        ).toContainText(
          "This version of Clawtrate can't run their agent. Nothing changed for these bots.2",
        );
        await expect(
          opened.getByTestId("bring-left").filter({ hasText: "Couldn't be read" }),
        ).toHaveCount(0);
        await picture(page, name("left-unsupported"));
      });

      test("#2112: bots whose own folder is missing or can't be confirmed, named, with what helps", async ({
        page,
      }) => {
        // Juniper's folder was swapped part way; Marlow and Pip got nothing.
        const doubt = [{ folderReplaced: 1 }, { botMissing: 1 }, { botUnconfirmed: 1 }];
        const left: ImportResult = {
          ...DONE,
          bots: DONE.bots.map((bot, at) => ({
            ...(at < 2 ? bot : { source: bot.source, botId: null, came: {}, paused: 0 }),
            left: at === 0 ? {} : doubt[at - 1]!,
          })),
        };
        const opened = await bringing(page, theme);
        await answers(page, { importResult: left });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "2 bots are here" })).toBeVisible();
        await opened.getByRole("button", { name: "3 things stayed behind" }).click();
        await expect(opened.getByTestId("bring-left")).toHaveText([
          /^Folders of some bots are missingJuniper, MarlowNothing more was changed in any folder/,
          /^A bot's folder can't be confirmedPipClawtrate can't tell whether the folder is this bot's/,
        ]);
        await picture(page, name("left-folders"));
      });

      test("two homes of one product, named apart", async ({ page }) => {
        const opened = await sheet(page, theme, { hermes: false, two: true });
        await expect(opened.getByTestId("bring-source")).toHaveText([
          /^OpenClaw4 bots on this MacBring over$/,
          /^OpenClaw · set up by Clawtrate2 bots on this MacBring over$/,
        ]);
        await picture(page, name("two-homes"));
      });

      test("after Undo: the sources, saying what went", async ({ page }) => {
        const opened = await landed(page, theme);
        await undoBots(page, opened);
        await expect(opened.getByTestId("bring-removed")).toHaveText(
          "Removed the 4 bots brought over. Nothing changed in OpenClaw.",
        );
        await expect(opened.getByRole("heading", { name: "Bring your bots over" })).toBeVisible();
        await picture(page, name("after-undo"));
      });

      test("after Undo of a run again later: its chats went, one written in and one changed since stayed", async ({
        page,
      }) => {
        const opened = await choose(page, theme, AGAIN);
        await opened
          .getByRole("button", { name: "Bring over what's new and add 1 bot", exact: true })
          .click();
        await running(page, { ...RUNNING, bots: { done: 0, total: 2 } });
        await answers(page, {
          importResult: {
            id: "i1",
            status: "done",
            bots: [
              {
                source: AGAIN[0]!.source,
                botId: "otto",
                came: { chats: 6 },
                left: {},
                paused: 0,
                added: 6,
              },
              {
                source: AGAIN[2]!.source,
                botId: "wren",
                made: true,
                came: { chats: 3, skills: 1 },
                left: {},
                paused: 0,
              },
            ],
          },
          importUndo: {
            each: [
              { removed: 1, notRemoved: 0, unsure: 0, kept: 1, changed: 1 },
              { removed: 1, notRemoved: 0, unsure: 0 },
            ],
          },
        });
        await running(page, null);
        await expect(opened.getByRole("heading", { name: "2 bots are here" })).toBeVisible();
        await undoBots(page, opened);
        await expect(opened.getByTestId("bring-removed")).toHaveText(
          "Removed the 1 bot and 4 chats brought over. Kept 1 chat that has new messages. Kept 1 chat that changed after it was brought over. Nothing changed in OpenClaw.",
        );
        await picture(page, name("after-undo-chats"));
      });

      test("the notice when it ended with the sheet closed, and Show", async ({ page }) => {
        const opened = await bringing(page, theme);
        await opened.getByRole("button", { name: "Close" }).click();
        await expect(opened).toHaveCount(0);
        await page
          .getByTestId("first-run")
          .getByRole("button", { name: "Make a new bot" })
          .waitFor();
        await page.keyboard.press("Escape");
        await answers(page, { importResult: DONE });
        await running(page, null);
        const notice = page.getByTestId("bring-notice");
        await expect(notice).toContainText(
          "4 bots are here from OpenClaw. 174 things stayed behind.",
        );
        await picture(page, name("notice"));
        await notice.getByRole("button", { name: "Show" }).click();
        await expect(
          page.getByTestId("bring-bots-over").getByRole("heading", { name: "4 bots are here" }),
        ).toBeVisible();
      });

      test("Choose folder under the sources, on this Mac's engine", async ({ page }) => {
        const opened = await sheet(page, theme, { folder: true });
        const folder = opened.getByTestId("bring-folder");
        await expect(folder).toContainText("A folder Clawtrate didn't find");
        await expect(folder).toContainText(
          "OpenClaw or Hermes kept somewhere unusual, or copied from another computer.",
        );
        await expect(folder.getByRole("button")).toHaveText("Choose folder");
        await picture(page, name("sources-folder"));
      });

      test("this Mac's ready page with no bots in its OpenClaw: Choose folder", async ({
        page,
      }) => {
        const shown = await firstRun(page, theme, { bots: [], hermes: false, folder: true });
        const found = shown.getByTestId("bring-found");
        await expect(found).toContainText("No bots found in OpenClaw on this Mac.");
        await expect(found.getByRole("button")).toHaveText("Choose folder");
        await expect(shown.locator('[data-variant="primary"]')).toHaveText("Set up your first bot");
        await picture(page, name("ready-page-folder"));
      });

      if (theme === "dark") {
        test("a folder picked after returning to this Mac asks to choose again", async ({
          page,
        }) => {
          const shown = await firstRun(page, theme, { bots: [], hermes: false });
          const finish = await holdFolderPicker(page);
          const mac = await page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            return clawtrateFixture.getState().connection;
          });
          const chooseFolder = shown.getByRole("button", { name: "Choose folder" });
          await chooseFolder.click();
          await onTheMachine(page);
          await expect(shown.getByText("On homelab", { exact: true })).toBeVisible();
          await page.evaluate((mac) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...mac, target: state.connection.target + 1 },
            }));
          }, mac);
          await expect(chooseFolder).toBeVisible();
          await finish();
          await expect(shown.getByTestId("bring-folder-note")).toHaveText(
            "That folder wasn't checked because the connection changed. Choose it again.",
          );
          expect(await chosenPaths(page)).toEqual([]);
          await picture(page, name("folder-interrupted-ready"));
        });

        test("a folder picked while the sources reconnect asks to choose again", async ({
          page,
        }) => {
          const opened = await sheet(page, theme, { folder: true });
          const finish = await holdFolderPicker(page);
          await opened.getByRole("button", { name: "Choose folder" }).click();
          await reconnect(page, "dropped");
          await finish();
          // The first run it was opened from stays under it, from the drop until the bots are
          // read again, rather than opening again on top (#2416).
          await stays(page);
          await reconnect(page, "greeted");
          await stays(page);
          await reconnect(page, "read");
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "That folder wasn't checked because the connection changed. Choose it again.",
          );
          expect(await chosenPaths(page)).toEqual([]);
          await settle(page);
          const onTop = await opened.evaluate((sheet) => {
            const box = sheet.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return sheet.contains(hit);
          });
          expect(onTop).toBe(true);
          await picture(page, name("folder-interrupted"));
        });

        test("the Welcome stays while the connection comes back, and is still the first run", async ({
          page,
        }) => {
          const shown = await firstRun(page, theme);
          await reconnect(page, "dropped");
          await stays(page);
          await expect(shown.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
          await picture(page, name("welcome-reconnecting"));
          await reconnect(page, "greeted");
          await stays(page);
          await shown.getByRole("button", { name: "Make a new bot" }).click();
          await expect(
            page.getByTestId("new-bot").getByRole("heading", { name: "Make your first bot" }),
          ).toBeVisible();
        });

        const typedSheet = async (page: Page, answer: Record<string, unknown>) => {
          const shown = await readyPage(page, theme, FOUR);
          await shown.getByRole("button", { name: "Bring them over" }).click();
          const opened = page.getByTestId("bring-bots-over");
          await answers(page, answer);
          return opened;
        };

        test("a typed folder the machine refuses says so under the path, in one sentence", async ({
          page,
        }) => {
          const opened = await typedSheet(page, { "importHomes:chosen": "refused" });
          await opened.getByRole("textbox", { name: "Folder path on homelab" }).fill("openclaw");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "That folder isn't an OpenClaw or Hermes folder your user owns.",
          );
          await picture(page, name("machine-folder-refused"));
        });

        test("a typed folder through a link says to type the folder it points to", async ({
          page,
        }) => {
          const opened = await typedSheet(page, { "importHomes:chosen": "link" });
          await opened
            .getByRole("textbox", { name: "Folder path on homelab" })
            .fill("/srv/linked/.openclaw");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "A linked folder can't be used. Type the folder it points to.",
          );
          await picture(page, name("machine-folder-link"));
        });

        test("a typed folder with nothing at its path says so", async ({ page }) => {
          const opened = await typedSheet(page, { "importHomes:chosen": "missing" });
          await opened.getByRole("textbox", { name: "Folder path on homelab" }).fill("/srv/gone");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "There's no folder at that path.",
          );
          await picture(page, name("machine-folder-missing"));
        });

        test("the machine's ready page keeps a typed folder's refusal in the typed words", async ({
          page,
        }) => {
          const shown = await readyPage(page, theme, []);
          await answers(page, { "importHomes:chosen": "refused" });
          await shown.getByRole("button", { name: "Type a folder path" }).click();
          const opened = page.getByTestId("bring-bots-over");
          await opened.getByRole("textbox", { name: "Folder path on homelab" }).fill("openclaw");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByTestId("bring-folder-note")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(opened).toHaveCount(0);
          await expect(shown.getByTestId("bring-folder-note")).toHaveText(
            "That folder isn't an OpenClaw or Hermes folder your user owns.",
          );
        });

        test("a typed folder that couldn't be checked says so, not that it can't be used", async ({
          page,
        }) => {
          const opened = await typedSheet(page, { "importHomes:chosen": "failed" });
          await opened
            .getByRole("textbox", { name: "Folder path on homelab" })
            .fill("/srv/openclaw");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "That folder couldn't be checked. Try again.",
          );
        });

        test("a typed folder says it's checking, and an answer for a path no longer typed is dropped", async ({
          page,
        }) => {
          const opened = await typedSheet(page, { "importHomes:chosen": "later" });
          const field = opened.getByRole("textbox", { name: "Folder path on homelab" });
          await field.fill("openclaw");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          const button = opened.getByTestId("bring-folder").getByRole("button");
          await expect(button).toHaveText("Checking…");
          await expect(button).toBeDisabled();
          await field.fill("/srv/openclaw");
          await answerLater(page, "refused");
          await expect(button).toHaveText("Look in folder");
          await expect(button).toBeEnabled();
          await expect(opened.getByTestId("bring-folder-note")).toHaveCount(0);
        });
      }

      // The desk's two folder lines, each pictured dark at 1440 only.
      if (theme === "dark" && size.name === "1440") {
        const chooseFolder = async (page: Page, answer: Record<string, unknown>) => {
          const opened = await sheet(page, theme, { folder: true });
          await answers(page, answer);
          await opened.getByTestId("bring-folder").getByRole("button").click();
          return opened;
        };

        test("a typed folder on a machine opens its bots, its path sent without the slash after it", async ({
          page,
        }) => {
          const shown = await readyPage(page, theme, FOUR);
          await shown.getByRole("button", { name: "Bring them over" }).click();
          const opened = page.getByTestId("bring-bots-over");
          await answers(page, {
            "importHomes:chosen": [
              {
                id: "openclaw-2123456789abcdef",
                product: "openclaw",
                name: "openclaw",
                readable: true,
              },
            ],
            "importPreview:chosen": { product: "openclaw", bots: HERMES_BOTS },
          });
          await opened
            .getByRole("textbox", { name: "Folder path on homelab" })
            .fill(" /srv/openclaw/ ");
          await opened.getByRole("button", { name: "Look in folder" }).click();
          await expect(opened.getByRole("heading", { name: "From OpenClaw" })).toBeVisible();
          const sent = await page.evaluate(
            () => (window as unknown as { chosenPaths: string[] }).chosenPaths,
          );
          expect([...new Set(sent)]).toEqual(["/srv/openclaw"]);
        });

        test("a chosen folder that can't be used", async ({ page }) => {
          const opened = await chooseFolder(page, { "importHomes:chosen": "refused" });
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "That folder can't be used. Choose an OpenClaw or Hermes folder your user owns.",
          );
          await picture(page, name("folder-refused"));
        });

        test("#2112: a folder chosen on Windows says it isn't available there yet, and the engine isn't asked", async ({
          page,
        }) => {
          const opened = await sheet(page, theme, { folder: true });
          const finish = await holdFolderPicker(page);
          await opened.getByRole("button", { name: "Choose folder" }).click();
          await finish("D:\\Bot Archive\\.openclaw");
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "Bringing bots over from a folder you choose isn't available on Windows yet.",
          );
          expect(await chosenPaths(page)).toEqual([]);
          await picture(page, name("folder-windows"));
        });

        test("a chosen folder with no bots", async ({ page }) => {
          const opened = await chooseFolder(page, {
            "importHomes:chosen": [
              {
                id: "openclaw-2123456789abcdef",
                product: "openclaw",
                name: "openclaw",
                readable: true,
              },
            ],
            "importPreview:chosen": { product: "openclaw", bots: [] },
          });
          await expect(opened.getByTestId("bring-folder-note")).toHaveText(
            "No OpenClaw or Hermes bots in that folder.",
          );
          await expect(
            opened.getByTestId("bring-folder").getByRole("button", { name: "Choose folder" }),
          ).toBeEnabled();
          await picture(page, name("folder-empty"));
        });
      }

      test("8: a source whose folder can't be opened", async ({ page }) => {
        const opened = await sheet(page, theme, { readable: false, why: "folder" });
        const row = opened.getByTestId("bring-source").first();
        await expect(row).toContainText(
          "Your user can't open OpenClaw's folder on this Mac. Fix its owner or permissions, then press Try again.",
        );
        // Past two lines beside it, Try again goes under the sentence on a phone.
        expect(await buttonUnder(row)).toBe(size.name === "phone");
        await picture(page, name("in-the-way-folder"));
      });

      test("8: a computer's own name puts Try again under its sentence on a phone", async ({
        page,
      }) => {
        const opened = await sheet(page, theme, { readable: false, computer: NAMED });
        const row = opened.getByTestId("bring-source").first();
        const stop = `Couldn't read OpenClaw on ${NAMED}. Press Try again.`;
        await expect(row).toContainText(stop);
        // Short of 64 characters, yet past two lines beside the button at phone width.
        expect(stop.length).toBeLessThan(64);
        expect(await buttonUnder(row)).toBe(size.name === "phone");
        await picture(page, name("in-the-way-long-name"));
      });

      test("8: a source whose settings can't be read", async ({ page }) => {
        const opened = await sheet(page, theme, { readable: false, why: "settings" });
        await expect(opened.getByTestId("bring-source").first()).toContainText(
          "OpenClaw's settings file on this Mac couldn't be read. Check that OpenClaw starts there, then press Try again.",
        );
        await picture(page, name("in-the-way-settings"));
      });

      test("6: a chat from a newer OpenClaw, with Check for updates", async ({ page }) => {
        const [first, ...rest] = DONE.bots;
        const opened = await landed(page, theme, {
          ...DONE,
          bots: [{ ...first!, left: { ...first!.left, storesFromNewer: 1 } }, ...rest],
        });
        await opened.getByRole("button", { name: "175 things stayed behind" }).click();
        const newer = opened.getByTestId("bring-left").nth(2);
        await expect(newer).toContainText("A chat from a newer OpenClaw");
        await expect(newer).toContainText("Update Clawtrate, then bring over what's new.");
        await expect(newer.getByRole("button")).toHaveText("Check for updates");
        await picture(page, name("left-newer"));
      });

      // The desk's group for routines that can't run here, pictured dark at 1440 only.
      if (theme === "dark" && size.name === "1440") {
        test("6: routines that can't run here yet, one row with its count", async ({ page }) => {
          const [first, ...rest] = DONE.bots;
          const opened = await landed(page, theme, {
            ...DONE,
            bots: [
              {
                ...first!,
                left: {
                  ...first!.left,
                  filesUnwritten: 1,
                  filesTooLarge: 1,
                  scheduleZones: 1,
                  scheduleKinds: 2,
                },
              },
              ...rest,
            ],
          });
          await opened.getByRole("button", { name: "179 things stayed behind" }).click();
          const group = opened.getByTestId("bring-left").last();
          await expect(group).toContainText("Routines that can't run here yet");
          await expect(group).toContainText(
            "Clawtrate can't run their schedule yet. They stay in OpenClaw.",
          );
          await expect(group).toContainText("2");
          await group.scrollIntoViewIfNeeded();
          await picture(page, name("left-routines"));
        });
      }

      test("10: the conversation, then the line where it ends", async ({ page }) => {
        await openFixture(page, OPEN, theme);
        await onEngine(page);
        await page.evaluate((task) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => {
            const transcript = state.transcripts[task]!;
            const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
            const line = {
              id: "fresh-start",
              role: "system" as const,
              timestamp: at,
              blocks: [],
              model: null,
              messageId: "fresh-start",
              engineLine: {
                kind: "fresh-start" as const,
                product: "openclaw" as const,
                at,
                goesOn: true as const,
              },
            };
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [task]: { ...transcript, items: [...transcript.items, line] },
              },
            };
          });
        }, TASK);
        const line = page.getByTestId("fresh-start");
        await expect(line).toContainText("Brought over from OpenClaw on");
        await expect(line).toContainText(
          "Otto goes on from here, with its memory and the last messages above.",
        );
        await expect(line.getByRole("button")).toHaveCount(0);
        await line.scrollIntoViewIfNeeded();
        await picture(page, name("conversation"));
      });

      if (theme === "dark")
        test("#6695: a chat outside Main says where it came from and that its bot can read it", async ({
          page,
        }) => {
          await openFixture(page, OPEN, theme);
          await onEngine(page);
          await page.evaluate((task) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state: ClawtrateState) => {
              const transcript = state.transcripts[task]!;
              const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
              const line = {
                id: "fresh-start",
                role: "system" as const,
                timestamp: at,
                blocks: [],
                model: null,
                messageId: "fresh-start",
                engineLine: {
                  kind: "fresh-start" as const,
                  product: "openclaw" as const,
                  at,
                },
              };
              return {
                ...state,
                transcripts: {
                  ...state.transcripts,
                  [task]: { ...transcript, items: [...transcript.items, line] },
                },
              };
            });
          }, TASK);
          const line = page.getByTestId("fresh-start");
          await expect(line).toContainText("Brought over from OpenClaw on");
          await expect(line).toContainText("Otto can read these messages when you ask.");
          await expect(line.getByRole("button")).toHaveCount(0);
          await line.scrollIntoViewIfNeeded();
          await settle(page);
          await pictureOnly(page).toHaveScreenshot(name("conversation-read"));
        });
    });
  }
}

test.describe("Bring your bots over, after an OpenClaw gateway on this Mac", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("the ready page: Found ‹n› in OpenClaw on this Mac, and Bring them over", async ({
    page,
  }) => {
    const shown = await firstRun(page, "dark", { hermes: false, gateway: true });
    await expect(
      shown.getByRole("heading", { name: "Clawtrate now runs your bots itself" }),
    ).toBeVisible();
    await expect(shown.getByTestId("bring-found")).toContainText("Found 4 in OpenClaw on this Mac");
    await expect(shown.locator('[data-variant="primary"]')).toHaveText("Bring them over");
    await expect(shown.getByRole("button", { name: "Make a new bot" })).toBeVisible();
    await picture(page, "bring-bots-over-gateway-ready-dark-1440.png");
  });
});

/**
 * The app moved to a machine set up from the first run: the engine it is connected to now is the
 * machine's, with that machine's own id, as the client folds the machine engine's welcome.
 */
async function onTheMachine(page: Page) {
  await page.evaluate((agents) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        gatewayId: "engine-homelab-0123456789abcdef",
        target: state.connection.target + 1,
        computer: "homelab",
        scopes: ["read", "operate", "manage"],
        machine: {
          kept: { name: "homelab", current: true, revoked: false, removal: null },
          run: null,
        },
      },
      engineAgents: agents,
      reviewsStarts: true,
    }));
  }, AGENTS);
}

/** The connection to the same engine, dropped or back. */
/** The first run is still open, drawn after the last change to the connection. */
async function stays(page: Page) {
  await settle(page);
  await expect(page.getByTestId("first-run")).toHaveCount(1);
}

test.describe("Bring your bots over, on a machine set up from the first run", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("nothing on this Mac; once the machine is connected, what is found there", async ({
    page,
  }) => {
    const shown = await firstRun(page, "dark", { homes: [] });
    await expect(shown.getByTestId("bring-found")).toHaveCount(0);
    await answers(page, {
      importHomes: homes(false),
      importPreview: { [OC]: { product: "openclaw", bots: FOUR } },
    });
    await onTheMachine(page);
    await expect(shown.getByTestId("bring-found")).toContainText("Found 4 in OpenClaw on homelab");
    await expect(shown.locator('[data-variant="primary"]')).toHaveText("Bring them over");
    // Rule 24: a card of more than one line starts level with its icon's top. The faces and Bring
    // them over sit on the title's line, and the line under it.
    const found = shown.getByTestId("bring-found");
    const middle = async (target: Locator) => {
      const { y, height } = (await target.boundingBox())!;
      return y + height / 2;
    };
    const title = found.locator(".fr-name");
    const { y: titleTop } = (await title.boundingBox())!;
    const titleLine =
      titleTop +
      (await title.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))) / 2;
    expect(Math.abs((await middle(found.locator(".bring-stack"))) - titleLine)).toBeLessThan(1);
    expect(
      Math.abs((await middle(found.getByRole("button", { name: "Bring them over" }))) - titleLine),
    ).toBeLessThan(1);
    expect((await found.locator(".fr-line").boundingBox())!.y).toBeGreaterThan(titleTop + 20);
    await picture(page, "bring-bots-over-machine-connected-dark-1440.png");
  });

  test("this Mac's bots never show as the machine's while the machine is read", async ({
    page,
  }) => {
    const shown = await firstRun(page, "dark", { hermes: false });
    await expect(shown.getByTestId("bring-found")).toContainText("Found 4 in OpenClaw");
    // The machine's engine is slow to answer.
    await answers(page, { importHomes: "hold" });
    await onTheMachine(page);
    await expect(shown.getByText("On homelab", { exact: true })).toBeVisible();
    await expect(shown.getByTestId("bring-found")).toHaveCount(0);
  });

  test("a folder chosen on this Mac as the app moves to the machine is never read there", async ({
    page,
  }) => {
    const shown = await firstRun(page, "dark", { bots: [], hermes: false });
    const finish = await holdFolderPicker(page);
    await shown.getByTestId("bring-found").getByRole("button", { name: "Choose folder" }).click();
    await onTheMachine(page);
    await expect(shown.getByText("On homelab", { exact: true })).toBeVisible();
    await finish();
    expect(await chosenPaths(page)).toEqual([]);
  });

  test("a look that got no answer isn't nothing found: it looks again once connected", async ({
    page,
  }) => {
    const shown = await firstRun(page, "dark", { homes: "refused", hermes: false });
    await expect(shown.getByTestId("bring-found")).toHaveCount(0);
    // The same engine, back after a drop, answers this time.
    await reconnect(page, "dropped");
    await answers(page, {
      importHomes: homes(false),
      importPreview: { [OC]: { product: "openclaw", bots: FOUR } },
    });
    await expect(shown.getByTestId("bring-found")).toHaveCount(0);
    await reconnect(page, "greeted");
    await reconnect(page, "read");
    await expect(shown.getByTestId("bring-found")).toContainText("Found 4 in OpenClaw");
  });
});

/**
 * The engine's list of homes, held until the returned `release` gives it: a look under way, then
 * its answer, in the same open sheet.
 */
async function holdHomes(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      releaseHomes?: (homes: unknown) => void;
      dropHomes?: () => void;
    };
    const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
    const held = new Promise((resolve, reject) => {
      host.releaseHomes = resolve;
      host.dropHomes = () => reject(new Error("The connection to the engine dropped."));
    });
    host.clawtrateFixture.invoke = (command) =>
      command.type === "importHomes" ? held : invoke(command);
  });
  return (homes: unknown) =>
    page.evaluate((homes) => {
      (window as unknown as { releaseHomes(homes: unknown): void }).releaseHomes(homes);
    }, homes);
}

/** The look held by the last `holdHomes` gets no answer: it fails as a dropped link does. */
const dropHomes = (page: Page) =>
  page.evaluate(() => (window as unknown as { dropHomes(): void }).dropHomes());

test.describe("Bring your bots over, from a machine's page in Settings", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  /** The sheet, opened from homelab's page in Settings › Machines while its engine still looks. */
  async function fromMachinePage(page: Page) {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
      "dark",
    );
    await answers(page, {
      importPreview: { [OC]: { product: "openclaw", bots: FOUR } },
      machinesFound: [],
    });
    const release = await holdHomes(page);
    await page.evaluate((agents) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "homelab",
          otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
          machine: {
            kept: { name: "homelab", current: true, revoked: false, removal: null },
            run: null,
          },
        },
        engineAgents: agents,
        reviewsStarts: true,
      }));
    }, AGENTS);
    const sheet = await openFromSettings(page);
    return { sheet, release };
  }

  /** Settings › Machines › homelab › Bring your bots over: the sheet, each time a look again. */
  async function openFromSettings(page: Page) {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    await settings.locator('[data-machine="ssh"] .mh-open').click();
    await settings.locator('[data-page="bring-bots-over"]').click();
    const sheet = page.getByTestId("bring-bots-over");
    await expect(sheet.getByRole("heading", { name: "Bring your bots over" })).toBeVisible();
    return sheet;
  }

  test("while it looks, one row says so; then the bots, and no ring around the sheet", async ({
    page,
  }) => {
    const { sheet, release } = await fromMachinePage(page);
    await expect(sheet.getByTestId("bring-looking")).toHaveText("Looking on homelab…");
    await expect(sheet.locator(".fr-shim")).toHaveText("Looking on homelab…");
    await picture(page, "bring-bots-over-looking-dark-1440.png");
    await release(homes(false));
    await expect(sheet.getByTestId("bring-source")).toContainText("4 bots on homelab");
    await expect(sheet.getByTestId("bring-looking")).toHaveCount(0);
    // A click on a row's words focuses the sheet itself: focus stays there, never jumping back to
    // the title (which would scroll a long list to its top), and the sheet draws no ring.
    await sheet.getByTestId("bring-source").locator(".fr-line").click();
    await expect(sheet).toBeFocused();
    expect(await sheet.evaluate((dialog) => getComputedStyle(dialog).outlineStyle)).toBe("none");
    await picture(page, "bring-bots-over-rows-dark-1440.png");
  });

  test("#6694: Search in Settings opens the sheet by the keyboard, and copies nothing by itself", async ({
    page,
  }) => {
    const { sheet, release } = await fromMachinePage(page);
    await release(homes(false));
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.evaluate(() => {
      const host = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        started: number;
      };
      const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
      host.started = 0;
      host.clawtrateFixture.invoke = (command) => {
        if (command.type === "importStart") host.started += 1;
        return invoke(command);
      };
    });
    const row = page.getByRole("option", { name: "Setting Bring your bots over, homelab" });
    for (const term of ["OpenClaw", "bring", "import"]) {
      if (!(await settingsPage(page).first().isVisible()))
        await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Search settings" }).click();
      await page.getByRole("combobox", { name: "Search", exact: true }).fill(term);
      await expect(row).toHaveAttribute("aria-selected", "true");
      await expect(sheet).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(sheet.getByRole("heading", { name: "Bring your bots over" })).toBeVisible();
      await expect(settingsPage(page).first()).toBeHidden();
      await expect(sheet.getByTestId("bring-source")).toContainText("4 bots on homelab");
      expect(await sheet.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    }
    expect(await page.evaluate(() => (window as unknown as { started: number }).started)).toBe(0);
  });

  test("a look that gets no answer says so, and Try again looks again", async ({ page }) => {
    const { sheet } = await fromMachinePage(page);
    await dropHomes(page);
    const row = sheet.getByTestId("bring-looking");
    await expect(row.getByRole("status")).toHaveText("Couldn't check for bots on homelab.");
    await expect(row.locator(".fr-shim")).toHaveCount(0);
    const release = await holdHomes(page);
    await row.getByRole("button", { name: "Try again" }).click();
    await expect(row).toHaveText("Looking on homelab…");
    await expect(row.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await release(homes(false));
    await expect(sheet.getByTestId("bring-source")).toContainText("4 bots on homelab");
    await expect(sheet.getByTestId("bring-looking")).toHaveCount(0);
  });

  test("a look again that gets no answer after nothing was found says so, with Try again", async ({
    page,
  }) => {
    const { sheet, release } = await fromMachinePage(page);
    // OpenClaw there has no bots: nothing to show, so the sheet says none were found.
    await answers(page, { importPreview: { [OC]: { product: "openclaw", bots: [] } } });
    await release(homes(false));
    const row = sheet.getByTestId("bring-looking");
    await expect(row).toHaveText("No bots found in OpenClaw on homelab.");
    // Opened again, the look gets no answer: that's not "nothing found".
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await holdHomes(page);
    if (await settingsPage(page).first().isVisible()) await page.keyboard.press("Escape");
    await openFromSettings(page);
    await expect(sheet.getByTestId("bring-looking")).toHaveText("Looking on homelab…");
    await dropHomes(page);
    await expect(sheet.getByTestId("bring-looking").getByRole("status")).toHaveText(
      "Couldn't check for bots on homelab.",
    );
    await expect(
      sheet.getByTestId("bring-looking").getByRole("button", { name: "Try again" }),
    ).toBeVisible();
  });

  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));

      test("a look that finds no home says so, never blank, and names no product", async ({
        page,
      }) => {
        const { sheet, release } = await fromMachinePage(page);
        await release([]);
        await expect(sheet.getByTestId("bring-looking")).toHaveText("No bots found on homelab.");
        await expect(sheet.locator(".fr-shim")).toHaveCount(0);
        await picture(page, `bring-bots-over-none-found-dark-${size.name}.png`);
      });

      test("a look with no answer in its time says so, with Try again", async ({ page }) => {
        await page.clock.install({ time: NOW });
        const { sheet } = await fromMachinePage(page);
        const row = sheet.getByTestId("bring-looking");
        await expect(row).toHaveText("Looking on homelab…");
        await page.clock.runFor(LOOK_WAIT_MS);
        await expect(row.getByRole("status")).toHaveText("Couldn't check for bots on homelab.");
        await expect(row.getByRole("button", { name: "Try again" })).toBeVisible();
        await picture(page, `bring-bots-over-no-answer-dark-${size.name}.png`);
      });
    });
  }
});

test.describe("Bring your bots over, read again as the sheet opens", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("a row read again says it is looking, and wakes with its count", async ({ page }) => {
    const shown = await firstRun(page, "dark", { hermes: false });
    await expect(shown.getByTestId("bring-found")).toContainText("Found 4 in OpenClaw");
    const release = await holdHomes(page);
    // Opening the sheet reads again: the row from the last read waits, and says so.
    await shown.getByRole("button", { name: "Bring them over" }).click();
    const sheet = page.getByTestId("bring-bots-over");
    const row = sheet.getByTestId("bring-source");
    await expect(row.locator(".fr-shim")).toHaveText("Looking…");
    await expect(row.getByRole("button", { name: "Bring over" })).toBeDisabled();
    await picture(page, "bring-bots-over-row-looking-dark-1440.png");
    await release(homes(false));
    await expect(row).toContainText("4 bots on this Mac");
    await expect(row.locator(".fr-shim")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Bring over" })).toBeEnabled();
  });
});
