// The iOS app in the Simulator, driven by Maestro against a development gateway
// instance of the run's own (`pnpm mobile:check`). One session with the app,
// in order: the first launch and its failures, pairing (expired, rejected,
// approved), Home, a bot's tasks, reading, a live run, a dropped connection,
// the largest text size, and Settings with the app switcher and a reinstall.
// Each title starts with the parity rows it proves on iOS.

import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AVATAR_BALL,
  AVATAR_COLORS,
  choiceFromPicture,
  FAST_MODE_COST,
  noFastModeWords,
  SHELLFOLK_CREAM,
  avatarScene,
  avatarVariation,
  defaultAvatar,
  firstChoice,
  INTERACTIVE_SCOPES,
  pictureWithChoice,
  plainPreview,
  READ_AGAIN_TRIES,
  DISCOVERY_NOT_READY,
  LIVE_UPDATES_NOT_STARTED,
  NEEDS_A_JOB,
  DRAFT_DISCARD_EMOJI,
  draftLength,
  draftLengthWords,
  MAX_TEXT_BLOCK_CHARS,
  splitDrafts,
  parseSidebar,
  parseThreadLinkMarkdown,
  SIDEBAR_PREF_KEY,
  threadLinkMarkdown,
  THREAD_LINK_PREFIX,
  THREAD_LINK_WORDS,
  type AvatarChoice,
  type Task,
} from "@clawtrate/core";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  CONNECT_WORDS,
  ENGINE_CODE_WORDS,
  ENGINE_CONNECT_WORDS,
  pairingLede,
  PRODUCT_NAME,
  scopeWords,
  SETUP_CODE_WORDS,
  SLOGAN,
} from "../src/presentation/connect-words.ts";
import { ENSEMBLE } from "../src/presentation/ensemble.ts";
import { noTasksBody, TASK_WORDS } from "../src/presentation/summary.ts";
import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { DETAIL_TOGGLE_SLOP, STRIP_HEIGHT } from "../src/presentation/strip.ts";
import { sentPictureAlt } from "../src/presentation/sent-files.ts";
import { BOT_FILE_WORDS } from "../src/presentation/bot-files.ts";
import {
  ATTACH_PDF_PATH,
  ATTACH_TEXT_PATH,
  reviewsDraftPdf,
} from "../../../tools/dev-gateway/src/scripted-files.ts";
import { JOB_ROW, MADE_SETUP_ASK, NOT_SET_YET } from "../../../packages/ui/src/bots/setup-ask.ts";
import { rowTime } from "../../../packages/ui/src/format.ts";
import { reactionName } from "../../../packages/ui/src/message-words.ts";
import { DETAIL_SHOWN_CHARS, detailText } from "../../../packages/ui/src/strip-detail.ts";
import { addressWords, MACHINE_WORDS, SETTINGS_WORDS } from "../src/presentation/gateway-state.ts";
import { WebSocket, WebSocketServer } from "ws";
import { decodePng, encodePng } from "../../../tools/brand/src/png.ts";
import { checkPicture, pictureInHistory } from "./bot-pictures.ts";
import { checkCreaturePreview } from "./creature-preview.ts";
import {
  duoPosture,
  duoTouchTool,
  foldTool,
  hasDuoLabel,
  scrollDuoUntilVisible,
  stopDuoTouch,
  tapDuo,
  waitForDuoLabels,
} from "./duo-posture.ts";
import { issuedPath } from "../../../packages/core/src/pictures.ts";
import { instanceForm, openInstance } from "../../../tools/dev-gateway/src/cli.ts";
import {
  IMAGE_PROMPT,
  SEND_PICTURE_TEXT,
  SEND_PICTURE_AFTER,
} from "../../../tools/dev-gateway/src/scenarios.ts";
import { scriptedPicture } from "../../../tools/dev-gateway/src/scripted-images.ts";
import { trailMap } from "../../../tools/dev-gateway/src/seed-files.ts";
import { LOOKED_AT_TEXT } from "../../../tools/dev-gateway/src/scenarios.ts";
import { MAIN_BOT, SHELL_BOT } from "../../../tools/dev-gateway/src/seed-data.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { TASKS_FAILED } from "../src/lists.ts";
import { SAMPLE_REPLY } from "../src/sample-bots.ts";
import { SAMPLE_ROW_PROOF_ARG } from "../src/sample-bot-data.ts";
import { SETUP_CODE_PROOF_ARG } from "../src/setup-code.ts";
import { CHAT_HEADER_FADE } from "../src/presentation/chat-header-layout.ts";
import { LINK_WORDS } from "../src/markdown.ts";
import { DARK, LIGHT, SIZE_TOKENS, TOUCH } from "../src/theme/tokens.ts";
import {
  activate,
  APP_LOG_TOTAL_MS,
  attemptsNotice,
  appLog,
  appLogRecords,
  backInFront,
  backWhereItWas,
  closeWithin,
  containerHits,
  countAttempts,
  devGateway,
  devices,
  displays,
  env,
  expectNoLogTokens,
  frame,
  gatewayCall,
  holdUntilShown,
  infoPlist,
  inject,
  keepAppWarnings,
  launch,
  layout,
  lookWords,
  leaving,
  lit,
  measuredWindows,
  moves,
  near,
  notSee,
  openclaw,
  operator,
  relay,
  pasteboard,
  setPasteboard,
  simctlOnce,
  protectedFront,
  Proxy,
  quit,
  reconnecting,
  reduceMotion,
  reinstall,
  retriedAtOnce,
  RETRY_AT_ONCE_MS,
  running,
  rgb,
  ROW_TIME,
  screen,
  screenText,
  sharedFolders,
  scrollTo,
  see,
  shoot,
  stampPattern,
  steps,
  still,
  stillWords,
  switcherSnapshot,
  tap,
  backToBots,
  chatAction,
  chatTasks,
  openBotTasks,
  tapsTaken,
  tapUntilGone,
  tapUntilShown,
  textSize,
  timedAppLog,
  transcriptLinkTap,
  typeInto,
  until,
  waitFor,
  waitForLayout,
  waitGone,
  whereAre,
  withSetupCode,
  workspaceFor,
  type RelayFrame,
  type ReportLine,
  type Selector,
  type Step,
} from "./harness.ts";
import { loadOrTryAgain, triedAgain } from "./held-runs.ts";
import { PAIRING, startsOnItsOwn } from "./jobs.ts";
import { MODEL_REFUSED_LINE } from "../../../packages/engine/src/turns/runner.ts";
import { EngineProxy } from "./engine-proxy.ts";
import {
  ENGINE_CHANGER,
  ENGINE_ASKER,
  ENGINE_COMPUTER,
  ENGINE_DRAFTER,
  ENGINE_DRAFT_REPLY,
  ENGINE_FILED,
  ENGINE_FILER,
  ENGINE_NOTER,
  ENGINE_PONDERER,
  ENGINE_READER,
  ENGINE_LONG_ASKER,
  ENGINE_LONG_END,
  ENGINE_LONG_REPLY,
  ENGINE_REFUSER,
  ENGINE_REPLY,
  ENGINE_ROUTE,
  ENGINE_TALKER,
  ENGINE_TRIP_NAME,
  ENGINE_WORKING,
  ENGINE_HAND_OVER,
  engineBotNamed,
  engineBots,
  engineBotName,
  engineCommand,
  engineFile,
  engineHandedFiles,
  engineHandOver,
  engineInstruction,
  engineLateReply,
  engineLink,
  engineMadeLines,
  engineMessages,
  engineQueuedRounds,
  ENGINE_ROUNDS,
  engineMessagedBot,
  ENGINE_PASSED,
  ENGINE_MADE,
  ENGINE_RENAMED,
  enginePicture,
  engineReactions,
  engineIdOf,
  engineRemoveBots,
  engineRemoveSubscription,
  engineRequests,
  engineSend,
  engineSendFiles,
  engineSent,
  engineSkill,
  engineSkills,
  engineSkipQuestions,
  engineSubscription,
  engineGoOn,
  engineBotRoutines,
  engineRoutine,
  engineHeld,
  ENGINE_LATE,
  ENGINE_BRIEF,
  engineNewTask,
  engineTask,
  engineTaskEffort,
  engineTasks,
  ENGINE_HOLDER,
  HELD_FIRST,
  HELD_GROWN,
  heldDone,
  engineBotSettings,
  engineTaskPlace,
  engineTaskSettings,
  engineModel,
  engineNotes,
  engineSetPicture,
  engineStop,
  engineWorking,
  HANDED,
  OWN_SKILL,
  SKILLS_IN_THE_WAY,
  refusedLink,
  revokeDevices,
  ENGINE_APPROVER,
  ENGINE_TO_APPROVE,
  ENGINE_BED,
  ENGINE_FOLDER,
  ENGINE_INSTRUCTIONS,
  ENGINE_LOOKED,
  ENGINE_LOOKER,
  ENGINE_WORK_ASKER,
  ENGINE_WORKED,
  ENGINE_WORKER,
  engineLeave,
  ENGINE_THINKER,
  ENGINE_THOUGHT,
  ENGINE_THOUGHT_REPLY,
  ENGINE_LATE_ASKER,
  engineQuestionOpen,
} from "./engine-fixture.ts";
import { linkOnSimulator, opensInSafari, SAFARI } from "./link-tap.ts";
import { instanceReads, ranOn } from "./openclaw-version.ts";

type SessionRow = {
  key: string;
  sessionId?: string;
  agentId?: string;
  label?: string;
  derivedTitle?: string;
  updatedAt?: number | null;
  lastInteractionAt?: number;
  lastActivityAt?: number;
  createdAt?: number;
  lastMessagePreview?: string;
  archived?: boolean;
  isMain?: boolean;
  hasActiveRun?: boolean;
  status?: string;
  totalTokens?: number;
  contextTokens?: number;
  totalTokensFresh?: boolean;
};

const SESSION_LIST = {
  limit: 500,
  includeDerivedTitles: true,
  includeLastMessage: true,
  excludeCron: true,
  excludeSubagents: true,
};

async function sessions(): Promise<SessionRow[]> {
  return (
    await gatewayCall<{ sessions: SessionRow[] }>("sessions.list", SESSION_LIST)
  ).sessions.filter((row) => !row.archived);
}

/** A task of the check's own, made on the gateway. */
async function gatewayTask(botId: string, label: string): Promise<{ key: string; title: string }> {
  const suffix = Math.random().toString(16).slice(2, 6);
  const title = `${label} ${suffix}`;
  const key = `agent:${botId}:ios-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${suffix}`;
  await gatewayCall("sessions.create", { key, agentId: botId, label: title });
  return { key, title };
}

/** How long a bot's first run in a job may take on the gateway, with nothing waiting for it. */
const FIRST_RUN_S = 600;
/** The bots that have run in this job. */
const ran = new Set<string>();
/**
 * A bot's first run in this job, on the gateway and to its end, in a task of its own: the gateway
 * loads what that bot's runs need first, and on a busy hosted runner a run stood at "Gathering
 * context" for three minutes before its model was asked. Its time is said in the run's report.
 */
async function firstRun(
  botId: string,
  annotate: (message: string, type?: string) => Promise<unknown>,
) {
  if (ran.has(botId)) return;
  const { key } = await gatewayTask(botId, "First run");
  const started = Date.now();
  try {
    await openclaw([
      "agent",
      "--agent",
      botId,
      "--session-key",
      key,
      "--message",
      "Hello",
      "--thinking",
      "low",
      "--timeout",
      String(FIRST_RUN_S),
      "--json",
    ]);
  } finally {
    await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
  }
  ran.add(botId);
  await annotate(
    `${botId}'s first run on the gateway took ${Math.round((Date.now() - started) / 1000)} s, the command and its task included.`,
  );
}

/** `bot`'s working avatar on Home, if `shown` has one: an `avatar-working` in the bot's row. */
function workingAvatar(shown: Awaited<ReturnType<typeof layout>>, bot: string) {
  const row = shown.get(`bot-${bot}`)?.[0];
  return (
    row &&
    shown
      .get("avatar-working")
      ?.find((b) => b.y1 >= row.y1 - 4 && b.y2 <= row.y2 + 4 && b.x1 >= row.x1)
  );
}

/**
 * Fails unless `bot`'s avatar moves in `region` (`moves`). A look that saw no motion says what it
 * saw and whether the avatar was still working on screen afterwards (#500). Each look is noted.
 */
async function expectMoving(
  bot: string,
  region: { x1: number; y1: number; x2: number; y2: number },
  pointsWide: number,
  note: (line: string) => void,
) {
  const look = await moves(region, pointsWide);
  note(lookWords(look));
  if (look.answer === "still")
    throw new Error(stillWords(look, workingAvatar(await layout(), bot) !== undefined));
}

/** The visible part of each bubble in a chat, in screen points. */
function chatBubbles(at: Awaited<ReturnType<typeof layout>>) {
  const view = at.get("transcript")![0]!;
  const shown = (id: string) => {
    const box = at.get(id)!.find((b) => Math.min(b.y2, view.y2) - Math.max(b.y1, view.y1) > 30)!;
    return { ...box, y1: Math.max(box.y1, view.y1), y2: Math.min(box.y2, view.y2) };
  };
  const user = shown("turn-user");
  const bot = shown("turn-bot");
  const width = view.x2;
  expect(user.x2).toBeGreaterThan(width - 24);
  expect(user.x1).toBeGreaterThan(width * 0.2);
  expect(bot.x1).toBeLessThan(24);
  expect(bot.x2).toBeLessThan(width * 0.9);
  return { view, width, user, bot };
}

/**
 * Whether the row of creatures stands at the foot of a connection screen:
 * their colours fill the bottom band of the screen. They are decoration,
 * hidden from VoiceOver, so they are found by their pixels.
 */
async function creaturesAtFoot(screenId: string): Promise<boolean> {
  const view = (await layout()).get(screenId)![0]!;
  const pixel = screen(view.x2);
  const colours = ENSEMBLE.map(({ choice }) => rgb(AVATAR_COLORS[choice.color]));
  let hits = 0;
  for (let y = view.y2 - 56; y < view.y2 - 4; y += 4)
    for (let x = 4; x < view.x2 - 4; x += 4)
      if (colours.some((colour) => near(pixel(x, y), colour, 10))) hits += 1;
  return hits > 100;
}

const hostOf = (url: string) => url.replace(/^ws:\/\//, "");
/** What a first pairing at a protected address asks for: the interactive tier, in its order. */
const INTERACTIVE = [...INTERACTIVE_SCOPES];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * How long a scroll in a chat's transcript may take (#570). What it looks for can be several
 * screens away, and on a hosted runner each look, swipe and settle takes about 16 s (#1050), so
 * `scrollTo`'s 30 s fits one swipe. 180 s fits ten, as for the largest text size. A scroll stops
 * once its target is in view, so a passing check takes no longer.
 */
const TRANSCRIPT_SCROLL_MS = 180_000;

/** Maestro can see an element behind the floating header. Bring it down before pressing it. */
const scrollToChat = (selector: Selector, direction: "UP" | "DOWN", ms = 30_000): Step[] => [
  ...(direction === "DOWN" ? [scrollTo(selector, direction, ms)] : []),
  { scrollUntilVisible: { element: selector, direction: "UP", timeout: ms, centerElement: true } },
  still,
];
/**
 * How long a scroll may take while the text is at its largest size. Each row is then several
 * times taller, so reaching a row takes several times as many swipes, and on a hosted runner
 * each look, swipe and settle takes about four times as long as locally (#541). Like the
 * licenses step's five swipes, these scrolls get 180 s instead of `scrollTo`'s 30 s.
 */
const LARGEST_TEXT_SCROLL_MS = 180_000;
/**
 * How long a scroll in the Settings sheet may take. The sheet is a little taller than the screen,
 * so each of its rows is a swipe or two away. Maestro looks before each swipe and not after the
 * last, so one swipe takes two looks, and on a hosted runner each look, swipe and settle takes
 * about 16 s (#1050). `scrollTo`'s 30 s left no room for a slow look: F-519 ran out with the row
 * already in view (#774). 120 s fits two swipes, three looks, at 40 s a cycle, about ten times the
 * local pace. A scroll stops once its row is in view, so a passing check takes no longer.
 */
const SETTINGS_SCROLL_MS = 120_000;

const openSettings = [tap({ id: "settings-button" }), waitFor({ id: "settings" }, 20_000)];

/** The system's dialog for notifications. */
const ASKING = { text: ".*Would Like to Send You Notifications.*" };

/** The notifications' sender, standing in on loopback: whatever registers gets an address. */
async function standInSender() {
  const sender = createServer((request, response) => {
    request.resume();
    request.on("end", () =>
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ address: "address-1" })),
    );
  });
  await new Promise<void>((resolve) => sender.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => sender.close(() => resolve())));
  return `http://127.0.0.1:${(sender.address() as { port: number }).port}`;
}
const gatewayDetails = [
  tap({ id: "gateway-details-open" }),
  waitFor({ id: "gateway-details" }, 20_000),
];
const openSavedGateways = [
  ...openSettings,
  ...gatewayDetails,
  tap({ id: "gateways-open" }),
  waitFor({ id: "gateways" }, 20_000),
];
const openConversationSettings = [
  ...openSettings,
  scrollTo({ id: "conversation-open" }, "DOWN", SETTINGS_SCROLL_MS),
  tap({ id: "conversation-open" }),
  waitFor({ id: "settings-conversation" }, 20_000),
];
/**
 * How long iOS's share sheet may take to fill in, and each part of its header after it. On a loaded
 * runner it took most of a minute (#963), and once its empty frame was up for over a minute with
 * nothing drawn in it (#1201). So it gets three times the minute it had.
 */
const SHARE_SHEET_MS = 180_000;

/**
 * How far a switcher snapshot is from the privacy cover: its pixels off the background, at the
 * mark's rounded edge and inside the mark. Null when its corner is neither cover background.
 */
function fromCover({ data, width, height }: Awaited<ReturnType<typeof switcherSnapshot>>) {
  // SplashBoard can save either appearance's snapshot.
  const corner = [data[0]!, data[1]!, data[2]!];
  const bg = [rgb(LIGHT.bg), rgb(DARK.bg)].find((color) => near(corner, color, 4));
  if (!bg) return null;
  const mark = decodePng(readFileSync(join(import.meta.dirname, "../assets/logo-mark.png")));
  const left = Math.floor((width - mark.width) / 2);
  const top = Math.floor((height - mark.height) / 2);
  // UIKit rounds the 56-point mark with a 16-point corner radius.
  const radius = (16 / 56) * mark.width;
  let background = 0;
  let edge = 0;
  let inMark = 0;
  for (let i = 0; i < data.length; i += 4) {
    const color = [data[i]!, data[i + 1]!, data[i + 2]!];
    const x = ((i / 4) % width) - left;
    const y = Math.floor(i / 4 / width) - top;
    if (data[i + 3] !== 255) {
      background += 1;
      continue;
    }
    if (x < 0 || y < 0 || x >= mark.width || y >= mark.height) {
      if (!near(color, bg, 4)) background += 1;
      continue;
    }
    const offset = (y * mark.width + x) * 4;
    const cornerX = Math.max(radius - x - 0.5, x + 0.5 - (mark.width - radius), 0);
    const cornerY = Math.max(radius - y - 0.5, y + 0.5 - (mark.height - radius), 0);
    const distance = Math.hypot(cornerX, cornerY) - radius;
    if (distance >= 2) {
      if (!near(color, bg, 4)) background += 1;
      continue;
    }
    const delta = bg.map((value, channel) => mark.data[offset + channel]! - value);
    const alpha = mark.data[offset + 3]! / 255;
    if (distance > -2) {
      // UIKit varies the coverage of antialiased edges. Fit one alpha for all
      // three channels and allow only a blend of the mark and its background.
      const contrast = delta.reduce((sum, channel) => sum + channel * channel, 0);
      const projection = delta.reduce(
        (sum, channel, index) => sum + (color[index]! - bg[index]!) * channel,
        0,
      );
      const coverage = contrast === 0 ? 0 : Math.max(0, Math.min(alpha, projection / contrast));
      const blended = bg.map((value, channel) => value + delta[channel]! * coverage);
      if (!near(color, blended, 16)) edge += 1;
      continue;
    }
    const blended = bg.map((value, channel) => value + delta[channel]! * alpha);
    if (!near(color, blended, 16)) inMark += 1;
  }
  return { background, edge, inMark, markPixels: mark.width * mark.height };
}

function expectSwitcherCover(snapshot: Awaited<ReturnType<typeof switcherSnapshot>>) {
  const off = fromCover(snapshot);
  if (!off) throw new Error("The snapshot corner does not match either cover background.");
  expect(off.background).toBe(0);
  expect(off.edge).toBe(0);
  // The snapshot's colour conversion can change a few pixels inside the mark.
  expect(off.inMark).toBeLessThan(off.markPixels * 0.002);
}

/** The snapshot shows the app, not the cover: far more than the mark differs from a blank page. */
function expectNoCover(snapshot: Awaited<ReturnType<typeof switcherSnapshot>>) {
  const off = fromCover(snapshot);
  if (off) expect(off.background).toBeGreaterThan(snapshot.width * snapshot.height * 0.01);
}

let proxy: Proxy;
/** The gateway as the app reaches it: through the check's proxy, which can drop it. */
let gateway = "";
let deviceId = "";
let started = 0;
/** Which OpenClaw this job runs on, read once from the gateway and said once (#1115). */
let openclawRun: Promise<ReportLine> | null = null;
const LATER_NOTE = "A later note from the check.";
const FAR_CELL = "Far corner";
const WIDE_TABLE = [
  `| ${Array.from({ length: 9 }, (_, i) => `Column ${i + 1} heading`).join(" | ")} |`,
  `| ${Array.from({ length: 9 }, () => "---").join(" | ")} |`,
  `| ${Array.from({ length: 9 }, (_, i) => (i === 8 ? "Last near" : `A long value in column ${i + 1}`)).join(" | ")} |`,
  `| ${Array.from({ length: 9 }, (_, i) => (i === 8 ? FAR_CELL : `Another long value ${i + 1}`)).join(" | ")} |`,
].join("\n");
const LONG_MESSAGE = "This line repeats to make a message longer than a block may be. ".repeat(
  Math.ceil(MAX_TEXT_BLOCK_CHARS / 64) + 4,
);
const HIDDEN_LINK_TEXT = "the quarterly report on heating costs";
const HIDDEN_LINK = `[${HIDDEN_LINK_TEXT}](https://example.com/report)`;
/** An address on the person's own network, built from its parts (test/addresses.test.ts). */
const ROUTER = [192, 168, 1, 1].join(".");
const LOCAL_LINE = `Check [the router's settings](http://${ROUTER}/) first.`;
/** A host with a Cyrillic letter in place of a Latin "a", and its ASCII form. */
const LOOKALIKE_HOST = { written: "b\u0430nk.example", ascii: "xn--bnk-6cd.example" };
const LOOKALIKE_HOST_LINE = `Then sign in at https://${LOOKALIKE_HOST.written}/login.`;
const MAIL_LINE = "Write [to the team](mailto:someone@example.com) for a copy.";
/**
 * What follows a link's text, as a pattern: a space and its words in parentheses, which the app
 * isolates left to right (U+2066 to U+2069). The driver may or may not report the marks.
 */
const beside = (words: string) => ` \\u2066?\\(${words}\\)\\u2069?`;
let browserUrl = "";
/**
 * The listener's GETs by path, each with whether it carried a credential. A link tapped once more
 * (link-tap.ts) can ask for its page twice, so each GET is kept.
 */
const browserGets = new Map<string, Array<{ hasAuthorization: boolean; hasCookie: boolean }>>();
/** Each GET the listener had for `path`. */
const getsFor = (path: string) => browserGets.get(path) ?? [];
/** What each GET for a link carries: neither credential, however many taps opened it. */
const withoutCredentials = (path: string) =>
  getsFor(path).map(() => ({ hasAuthorization: false, hasCookie: false }));
let browserRequests = 0;
/** A link on the listener whose text differs from its address only in the path's case. */
const lookalike = () => ({
  text: browserUrl.replace("/clawtrate-link-check", "/Notes"),
  url: browserUrl.replace("/clawtrate-link-check", "/notes"),
});
const browser = createServer((req, res) => {
  browserRequests += 1;
  if (req.method === "GET" && (req.url === "/clawtrate-link-check" || req.url === "/notes")) {
    browserGets.set(req.url, [
      ...getsFor(req.url),
      {
        hasAuthorization: req.headers.authorization !== undefined,
        hasCookie: req.headers.cookie !== undefined,
      },
    ]);
  }
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Clawtrate link check");
});

beforeAll(async () => {
  keepAppWarnings();
  started = Date.now();
  // The checks on the engine have no gateway.
  if (env.engine) return;
  // Read while the rest is set up; it never throws.
  openclawRun = ranOn(instanceReads());
  proxy = new Proxy(Number(new URL(env.gateway).port));
  gateway = await proxy.start();
  await new Promise<void>((resolve, reject) => {
    browser.once("error", reject);
    browser.listen(0, "127.0.0.1", resolve);
  });
  const address = browser.address();
  if (!address || typeof address === "string") throw new Error("No browser fixture address");
  browserUrl = `http://127.0.0.1:${address.port}/clawtrate-link-check`;
});

afterAll(async () => {
  textSize("large");
  await proxy?.stop();
  browser.closeAllConnections();
  await new Promise<void>((resolve) => browser.close(() => resolve()));
});

// A run without the pairing check (one of CI's jobs, jobs.ts) pairs first, as that check does.
beforeEach(async ({ task, annotate }) => {
  // The job's first check says which OpenClaw the job ran on: a notice on CI, a line in the log.
  if (openclawRun) {
    const line = await openclawRun;
    openclawRun = null;
    console.log(line.message);
    await annotate(line.message, line.type);
  }
  // On the engine there is no gateway to pair with: each check there launches the app itself.
  if (!env.engine && !deviceId && !startsOnItsOwn(task.name)) await pairedSession();
}, 15 * 60_000);
// A check that set the app up itself leaves it on another gateway, with a new identity: the next
// check pairs again. The pairing check alone ends in the paired session.
afterEach(({ task }) => {
  if (startsOnItsOwn(task.name) && !task.name.startsWith(PAIRING)) deviceId = "";
});

/** Another device of the same user, for reading back and changing the shared arrangement. */
async function arrangementDevice(name: string) {
  const other = await operator(name, ["operator.read", "operator.write"]);
  onTestFinished(() => other.close());
  const read = async () => {
    const held = await other.request<{ status: string; entries?: Record<string, unknown> }>(
      "users.prefs.get",
      {
        keys: [SIDEBAR_PREF_KEY],
      },
    );
    expect(held.status).toBe("ok");
    return held.entries?.[SIDEBAR_PREF_KEY] ?? null;
  };
  const keep = async (value: unknown, expected: unknown) => {
    const answer = await other.request<{ status?: string }>("users.prefs.set", {
      entries: { [SIDEBAR_PREF_KEY]: value },
      expectedEntries: { [SIDEBAR_PREF_KEY]: expected },
    });
    expect(answer.status).toBe("ok");
  };
  return { read, keep, other };
}

/** Pair a fresh phone with write access to the check's protected gateway. */
async function pairWritingPhone(url: string) {
  launch({ fresh: true, devGateway: url });
  await steps("arrangement-connect", [
    waitFor({ id: "welcome" }),
    tap({ id: "connect-a-gateway" }),
    ...typeAddress(url, env.token),
    waitFor({ id: "pairing" }, 90_000),
  ]);
  const phone = await until("the app's pairing request", async () =>
    (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
  );
  devGateway("approve");
  return phone;
}

describe("the iOS app", () => {
  it(
    "on the engine: F-001 F-263: on iPhone, the first screen is the welcome with the mark, the tagline, the version and the setup-code choices, and a machine on another version gets a notice naming it whose Try again repeats only the hello",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"))
        .expo as { version: string };
      const computer = ENGINE_COMPUTER;
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: "joined" });
        await steps("engine-welcome", [
          waitFor({ id: "welcome" }, 120_000),
          see({ id: "mark" }),
          see({ id: "brand-title", text: lit(PRODUCT_NAME) }),
          see(lit(SLOGAN)),
          see(lit(SETUP_CODE_WORDS.title)),
          see({ id: "scan-setup-code", text: lit(SETUP_CODE_WORDS.scan) }),
          see({ id: "paste-setup-code", text: lit(SETUP_CODE_WORDS.paste) }),
          see(lit(SETUP_CODE_WORDS.hint)),
          see({ id: "try-sample-bots", text: "Try sample bots" }),
          see({ id: "connect-foot", text: lit(`${PRODUCT_NAME} ${version}`) }),
          // Nothing saved to reconnect to.
          notSee({ id: "reconnect-saved" }),
        ]);
        // The creatures stand at the foot, on a screen tall enough for them.
        expect(await creaturesAtFoot("welcome")).toBe(true);
        await shoot("engine-welcome", "dark");

        // Joined through a proxy of the check's own: once it is cut, a machine on another version
        // answers there and refuses the phone's hello for its protocol.
        const proxy = new Proxy(Number(new URL(engine.url).port));
        await proxy.start();
        onTestFinished(() => proxy.stop());
        // The joins check counts the devices it lets in: this one goes once the check ends.
        onTestFinished(async () => void (await revokeDevices(engine.url, engine.credential)));
        const through = new URL(engine.url);
        through.port = String(proxy.port);
        const link = await engineLink(engine.url, engine.credential, through.host);
        await withSetupCode("engine-versions-join", link, () =>
          steps("engine-versions-join", [
            tap({ id: "paste-setup-code" }),
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
            waitFor({ id: "home" }, 120_000),
          ]),
        );
        await proxy.cut();
        const frames: { t?: unknown }[] = [];
        const other = new WebSocketServer({ host: "127.0.0.1", port: proxy.port });
        onTestFinished(
          () =>
            new Promise<void>((resolve) => {
              for (const client of other.clients) client.terminate();
              other.close(() => resolve());
            }),
        );
        await new Promise<void>((resolve, reject) => {
          other.once("listening", resolve);
          other.once("error", reject);
        });
        other.on("connection", (socket) =>
          socket.on("message", (data) => {
            frames.push(JSON.parse(String(data)) as { t?: unknown });
            socket.send(JSON.stringify({ t: "refused", reason: "protocol" }));
            socket.close();
          }),
        );
        launch({ engine: "joined" });
        await steps("engine-versions", [
          waitFor({ id: "protocol-notice" }, 120_000),
          see(lit(ENGINE_CONNECT_WORDS.versions(computer))),
          see({ id: "protocol-lede", text: lit(ENGINE_CONNECT_WORDS.versionsLine) }),
          see({ id: "protocol-retry", text: lit(CONNECT_WORDS.tryAgain) }),
          scrollTo(
            { id: "use-another-machine", text: lit(ENGINE_CONNECT_WORDS.useAnother) },
            "DOWN",
          ),
        ]);
        await shoot("engine-versions", "dark");
        // Try again repeats the hello, and only the hello: nothing else reaches the machine.
        const before = frames.length;
        expect(before).toBeGreaterThanOrEqual(1);
        await steps("engine-versions-retry", [
          scrollTo({ id: "protocol-retry" }, "UP"),
          tap({ id: "protocol-retry" }),
        ]);
        await until("a second hello", async () => frames.length > before);
        await steps("engine-versions-still", [waitFor({ id: "protocol-notice" }, 60_000)]);
        expect(new Set(frames.map((frame) => frame.t))).toEqual(new Set(["hello"]));
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it("F-002 F-003 F-009: on iPhone, a read-only pairing lists the read scope this device signed with the dev tool's approve command to copy, an expired request and a rejected one are no longer pending, and approval opens Home by itself", async () => {
    launch({ fresh: true, devGateway: gateway });
    await steps("connect", [
      waitFor({ id: "welcome" }),
      tap({ id: "connect-a-gateway" }),
      ...typeAddress(gateway, env.token),
    ]);
    const first = await until("the app's pairing request", async () =>
      (await devices()).pending.find((request) => request.displayName === "Clawtrate iPhone"),
    );
    // The gateway was asked for read access and nothing more.
    expect(first.scopes).toEqual(["operator.read"]);
    deviceId = first.deviceId!;
    const command = `pnpm dev-gateway approve --instance ${env.instance}`;
    // From the top down; on a screen shorter than the list (iPhone Duo folded) the
    // steps scroll to what they look at, and on an iPhone nothing needs to scroll.
    await steps("pairing", [
      waitFor({ id: "pairing" }, 90_000),
      see(lit(CONNECT_WORDS.approveTitle)),
      see({ id: "mark", text: PRODUCT_NAME }),
      see({ id: "approve-command", text: lit(command) }),
      notSee(".*openclaw devices approve.*"),
      tap({ id: "copy-command" }),
      waitFor({ id: "copy-status", text: lit(CONNECT_WORDS.copied) }, 30_000),
      scrollTo({ id: "setup-step-0", text: lit(`Connected to ${hostOf(gateway)}`) }, "DOWN"),
      scrollTo({ id: "setup-step-1", text: `${lit(CONNECT_WORDS.waiting)}.*` }, "DOWN"),
      scrollTo({ id: "setup-step-2", text: "Load bots" }, "DOWN"),
      scrollTo(
        { id: "scope-operator.read", text: lit("Read bots, tasks and conversations") },
        "DOWN",
      ),
      notSee({ id: "scope-operator.write" }),
      notSee({ id: "scope-operator.approvals" }),
      notSee({ id: "scope-operator.questions" }),
      notSee({ id: "scope-operator.admin" }),
      // The gateway's echo is what this device signed: nothing to point out.
      notSee({ id: "scopes-differ" }),
      scrollTo(
        {
          id: "connect-foot",
          text: `Request ${first.requestId!.slice(0, 8)} · this device ${deviceId.slice(0, 8)} · .*`,
        },
        "DOWN",
      ),
    ]);
    expect(pasteboard()).toBe(command);
    await shoot("pairing");
    await steps("pairing-foot", ["scroll", "scroll"]);
    expect(await creaturesAtFoot("pairing")).toBe(true);
    await steps("pairing-top", [
      scrollTo({ id: "mark" }, "UP"),
      see({ id: "copy-status", text: lit(CONNECT_WORDS.copied) }),
    ]);

    // Expiry: nothing reaches the gateway, so nothing refreshes the request, and
    // the gateway lets it go. Back in reach, the app is told of another request.
    await proxy.cut();
    await until(
      "the pending request to expire",
      async () => !(await devices()).pending.some((r) => r.requestId === first.requestId),
      9 * 60_000,
    );
    await proxy.restore();
    await steps("expired", [
      waitFor(
        { id: "connect-error-title", text: "The pairing request is no longer pending" },
        180_000,
      ),
      see({
        id: "connect-error-message",
        text: `${lit("It was rejected, or it expired before anyone approved it; the gateway does not say which.")}.*`,
      }),
    ]);
    await shoot("pairing-ended");
    // A new request says only that approval is needed, not that the device is new.
    const lede = see(lit(pairingLede(gateway)));
    await steps("after-expiry", [
      tap({ id: "try-again" }),
      waitFor({ id: "pairing" }, 90_000),
      lede,
    ]);
    const second = await until("a new pairing request", async () =>
      (await devices()).pending.find(
        (r) => r.displayName === "Clawtrate iPhone" && r.requestId !== first.requestId,
      ),
    );

    // The gateway's owner rejects it: the app can say only that it is no longer pending.
    await openclaw(["devices", "reject", second.requestId!]);
    await steps("rejected", [
      waitFor(
        { id: "connect-error-title", text: "The pairing request is no longer pending" },
        90_000,
      ),
      see({
        id: "connect-error-message",
        text: `${lit("It was rejected, or it expired before anyone approved it; the gateway does not say which.")}.*`,
      }),
      tap({ id: "try-again" }),
      waitFor({ id: "pairing" }, 90_000),
      lede,
      waitGone({ id: "connect-foot", text: `Request ${second.requestId!.slice(0, 8)} .*` }, 30_000),
    ]);
    const third = await until("a third pairing request", async () =>
      (await devices()).pending.find(
        (r) =>
          r.displayName === "Clawtrate iPhone" &&
          r.requestId !== first.requestId &&
          r.requestId !== second.requestId,
      ),
    );
    expect(third.scopes).toEqual(["operator.read"]);
    expect(third.deviceId).toBe(deviceId);

    devGateway("approve");
    await steps("opens-home", [
      waitFor({ id: "home" }, 120_000),
      waitFor({ id: "bot-pip" }, 60_000),
    ]);
    const paired = (await devices()).paired.find((d) => d.deviceId === deviceId);
    expect(paired?.scopes).toEqual(["operator.read"]);
  });

  const isDuo = process.env.CLAWTRATE_IOS_FORM === "duo";
  const canUnfold = isDuo && Boolean(foldTool);
  const idleChat = new RegExp(`^${lit(CONVERSATION_WORDS.noChat)}$`);
  const emptyChat = new RegExp(`^${lit(CONVERSATION_WORDS.emptyTitle)}$`);
  const phonePosture = isDuo ? "folded" : "iphone";
  // Capture the same screen on every display that can show it, then return to the cover.
  const shootPostures = async (name: string) => {
    if (!(await shoot())) return;
    const folded = process.env.CLAWTRATE_IOS_FORM === "duo" ? "folded" : "iphone";
    await shoot(`${name}-${folded}`);
    if (!canUnfold) return;
    try {
      for (const posture of ["upright", "wide"] as const) {
        await duoPosture(posture);
        await shoot(`${name}-${posture}`);
      }
    } finally {
      await duoPosture("folded");
    }
  };
  // The cover display's keyboard can move the picker after Maestro reads its row.
  const composerMenuTap = async (label: RegExp, row: { id: string; text: string }) => {
    if (!isDuo) return tap(row);
    const point = await until("the result to be inside the visible composer menu", async () => {
      const boxes = await layout();
      const list = boxes.get("composer-menu-list")?.[0] ?? boxes.get("composer-menu")?.[0];
      const option = boxes
        .get(row.id)
        ?.find(({ text }) => typeof text === "string" && label.test(text));
      if (!list || !option) return null;
      const top = Math.max(list.y1, option.y1);
      const bottom = Math.min(list.y2, option.y2);
      return bottom > top
        ? `${Math.round((option.x1 + option.x2) / 2)},${Math.round((top + bottom) / 2)}`
        : null;
    });
    return tap({ point });
  };

  it("F-562: on iPhone, Settings Home and chats shows and hides the gateway's own bot on Home on a read-only connection", async () => {
    const { defaultId } = await gatewayCall<{ defaultId: string }>("agents.list", {});
    const own = { id: `bot-${lit(defaultId)}` };
    const setting = { id: "gateway-bot", text: lit(SETTINGS_WORDS.gatewayBot) };
    const set = (on: boolean): Step[] => [
      ...openConversationSettings,
      see({ id: "settings-conversation", text: lit(SETTINGS_WORDS.conversation) }),
      see({ ...setting, checked: !on }),
      tap(setting),
      waitFor({ ...setting, checked: on }, 20_000),
      notSee({ id: "gateway-bot-error" }),
      tap({ id: "settings-close" }),
      waitFor({ id: "home" }, 20_000),
    ];

    const connections = proxy.connections;
    await steps("gateway-bot-show", [
      waitFor({ id: "home" }),
      notSee(own),
      ...set(true),
      waitFor(own),
    ]);
    await shoot("home-with-gateway-bot");
    await steps("gateway-bot-hide", [...set(false), waitGone(own)]);
    expect(proxy.connections).toBe(connections);
  });

  // The checks share one engine. This runs before any of them seeds a bot.
  it(
    "on the engine: F-005 F-714: one message on Home makes the first bot, then starters wait for their own messages",
    { tags: ["engine"] },
    async () => {
      if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = env.engine;
      const words = "Water the beds";
      onTestFinished(() => engineRemoveBots(url, credential, ["Juniper", "Scout"]));
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await steps("first-bot", [
        waitFor({ id: "first-bot-name", text: "Juniper" }, 120_000),
        waitFor({ id: "composer-field" }),
        { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
        { inputText: words },
        see({ id: "composer-field", text: words }),
        see({ id: "first-bot-claude" }),
        see({ id: "first-bot-codex" }),
      ]);
      await shoot("first-bot", "dark");
      await steps("first-agent", [
        tap({ id: "first-bot-codex" }),
        waitFor({ id: "first-bot-plan", text: "Your ChatGPT plan" }),
        see({ id: "send", enabled: true }),
      ]);
      await shoot("first-agent", "dark");
      await steps("first-picture", [
        tap({ id: "first-bot-picture" }),
        waitFor({ id: "creature-shellfolk" }),
      ]);
      await shoot("first-picture", "dark");
      await steps("first-send", [
        tap({ id: "first-bot-picture" }),
        tap({ id: "send", enabled: true }),
        waitFor(lit(ENGINE_REPLY), 120_000),
      ]);
      await shoot("first-chat", "dark");
      const first = await engineBotNamed(url, credential, "Juniper");
      expect(first.job).toBe("");
      const main = (await engineTasks(url, credential, first.id)).find((task) => task.isMain)!;
      expect((await engineSent(url, credential, main.key)).map((sent) => sent.text)).toEqual([
        words,
      ]);
      await steps("first-starters", [
        { swipe: { start: "1%,50%", end: "80%,50%", duration: 400 } },
        waitFor({ id: "starter-scout" }),
        tap({ id: "starter-scout" }),
        scrollTo({ id: "starters-add", text: "Add 1 bot" }, "DOWN"),
      ]);
      await shoot("first-starters", "dark");
      await steps("first-add", [tap({ id: "starters-add" }), waitFor(lit("Added"), 120_000)]);
      await shoot("first-added", "dark");
      const scout = await engineBotNamed(url, credential, "Scout");
      expect(scout.subscription).toBe(first.subscription);
      const chat = (await engineTasks(url, credential, scout.id)).find((task) => task.isMain)!;
      expect(await engineSent(url, credential, chat.key)).toEqual([]);
    },
  );

  const searchOnDuo = process.env.CLAWTRATE_IOS_FORM === "duo";
  const searchCheck = searchOnDuo
    ? "on the engine: F-622 F-693: Search opens on iPhone Duo"
    : "on the engine: on iPhone, Search opens from Home's top right with its field ready, asks the engine once typing pauses, opens a message's chat, and Back returns to the same results; Cancel empties it";
  it(searchCheck, { tags: ["engine"] }, async () => {
    // Through a proxy that reads what the app asks the engine.
    const { engine, link, launchThrough } = await cuttableEngine();
    const { url, credential } = engine;
    // Marram and its tasks go with the check, however it ends.
    onTestFinished(() => engineRemoveBots(url, credential, ["Marram"]));
    const [marram] = await engineBots(url, credential, ["Marram"]);
    const title = "Disk almost full in the potting shed";
    const asked = "Yes, clear the transcode cache.";
    await engineTask(url, credential, marram!, asked, title);
    // More tasks, each with its reply, for a long list of results.
    for (const other of ["Backups of the potting shed", "Seeds to reorder", "Weekly report"])
      await engineTask(
        url,
        credential,
        marram!,
        `Please see to the ${other.toLowerCase()}.`,
        other,
      );
    launchThrough();
    /** The searches the app asked the engine for, each by its words. */
    const searches = () =>
      link.sent.flatMap((text) => {
        const frame = JSON.parse(text) as {
          t?: string;
          kind?: string;
          payload?: { text?: string };
        };
        return frame.t === "read" && frame.kind === "messages.search" ? [frame.payload?.text] : [];
      });
    // Search opens with the keyboard up and its field focused: text typed with no tap on the field
    // goes into it. A fresh device's first keyboard shows its tip about sliding to type, closed
    // once it has come.
    const openSearch: Step[] = [
      tap({ id: "search-button", text: "Search" }),
      waitFor({ id: "search-field" }, 20_000),
      still,
      {
        runFlow: {
          when: { visible: { text: "Continue" } },
          commands: [tap({ text: "Continue" })],
        },
      },
      // The keyboard's space bar, once the tip is gone.
      waitFor({ id: "space" }, 20_000),
    ];
    await steps("engine-search-home", [
      waitFor({ id: "home" }, 120_000),
      waitFor({ id: `bot-${marram}` }, 60_000),
    ]);
    if (await shoot()) {
      const task = { id: "search-option-task:.*", text: `Task ${lit(title)},.*` };
      await steps("search-task-title", [
        ...openSearch,
        { inputText: "full" },
        see({ id: "search-field", text: "full" }),
        waitFor(task),
      ]);
      const postures = canUnfold ? (["folded", "upright", "wide"] as const) : (["folded"] as const);
      try {
        for (const posture of postures) {
          if (canUnfold) await duoPosture(posture);
          const name = searchOnDuo ? `search-task-title-${posture}` : "search-task-title";
          await steps(`${name}-visible`, [waitFor(task), still]);
          await shoot(name);
        }
      } finally {
        if (canUnfold) await duoPosture("folded");
      }
      // A long result list with the keyboard up (#2060), at its start and at its end. Dragging the
      // list puts the keyboard away, so the end is reached first and the field tapped after.
      await steps("search-long-list", [
        typeInto("search-field", "e"),
        waitFor({ id: "search-option-task:.*" }),
        waitFor({ id: "search-option-message.*" }, 30_000),
        still,
      ]);
      await shootPostures("search-keyboard-start");
      await steps("search-long-list-end", [
        {
          repeat: {
            times: 6,
            commands: [{ swipe: { start: "50%,50%", end: "50%,15%", duration: 400 } }],
          },
        },
        still,
        tap({ id: "search-field" }),
        still,
      ]);
      await shootPostures("search-keyboard-end");
      await steps("close-task-title-search", [
        tap({ id: "search-cancel" }),
        waitFor({ id: "home" }),
      ]);
    }
    // The person's message in the disk task, as VoiceOver reads its row.
    const message = {
      id: "search-option-message:.*",
      text: `Message in ${lit(title)}, from a user, .*: ${lit(asked)}`,
    };
    const before = searches().length;
    await steps("search-find", [
      ...openSearch,
      see({ id: "search-scope-all", text: "All" }),
      // Typed into the field as it opened, with no tap first.
      { inputText: "transcode" },
      see({ id: "search-field", text: "transcode" }),
      waitFor(message, 30_000),
      still,
    ]);
    // The field has been still a while. The app asks only once typing pauses: Maestro types the
    // first letter, waits, then types the rest at once, so the app may ask for "t" in that wait,
    // and then for the whole word once, last. A search on every keystroke would ask 9 times.
    await pause(2_000);
    const asks = searches().slice(before);
    expect(asks.filter((text) => text === "transcode")).toHaveLength(1);
    expect(asks.at(-1)).toBe("transcode");
    expect(asks.every((text) => text !== undefined && "transcode".startsWith(text))).toBe(true);
    expect(asks.length).toBeLessThan("transcode".length);
    await steps("search-scopes", [
      // Bots asks the engine nothing and shows no message; All shows it again.
      tap({ id: "search-scope-bots" }),
      notSee(message),
      tap({ id: "search-scope-all" }),
      waitFor(message, 20_000),
    ]);
    await shoot("search-results");
    await steps("search-open-and-back", [
      tap(message),
      waitFor({ id: "transcript" }, 30_000),
      see({ id: "title-pill", text: "Marram" }),
      // The task's own chat, which holds the message found, not the bot's main one.
      waitFor(lit(asked), 20_000),
      tap({ id: "back", text: "Back to Search" }),
      waitFor(message, 20_000),
      see({ id: "search-field", text: "transcode" }),
      tap({ id: "search-cancel" }),
      waitFor({ id: "home" }, 20_000),
      tap({ id: "search-button" }),
      waitFor({ id: "search-field" }, 20_000),
      still,
      notSee({ id: "search-field", text: "transcode" }),
      notSee(message),
      tap({ id: "search-cancel" }),
      waitFor({ id: "home" }, 20_000),
    ]);
  });

  /**
   * A proxy to the check's engine, which the check cuts and restores, and the app launched on the
   * engine through it: `launch` reads the engine's address from the check's environment.
   */
  const cuttableEngine = async () => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const link = new EngineProxy(Number(new URL(engine.url).port));
    onTestFinished(() => link.cut());
    const url = await link.start(engine.url);
    const launchThrough = () => {
      process.env.CLAWTRATE_IOS_ENGINE = url;
      try {
        launch({ fresh: true, engine: true });
      } finally {
        process.env.CLAWTRATE_IOS_ENGINE = engine.url;
      }
    };
    return { engine, link, launchThrough };
  };

  /** On the engine, reached through a proxy the check cuts: the chat and Task info keep the strip in view. */
  const chatStatus = async (duo: boolean) => {
    const { engine, link, launchThrough } = await cuttableEngine();
    const [bot] = await engineBots(engine.url, engine.credential, [duo ? "Bram" : "Quill"]);
    const key = await engineTask(
      engine.url,
      engine.credential,
      bot!,
      "Show your work",
      "Workspace check",
    );
    launchThrough();
    await steps("chat-status-connected", [
      waitFor({ id: "home" }, 120_000),
      waitFor({ id: `bot-${bot}` }, 60_000),
      ...openBotTasks(bot!),
      waitFor({ id: `bot-tasks-${bot}` }),
      waitFor({ id: `task-${lit(key)}` }),
      tap({ id: `task-${lit(key)}` }),
      waitFor(lit(ENGINE_REPLY), 120_000),
      // The turn has ended before the connection is cut.
      waitGone({ id: "stop" }),
      see({ id: "turn-bot" }),
      notSee({ id: "status-strip" }),
      notSee({ id: "shortened-note" }),
      notSee({ id: "reply-ellipsis" }),
      notSee({ id: "reply-show-all" }),
    ]);
    await shoot("chat-whole-reply");
    await link.cut();
    try {
      await steps("chat-status-dropped", [waitFor({ id: "status-strip" })]);
      const checkStrip = async () => {
        const at = await layout();
        const strips = at.get("status-strip") ?? [];
        expect(strips).toHaveLength(1);
        expect(strips[0]!.y2).toBeLessThanOrEqual(at.get("transcript")![0]!.y1);
      };
      await checkStrip();
      if (duo) await shoot("duo-chat-strip-folded");
      if (duo && canUnfold) {
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            // Maestro can clip the inner display's hierarchy to the outer display's bounds.
            // The screenshots here come from the active display.
            await steps(`chat-status-${posture}`, [waitFor({ id: "conversation-list" })]);
            await shoot(`duo-chat-strip-${posture}`);
          }
        } finally {
          await duoPosture("folded");
        }
      }
    } finally {
      await link.restore();
    }
    await steps("chat-status-restored", [
      waitGone({ id: "status-strip" }, 120_000),
      see({ id: "turn-bot" }),
      notSee({ id: "reply-ellipsis" }),
    ]);
    await steps("task-info-connected", [
      ...chatAction("Task details"),
      waitFor({ id: "task-info" }),
      notSee({ id: "status-strip" }),
      // This bot changes no file: its list is checked, and empty, before the cut.
      waitFor("No files yet", 60_000),
    ]);
    await link.cut();
    try {
      await steps("task-info-disconnected", [waitFor({ id: "status-strip" })]);
      const at = await layout();
      const strips = at.get("status-strip") ?? [];
      expect(strips).toHaveLength(1);
      const info = at.get("task-info")![0]!;
      expect(strips[0]!.x1).toBeGreaterThanOrEqual(info.x1);
      expect(strips[0]!.x2).toBeLessThanOrEqual(info.x2);
      expect(strips[0]!.y1).toBeGreaterThanOrEqual(info.y1);
      await shoot("task-info-disconnected");
      await steps("task-files-offline", [
        waitFor({ text: "Last checked .*" }, 60_000),
        see("No files yet"),
        notSee({ text: "Sort: .*" }),
        notSee("Refresh"),
      ]);
      await shoot("task-files-offline");
    } finally {
      await link.restore();
    }
    await steps("task-info-restored", [
      waitGone({ id: "status-strip" }, 120_000),
      tap({ id: "back", text: "Back to chat" }),
      waitFor({ id: "chat-more" }),
      tap({ id: "back" }),
      waitFor({ id: `bot-tasks-${bot}` }),
      ...backToBots(),
      waitFor({ id: "home" }),
    ]);
  };

  it(
    "on the engine: F-665: iPhone chat and Task info keep connection notices in view",
    { tags: ["engine"] },
    () => chatStatus(false),
  );
  if (process.env.CLAWTRATE_IOS_FORM === "duo") {
    it(
      "on the engine: F-622 F-665: folded iPhone Duo keeps chat and Task info notices in view",
      { tags: ["engine"] },
      () => chatStatus(true),
    );
  }

  it(
    "on the engine: on iPhone, a dropped connection keeps Home on screen and says it is reconnecting, with Retry now; once the machine is back the app reconnects by itself and the strip goes",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const [sorrel, tansy] = await engineBots(engine.url, engine.credential, ["Sorrel", "Tansy"]);
      launchThrough();
      await steps("before-drop", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${sorrel}` }, 60_000),
        see({ id: "connection-dot-connected" }),
      ]);
      await link.cut();
      await steps("dropped", [
        waitFor(
          // VoiceOver hears the whole state: it names the engine's computer.
          { id: "status-strip-text", text: "(Reconnecting.*|Can't reach .*)" },
          60_000,
        ),
        see({ id: "status-strip-action", text: "Retry now" }),
        see({ id: `bot-${sorrel}` }),
        see({ id: `bot-${tansy}` }),
        // On the engine the button is "Settings"; its value names the machine (a unit test reads it).
        see({ id: "settings-button", text: "Settings" }),
      ]);
      await shoot("reconnecting");
      // Retry now starts the waits again from the first even though the engine stays out of reach.
      // The proxy's port takes each connection and drops it, so the check can count the app's
      // attempts (#644).
      const counted = await countAttempts(link.port);
      onTestFinished(() => counted.close());
      // From a wait this long, the backoff on its own spaces its attempts 16 s or more apart.
      await steps("long-backoff", [
        waitFor({
          id: "status-strip-text",
          text: `Reconnecting to ${lit(ENGINE_COMPUTER)} in (?:1[2-9]|[2-9][0-9])s.*`,
        }),
      ]);
      const shown = Date.now();
      await steps("retry-while-cut", [
        tap({ id: "status-strip-action", text: "Retry now" }),
        waitFor({ id: "status-strip-text", text: "Reconnecting.*" }),
        see({ id: `bot-${sorrel}` }),
      ]);
      const tapped = Date.now();
      // The tap's attempt fails, and the next comes after the engine's first wait, half a second.
      const retried = () => retriedAtOnce(counted.attempts, shown, tapped);
      await until(
        "Retry now's attempts",
        async () => retried() || Date.now() > tapped + RETRY_AT_ONCE_MS,
        RETRY_AT_ONCE_MS + 2_000,
      );
      const settled = retried();
      const asked = attemptsNotice(counted.attempts, shown, tapped);
      await annotate(asked.message, asked.type);
      expect(settled, `Retry now did not start the waits again. ${asked.message}`).toBe(true);
      await counted.close();
      await link.restore();
      // The app reconnects on its own schedule; nothing is tapped that reconnecting takes away.
      await steps("returns", [
        waitFor({ id: "connection-dot-connected" }, 120_000),
        waitGone({ id: "status-strip" }, 60_000),
        see({ id: `bot-${sorrel}` }),
      ]);
    },
  );

  it("F-243: on iPhone, Copy and Show all read the whole of a shortened reply", async () => {
    const holdLine = "Here is the end of the start.";
    const tail = "Here is the rest of the message.";
    const start = LONG_MESSAGE.slice(0, MAX_TEXT_BLOCK_CHARS - 90).trimEnd();
    const message = [start, holdLine, LONG_MESSAGE.slice(0, 150).trimEnd(), tail].join("\n\n");
    const long = await gatewayTask(MAIN_BOT, "Long message check");
    const openMenu = [
      still,
      { longPressOn: { text: lit(holdLine) } },
      waitFor("Select Text", 10_000),
    ];
    try {
      await inject(long.key, message);
      setPasteboard("read-long", "Before Copy");
      await steps("read-long", [
        ...openBotTasks(MAIN_BOT),
        waitFor({ id: `bot-tasks-${MAIN_BOT}` }, 20_000),
        waitFor({ id: `task-${lit(long.key)}` }, 60_000),
        tap({ id: `task-${lit(long.key)}` }),
        // A bubble this tall is mostly off screen; the task opens at its last visible lines.
        waitFor({ id: "reply-ellipsis" }, 60_000),
        see({ id: "reply-show-all", text: "Show all" }),
        notSee({ id: "shortened-note" }),
        ...openMenu,
        tap("Copy"),
      ]);
      await until("Copy has the whole message", async () => pasteboard() === message);
      setPasteboard("select-long", "Before Show all");
      await steps("select-long", [
        tap({ id: "reply-show-all" }),
        waitFor({ id: "select-text-field" }, 20_000),
        tap({ id: "select-copy" }),
        tap({ id: "select-text-done" }),
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${MAIN_BOT}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
      await until("Show all has the whole message", async () => pasteboard() === message);
    } finally {
      await gatewayCall("sessions.delete", { key: long.key, deleteTranscript: true });
    }
  });

  // On the engine a step carries no time, so only a gateway's commands can be told apart from the check.
  it("F-448: on iPhone, an empty file list says commands ran since it was checked, with Refresh and no sort", async ({
    annotate,
  }) => {
    await firstRun(SHELL_BOT, annotate);
    const task = await gatewayTask(SHELL_BOT, "Commands since");
    const approver = await operator("Clawtrate commands check", ["operator.approvals"]);
    onTestFinished(() => approver.close());
    try {
      await steps("files-command-before", [
        ...openBotTasks(SHELL_BOT),
        waitFor({ id: `bot-tasks-${SHELL_BOT}` }, 20_000),
        waitFor({ id: `task-${lit(task.key)}` }, 60_000),
        tap({ id: `task-${lit(task.key)}` }),
        // The session is read-only: the chat has no composer, but its menu.
        waitFor({ id: "chat-more" }, 60_000),
        ...chatAction("Task details"),
        waitFor({ id: "task-info-details" }),
        waitFor("No files yet", 60_000),
        notSee("Refresh"),
      ]);
      // The scripted model's command, sent while Task info is open: its list was checked before.
      await gatewayCall("chat.send", {
        sessionKey: task.key,
        message: "#exit-code",
        idempotencyKey: task.key,
      });
      const asked = await approver.waitFor(
        "the command's approval request",
        (event) => event.event === "exec.approval.requested",
        120_000,
      );
      await approver.request("exec.approval.resolve", {
        id: (asked.payload as { id: string }).id,
        decision: "allow-once",
      });
      await steps("files-command", [
        waitFor({ text: "Commands ran since then.*" }, 120_000),
        see("No files yet"),
        see("Refresh"),
        notSee({ text: "Sort: .*" }),
      ]);
      await shoot("task-files-command");
      await steps("files-command-home", [
        tap({ id: "back", text: "Back to chat" }),
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${SHELL_BOT}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    } finally {
      await gatewayCall("sessions.delete", { key: task.key, deleteTranscript: true });
    }
  });

  it("F-507: on iPhone, a device without a camera offers the paste field and clears it on Back", async () => {
    launch({ fresh: true, devGateway: gateway });
    await steps("code-entry", [
      waitFor({ id: "welcome" }),
      see({ id: "paste-setup-code", text: lit(SETUP_CODE_WORDS.paste) }),
      tap({ id: "scan-setup-code" }),
      waitFor({ id: "setup-code-camera-note", text: lit(SETUP_CODE_WORDS.noCamera) }),
      tap({ id: "setup-code-field" }),
      { inputText: "test" },
      waitFor({ id: "review-setup-code", enabled: true }),
      tap({ id: "setup-code-back" }),
      tap({ id: "paste-setup-code" }),
      waitFor({ id: "setup-code-field" }),
      see({ id: "review-setup-code", enabled: false }),
    ]);
  });

  it("F-507: setup sends no credential on an untrusted socket or through a redirect", async () => {
    const port = Number(new URL(env.gateway).port);
    const target = await protectedFront(port);
    onTestFinished(() => target.close());
    const untrusted = await protectedFront(port, undefined, undefined, { trust: false });
    onTestFinished(() => untrusted.close());
    const redirect = await protectedFront(port, undefined, undefined, {
      redirectUpgrade: target.url.replace(/^wss:/, "https:"),
    });
    onTestFinished(() => redirect.close());
    launch({ fresh: true, devGateway: target.url });
    for (const [label, front] of [
      ["untrusted", untrusted],
      ["redirect", redirect],
    ] as const) {
      const raw = Buffer.from(
        JSON.stringify({
          url: front.url,
          bootstrapToken: randomBytes(32).toString("base64url"),
          // Maestro's start and its waits can take minutes before the paste: a life well inside
          // core's ten-minute limit, so the code is still good when the app reads it.
          expiresAtMs: Date.now() + 540_000,
        }),
      ).toString("base64url");
      await withSetupCode(`code-${label}`, raw, () =>
        steps(`code-${label}`, [
          waitFor({ id: "paste-setup-code" }),
          tap({ id: "paste-setup-code" }),
          { longPressOn: { id: "setup-code-field" } },
          waitFor("Paste"),
          tap("Paste"),
          waitFor({ id: "review-setup-code", enabled: true }),
          tap({ id: "review-setup-code" }),
          waitFor({ id: "connect-setup-code" }),
          tap({ id: "connect-setup-code" }),
          waitFor(
            { id: "connect-error-message", text: lit(SETUP_CODE_WORDS.problems.unreachable) },
            90_000,
          ),
          tap({ id: "setup-back" }),
        ]),
      );
      expect(front.setupTraffic()).toEqual({
        upgrades: label === "redirect" ? 1 : 0,
        bootstrapFrames: 0,
        firstCloser: null,
      });
      expect(target.setupTraffic()).toEqual({
        upgrades: 0,
        bootstrapFrames: 0,
        firstCloser: null,
      });
      expect(target.requests).toHaveLength(0);
    }
  });

  it("F-507: the unfinished setup screen asks for a new code", async () => {
    const pictures = await shoot();
    if (pictures) {
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      });
    }
    launch({ fresh: true, devGateway: gateway, args: [`-${SETUP_CODE_PROOF_ARG}`, "unfinished"] });
    await steps("unfinished-code", [
      waitFor({ id: "connect-error-message", text: lit(SETUP_CODE_WORDS.problems.unfinished) }),
      see({ id: "try-again" }),
      still,
    ]);
    if (pictures) {
      await shoot(`setup-code-unfinished-${phonePosture}`, "dark");
      if (canUnfold) {
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(900);
            await shoot(`setup-code-unfinished-${posture}`, "dark");
          }
        } finally {
          await duoPosture("folded");
        }
      }
    }
  });

  it("F-507 F-509: a pasted limited setup code waits for approval and keeps the scopes the phone asked for", async () => {
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const admin = await operator("Clawtrate setup code check", ["operator.admin"]);
    onTestFinished(() => admin.close());
    const issued = await admin.request<{ setupCode: string; access: string }>(
      "device.pair.setupCode",
      {
        bootstrapProfile: "limited",
        publicUrl: front.url,
        includeQr: false,
      },
    );
    expect(issued.access).toBe("limited");
    if (typeof issued.setupCode !== "string" || !issued.setupCode)
      throw new Error("The development gateway returned no setup code");
    const before = new Set((await devices()).pending.map((entry) => entry.requestId));
    launch({ fresh: true, devGateway: front.url });
    await withSetupCode("paste-code", issued.setupCode, () =>
      steps("paste-code", [
        waitFor({ id: "paste-setup-code" }),
        tap({ id: "paste-setup-code" }),
        { longPressOn: { id: "setup-code-field" } },
        waitFor("Paste"),
        tap("Paste"),
        waitFor({ id: "review-setup-code", enabled: true }),
        tap({ id: "review-setup-code" }),
        waitFor({
          id: "setup-code-address",
          text: lit(SETUP_CODE_WORDS.address(new URL(front.url).host)),
        }),
        see({ id: "setup-code-expiry" }),
      ]),
    );
    expect(
      (await devices()).pending.map((entry) => entry.requestId).filter((id) => !before.has(id)),
    ).toEqual([]);
    await steps("confirm-code", [
      tap({ id: "connect-setup-code" }),
      waitFor({ id: "pairing-device-code" }, 90_000),
      see(lit(CONNECT_WORDS.waitingStep)),
    ]).catch((error: unknown) => {
      const { upgrades, bootstrapFrames, firstCloser } = front.setupTraffic();
      const closed = firstCloser ? `${firstCloser.side} (${firstCloser.code})` : "none";
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nSetup traffic: upgrades=${upgrades}, bootstrapFrames=${bootstrapFrames}, firstCloser=${closed}`,
        { cause: error },
      );
    });
    const request = await until("the phone's setup-code pairing request", async () =>
      (await devices()).pending.find((entry) => entry.requestId && !before.has(entry.requestId)),
    );
    expect(request.scopes).toEqual(INTERACTIVE);
    await openclaw(["devices", "approve", request.requestId!, "--json"]);
    await steps("code-home", [waitFor({ id: "home" }, 120_000)]);
    expect(
      (await devices()).paired.find((entry) => entry.deviceId === request.deviceId)?.scopes,
    ).toEqual(INTERACTIVE);
  });

  it("F-519: on iPhone, on a read-only connection, chats from Discord and Slack stay out of Home and the bot's task list until Home and chats shows them in Settings, at once and without reconnecting; the main conversation stays, and the choice is kept when the app opens again", async ({
    annotate,
  }) => {
    // A bot of the check's own, given chats as Discord and Slack would, as the desktop's
    // check does: an admin `chat.send` may name the channel a turn came from, and with
    // `deliver: false` nothing is sent anywhere. The main task gets a Telegram turn too,
    // so its channel sticks, as with the gateway's default `dmScope: "main"`.
    const admin = await operator("Clawtrate channel chats check", [
      "operator.read",
      "operator.write",
      "operator.admin",
    ]);
    const stamp = Date.now().toString(36);
    const name = `Courier${stamp}`;
    let created: string | null = null;
    onTestFinished(async () => {
      if (created)
        await admin
          .request("agents.delete", { agentId: created, deleteFiles: true })
          .catch(() => {});
      await admin.close();
    });
    const bot = (
      await admin.request<{ agentId: string }>("agents.create", {
        name,
        workspace: workspaceFor(name.toLowerCase()),
        model: "scripted/dev-1",
      })
    ).agentId;
    created = bot;
    const key = {
      main: `agent:${bot}:main`,
      native: `agent:${bot}:ios-native`,
      discord: `agent:${bot}:discord:channel:1234567890`,
      slack: `agent:${bot}:slack:direct:u0123`,
    };
    const reader = await operator("Clawtrate channel chats reader", ["operator.read"]);
    onTestFinished(() => reader.close());
    expect(reader.grantedScopes).toEqual(["operator.read"]);
    type Row = SessionRow & { channel?: string; unread?: boolean };
    const rows = async (sortBy: "lastInteractionAt" | "updatedAt") =>
      (
        await reader.request<{ sessions: Row[] }>("sessions.list", {
          agentId: bot,
          limit: 50,
          includeLastMessage: true,
          sortBy,
        })
      ).sessions;
    /** A turn in a task, from a channel when one is named, and the end of its run. */
    const turn = async (sessionKey: string, text: string, channel?: { id: string; to: string }) => {
      await admin.send(sessionKey, text, {
        deliver: false,
        ...(channel ? { originatingChannel: channel.id, originatingTo: channel.to } : {}),
      });
      await until(
        `the turn in ${sessionKey} to end`,
        async () => {
          const row = (await rows("lastInteractionAt")).find((each) => each.key === sessionKey);
          return row?.status === "done" && row.hasActiveRun !== true && row.lastMessagePreview;
        },
        180_000,
      );
    };
    // Oldest first: the main task, the bot's own task, then the two channel chats.
    await turn(key.main, `Hello from Telegram ${stamp}`, { id: "telegram", to: "telegram:555000" });
    await turn(key.native, `A note of its own ${stamp}`);
    await turn(key.discord, `Status in the server ${stamp}`, {
      id: "discord",
      to: "channel:1234567890",
    });
    await turn(key.slack, `Quick question ${stamp}`, { id: "slack", to: "user:U0123" });
    // Only the Discord chat is unread, so an unread mark can only come from it.
    for (const each of Object.values(key))
      await admin.request("sessions.patch", { key: each, unread: false });
    // The gateway timestamps edits in milliseconds. Give the unread edit its own tick.
    const lastReadAt = (await rows("updatedAt"))[0]!.updatedAt!;
    expect(lastReadAt).toBeTypeOf("number");
    await pause(Math.max(0, lastReadAt + 1 - Date.now()));
    await admin.request("sessions.patch", { key: key.discord, unread: true });
    const listed = await rows("lastInteractionAt");
    expect(listed.map((row) => row.key)).toEqual([key.slack, key.discord, key.native, key.main]);
    expect(listed.filter((row) => row.unread).map((row) => row.key)).toEqual([key.discord]);
    const [slack, discord, native, main] = listed;
    expect(slack!.channel).toBe("slack");
    expect(discord!.channel).toBe("discord");
    expect(main).toMatchObject({ isMain: true, channel: "telegram" });
    expect(slack!.lastInteractionAt).toBeGreaterThan(discord!.lastInteractionAt!);
    expect(native!.lastInteractionAt).toBeGreaterThan(main!.lastInteractionAt!);
    const [latestEdit, nextEdit] = await rows("updatedAt");
    expect(latestEdit!.key).toBe(key.discord);
    expect(latestEdit!.updatedAt).toBeGreaterThan(nextEdit!.updatedAt!);
    const nativePreview = plainPreview(native!.lastMessagePreview ?? null)!;
    const slackPreview = plainPreview(slack!.lastMessagePreview ?? null)!;
    expect(nativePreview).toContain(`A note of its own ${stamp}`);
    expect(slackPreview).toContain(`Quick question ${stamp}`);
    expect(discord!.lastMessagePreview).toContain(`Status in the server ${stamp}`);
    await annotate(
      `Read-only operator: Slack replied at ${slack!.lastInteractionAt}, Discord at ${discord!.lastInteractionAt}. Discord's unread edit at ${latestEdit!.updatedAt} was the latest update.`,
    );
    const { agents } = await reader.request<{
      agents: Array<{ id: string; identity?: { theme?: string } }>;
    }>("agents.list", {});
    const theme = agents.find((agent) => agent.id === bot)?.identity?.theme;
    /** The bot's row on Home, as it is spoken: its time, when it shows one, comes last. */
    const spoken = (count: number, unread: boolean) =>
      `${lit(name)}, ${count} ${count === 1 ? "task" : "tasks"}${unread ? ", unread" : ""}${theme ? `, ${lit(theme)}` : ""}(, .*)?`;
    const task = (sessionKey: string) => ({ id: `task-${lit(sessionKey)}` });

    const hidden: Step[] = [
      waitFor({ id: `bot-${bot}`, text: spoken(1, false) }, 60_000),
      see({ id: `bot-preview-${bot}`, text: lit(nativePreview) }),
      ...openBotTasks(bot),
      waitFor({ id: `bot-tasks-${bot}` }, 20_000),
      notSee(task(key.main)),
      see(task(key.native)),
      notSee(task(key.discord)),
      notSee(task(key.slack)),
      ...backToBots(),
      waitFor({ id: "home" }, 20_000),
    ];
    const shown: Step[] = [
      waitFor({ id: `bot-${bot}`, text: spoken(3, true) }, 60_000),
      see({ id: `bot-preview-${bot}`, text: lit(slackPreview) }),
      ...openBotTasks(bot),
      waitFor({ id: `bot-tasks-${bot}` }, 20_000),
      waitFor({ ...task(key.discord), text: "Discord chat.*" }),
      see(task(key.slack)),
      notSee(task(key.main)),
      see(task(key.native)),
      ...backToBots(),
      waitFor({ id: "home" }, 20_000),
    ];
    /** Open Settings, see the switch as it is, and change it when `to` is given. */
    const settings = (on: boolean, to?: boolean): Step[] => [
      ...openConversationSettings,
      see({ id: "channel-chats", text: lit(SETTINGS_WORDS.channelChats), checked: on }),
      ...(to === undefined || to === on
        ? []
        : [
            tap({ id: "channel-chats" }),
            waitFor({ id: "channel-chats", checked: to }, 20_000),
            notSee({ id: "channel-chats-error" }),
          ]),
      tap({ id: "settings-close" }),
      waitFor({ id: "home" }, 20_000),
    ];

    // Opened again, the app reads the bots, this one among them. Off by default: the chats
    // have arrived and nothing shows them, and the main task stays.
    launch({ devGateway: gateway });
    await steps("channel-chats-hidden", [waitFor({ id: "home" }, 60_000), ...hidden]);
    await steps("channel-chats-settings", [
      ...openConversationSettings,
      see({ id: "channel-chats", checked: false }),
    ]);
    await shoot("settings-channel-chats");
    await steps("channel-chats-settings-close", [
      tap({ id: "settings-close" }),
      waitFor({ id: "home" }, 20_000),
    ]);

    // Shown, then hidden again: from the rows the app already holds, with no new connection.
    const connections = proxy.connections;
    await steps("channel-chats-show", [...settings(false, true), ...shown]);
    await steps("channel-chats-hide", [...settings(true, false), ...hidden]);
    expect(proxy.connections).toBe(connections);

    // The choice is this device's, kept for the next launch.
    await steps("channel-chats-show-again", [...settings(false, true), ...shown]);
    launch({ devGateway: gateway });
    await steps("channel-chats-kept", [
      waitFor({ id: "home" }, 60_000),
      ...shown,
      ...settings(true, false),
      ...hidden,
    ]);
  });

  it("F-014 F-027 F-244 F-399: on iPhone, swiping a bot's row shows Pin and Hide, and Pin makes it a tile; touching and holding the tile offers Unpin and Hide from sidebar, kept on this device where the gateway keeps no arrangement for it; Hide moves the bot into Hidden bots at the foot, and Unhide brings it back to its tile; a pin made on another device shows at once", async () => {
    const row = { id: "bot-otto" };
    const tile = { id: "pin-otto" };
    await steps("pins-swipe", [
      waitFor({ id: "home" }, 60_000),
      scrollTo(row, "DOWN"),
      { swipe: { from: row, direction: "LEFT" } },
      waitFor({ id: "swipe-pin-otto", text: "Pin" }, 10_000),
      see({ id: "swipe-hide-otto", text: "Hide" }),
    ]);
    await shoot("pins-swipe");
    await steps("pins-pinned", [
      tap({ id: "swipe-pin-otto" }),
      waitFor(tile, 10_000),
      notSee(row),
      scrollTo(tile, "UP"),
      { longPressOn: tile },
      waitFor("Unpin", 10_000),
      see("Hide from sidebar"),
      see("This device only"),
      // This session only reads: no New task.
      notSee("New task"),
    ]);
    await shoot("pins-tile-sheet");
    await steps("pins-hidden", [
      tap("Hide from sidebar"),
      waitGone(tile, 10_000),
      scrollTo({ id: "hidden-toggle" }, "DOWN"),
      tap({ id: "hidden-toggle" }),
      waitFor({ id: "unhide-otto" }, 10_000),
      see(row),
    ]);
    await shoot("pins-hidden");
    // Its pin kept, as the desktop's own arrangement keeps it; then back as it was, for the checks
    // after this one.
    await steps("pins-unhidden", [
      tap({ id: "unhide-otto" }),
      waitGone({ id: "hidden-toggle" }, 10_000),
      scrollTo(tile, "UP"),
      { longPressOn: tile },
      waitFor("Unpin", 10_000),
      tap("Unpin"),
      waitGone(tile, 10_000),
      see(row),
    ]);

    // Pinned on another of the person's devices, which the check's own client plays: the gateway
    // keeps it for them, and Home shows it at once.
    const other = await operator("Clawtrate pins check", ["operator.read", "operator.write"]);
    onTestFinished(() => other.close());
    const held = await other.request<{ entries?: Record<string, unknown> }>("users.prefs.get", {
      keys: [SIDEBAR_PREF_KEY],
    });
    const before = held.entries?.[SIDEBAR_PREF_KEY] ?? null;
    const rev = before === null ? 0 : (parseSidebar(before).rev ?? 0);
    const arranged = (pins: string[], at: number) => ({
      pins,
      sections: [],
      hidden: [],
      order: [],
      rev: at,
    });
    const keep = async (value: unknown, expected: unknown) => {
      const answer = await other.request<{ status?: string }>("users.prefs.set", {
        entries: { [SIDEBAR_PREF_KEY]: value },
        expectedEntries: { [SIDEBAR_PREF_KEY]: expected },
      });
      expect(answer.status).toBe("ok");
    };
    let now: unknown = arranged(["pip"], rev + 1);
    await keep(now, before);
    try {
      await steps("pins-other-device", [waitFor({ id: "pin-pip" }, 60_000), see(row)]);
      await shoot("pins-other-device");
      // Nothing pinned again, on Home too.
      await keep(arranged([], rev + 2), now);
      now = arranged([], rev + 2);
      await steps("pins-other-device-undone", [waitGone({ id: "pin-pip" }, 60_000)]);
    } finally {
      // The gateway's record as it was before (none deletes it), so the next read-only session
      // keeps its arrangement on the phone, as this one did.
      await keep(before, now);
    }
  });

  it("F-014: iPhone Home saves Pin and Unpin and reads back a pin whose reply was lost", async ({
    annotate,
  }) => {
    const { read, keep } = await arrangementDevice("Clawtrate pin reader");
    const before = await read();
    const seeded = {
      pins: [MAIN_BOT, "pip"],
      sections: [{ name: "Planning", bots: ["marlow"] }],
      hidden: ["main"],
      order: ["marlow", "otto", "pip", MAIN_BOT],
      rev: (parseSidebar(before).rev ?? 0) + 1,
    };
    const pinned = { ...seeded, pins: [...seeded.pins, "otto"], rev: seeded.rev + 1 };
    const unpinned = { ...seeded, rev: seeded.rev + 2 };
    const lastPin = { ...pinned, rev: seeded.rev + 3 };

    let writes = 0;
    let loseNext = false;
    let lostId: string | undefined;
    let droppedSuccess = false;
    let mutedNotifications = 0;
    let relaunching = false;
    let readOnRelaunch: unknown;
    const wire = await relay(env.gateway, {
      fromPhone(frame) {
        if (frame.type === "req" && frame.method === "users.prefs.set") {
          writes++;
          const entries = frame.params?.entries;
          if (
            loseNext &&
            entries &&
            typeof entries === "object" &&
            Object.hasOwn(entries, SIDEBAR_PREF_KEY)
          ) {
            lostId = frame.id;
            loseNext = false;
          }
        }
        return null;
      },
      fromGateway(frame, method) {
        const keys = frame.payload?.keys;
        if (
          lostId &&
          !relaunching &&
          frame.type === "event" &&
          "event" in frame &&
          frame.event === "users.prefs.changed" &&
          Array.isArray(keys) &&
          keys.includes(SIDEBAR_PREF_KEY)
        ) {
          // Keep the event sequence intact. Until relaunch, remove just the sidebar key so
          // its notification cannot reconcile the phone before the write times out.
          frame.payload!.keys = keys.filter((key) => key !== SIDEBAR_PREF_KEY);
          mutedNotifications++;
        }
        if (frame.type !== "res" || !frame.ok || frame.payload?.status !== "ok") return;
        if (lostId && frame.id === lostId && method === "users.prefs.set") {
          droppedSuccess = true;
          return false;
        }
        if (relaunching && method === "users.prefs.get") {
          const entries = frame.payload.entries as Record<string, unknown> | undefined;
          if (entries && Object.hasOwn(entries, SIDEBAR_PREF_KEY))
            readOnRelaunch = entries[SIDEBAR_PREF_KEY];
        }
      },
    });
    onTestFinished(() => wire.close());
    const front = await protectedFront(Number(new URL(wire.url).port));
    onTestFinished(() => front.close());

    const row = { id: "bot-otto" };
    const tile = { id: "pin-otto" };
    const choose = (from: typeof row, action: "Pin" | "Unpin"): Step[] => [
      { longPressOn: from },
      waitFor(action),
      notSee("This device only"),
      tap(action),
    ];
    const expectStored = async (expected: typeof seeded, count: number) => {
      const record = await until("the phone's change on the reader's connection", async () => {
        const value = await read();
        return parseSidebar(value).rev === expected.rev ? value : null;
      });
      expect(record).toEqual(expected);
      expect(writes).toBe(count);
    };

    await keep(seeded, before);
    try {
      await pairWritingPhone(front.url);
      await steps("shared-pin", [
        waitFor({ id: "pin-pip" }, 120_000),
        see({ id: "section-Planning" }),
        waitFor(row),
        ...choose(row, "Pin"),
        waitFor(tile),
        notSee(row),
      ]);
      await expectStored(pinned, 1);
      await shoot("shared-pin");
      await steps("shared-unpin", [...choose(tile, "Unpin"), waitFor(row), notSee(tile)]);
      await expectStored(unpinned, 2);
      await shoot("shared-unpin");

      loseNext = true;
      await steps("shared-pin-lost-reply", [
        ...choose(row, "Pin"),
        waitFor(tile),
        waitFor(
          {
            id: "task-notice-text",
            text: lit(
              "Couldn't confirm the change to Otto. Home shows what the gateway kept once it reconnects.",
            ),
          },
          120_000,
        ),
        see(row),
        notSee(tile),
      ]);
      expect(droppedSuccess).toBe(true);
      await expectStored(lastPin, 3);

      relaunching = true;
      launch({ devGateway: front.url });
      await steps("shared-pin-read-back", [
        waitFor(tile, 120_000),
        notSee(row),
        see({ id: "pin-pip" }),
        see({ id: "section-Planning" }),
      ]);
      expect(readOnRelaunch).toEqual(lastPin);
      await expectStored(lastPin, 3);
      await shoot("shared-pin-read-back");
      await annotate(
        `The gateway accepted all ${writes} phone preference writes. The relay dropped the third write's successful reply and removed the sidebar key from ${mutedNotifications} change notifications. Home returned Otto to a row with an unconfirmed notice. The relaunch read restored his tile.`,
      );
    } finally {
      await keep(before, await read());
    }
  });

  it("F-230 F-507: Add gateway offers setup codes and returns to Gateways", async () => {
    const raw = Buffer.from(
      JSON.stringify({
        url: "wss://setup.example.test",
        bootstrapToken: randomBytes(32).toString("base64url"),
        // Maestro's start and its waits can take minutes before the paste (see the check above).
        expiresAtMs: Date.now() + 540_000,
      }),
    ).toString("base64url");
    await withSetupCode("add-gateway-code", raw, () =>
      steps("add-gateway-code", [
        ...openSavedGateways,
        tap({ id: "add-gateway" }),
        waitFor({ id: "add-gateway-choices" }),
        see({ id: "scan-setup-code" }),
        tap({ id: "paste-setup-code" }),
        { longPressOn: { id: "setup-code-field" } },
        waitFor("Paste"),
        tap("Paste"),
        waitFor({ id: "review-setup-code", enabled: true }),
        tap({ id: "review-setup-code" }),
        tap({ id: "cancel-setup-code" }),
        waitFor({ id: "add-gateway-choices" }),
        { swipe: { start: "1%,50%", end: "80%,50%", duration: 400 } },
        waitFor({ id: "gateways" }),
        notSee({ id: "saved-gateway-1" }),
        tap({ id: "gateways-back" }),
        waitFor({ id: "home" }),
      ]),
    );
  });

  it("F-230 F-389 F-390: on iPhone, add a gateway, switch back, and remove the other address", async () => {
    const second = new Proxy(Number(new URL(env.gateway).port));
    const address = await second.start();
    try {
      await steps("add-gateway", [
        ...openSavedGateways,
        tap({ id: "add-gateway" }),
        waitFor({ id: "add-gateway-choices" }),
        see({ id: "scan-setup-code" }),
        see({ id: "paste-setup-code" }),
        tap({ id: "connect-a-gateway", text: lit(SETUP_CODE_WORDS.advanced) }),
        still,
        ...typeAddress(address, env.token),
        waitFor({ id: "home" }, 120_000),
      ]);
      await steps("switch-gateway", [
        ...openSavedGateways,
        see({ id: "saved-gateway-1", text: lit(`${address}. Connected. Open gateway options`) }),
        tap({ id: "saved-gateway-0" }),
        waitFor({ id: "home" }, 60_000),
      ]);
      await steps("remove-gateway", [
        ...openSavedGateways,
        see({ id: "saved-gateway-0", text: lit(`${gateway}. Connected. Open gateway options`) }),
        { longPressOn: { id: "saved-gateway-1" } },
        tap(lit("Remove")),
        waitGone({ id: "saved-gateway-1" }, 20_000),
        tap({ id: "gateways-back" }),
        tap({ id: "settings-close" }),
      ]);
    } finally {
      await second.stop();
    }
  });

  it("F-526: name one saved gateway on iPhone, disconnect, relaunch and clear its name", async () => {
    const name = "Print studio";
    let receivedRosterRead = false;
    let receivedRename = false;
    const second = await relay(env.gateway, {
      fromPhone(frame) {
        if (frame.method === "agents.list") receivedRosterRead = true;
        if (frame.method === "nameGateway" || JSON.stringify(frame).includes(name))
          receivedRename = true;
        return null;
      },
    });
    const address = second.url;
    const firstRow = { id: "saved-gateway-0" };
    const secondRow = { id: "saved-gateway-1" };
    const open = [...openSavedGateways, waitFor(firstRow)];
    const edit = [
      tap(secondRow),
      tap(lit("Rename gateway…")),
      waitFor({ id: "gateway-name-address", text: lit(address) }),
    ];
    try {
      await steps("gateway-name-add", [
        ...open,
        tap({ id: "add-gateway" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(address, env.token),
        waitFor({ id: "home" }, 120_000),
        ...open,
        see({ ...secondRow, text: lit(`${address}. Connected. Open gateway options`) }),
      ]);
      await shootPostures("gateways");
      if (phonePosture === "iphone" && (await shoot())) {
        try {
          textSize("accessibility-extra-extra-extra-large");
          await steps("gateways-largest-title", [
            see({ id: "gateways-title", text: "Gateways" }),
            see({ id: "gateways-back" }),
          ]);
          await shoot("gateways-largest-iphone");
        } finally {
          textSize("large");
        }
      }
      await steps("gateway-name-edit", [...edit, typeInto("gateway-name-field", name)]);
      await shootPostures("gateway-name");
      if (phonePosture === "iphone" && (await shoot())) {
        try {
          textSize("accessibility-extra-extra-extra-large");
          await steps("gateway-name-largest", [
            "hideKeyboard",
            scrollTo({ id: "gateway-name-save" }, "DOWN", LARGEST_TEXT_SCROLL_MS),
            see({ id: "gateway-name-cancel", text: "Cancel" }),
          ]);
          await shoot("gateway-name-largest-iphone");
        } finally {
          textSize("large");
        }
      }
      await steps("gateway-name-save", [
        tap({ id: "gateway-name-save" }),
        waitFor({
          ...secondRow,
          text: lit(`${name}. ${address}. Connected. Open gateway options`),
        }),
        see({ ...firstRow, text: lit(gateway) }),
      ]);
      await shoot("gateway-name-after");
      await steps("gateway-name-disconnect", [
        tap({ id: "gateways-back" }),
        tap({ id: "gateway-details-back" }),
        waitFor({ id: "gateway-details-open", text: lit(`${name}, Connected`) }),
        tap({ id: "disconnect" }),
        waitFor({ id: "gateway-details-open", text: lit(`${name}, Disconnected`) }),
        ...gatewayDetails,
        waitFor({ id: "reconnect", text: "Reconnect" }),
      ]);
      launch({ devGateway: gateway });
      await steps("gateway-name-relaunch", [
        waitFor({ id: "reconnect-saved", text: lit(`Reconnect to ${name}`) }),
        tap({ id: "connect-gateways" }),
        waitFor({ ...secondRow, text: lit(`${name}. Disconnected. Open gateway options`) }),
        see({ ...firstRow, text: lit(gateway) }),
        ...edit,
        see({ id: "gateway-name-field", text: lit(name) }),
        tap({ id: "gateway-name-field" }),
        { eraseText: 80 },
        tap({ id: "gateway-name-save" }),
        waitFor({ ...secondRow, text: lit(`${address}. Disconnected. Open gateway options`) }),
        tap({ id: "gateways-back" }),
        waitFor({ id: "reconnect-saved", text: lit(`Reconnect to ${new URL(address).host}`) }),
      ]);
      // Return to the suite's original address and leave its pairing in place.
      await steps("gateway-name-original", [
        tap({ id: "connect-gateways" }),
        tap(firstRow),
        waitFor({ id: "home" }, 120_000),
        ...open,
        see({ ...firstRow, text: lit(`${gateway}. Connected. Open gateway options`) }),
        { longPressOn: secondRow },
        tap(lit("Remove")),
        waitGone(secondRow),
        tap({ id: "gateways-back" }),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
      ]);
      expect(receivedRosterRead).toBe(true);
      expect(receivedRename).toBe(false);
    } finally {
      await second.close();
    }
  });

  it("on iPhone, Use another gateway lets go: connected to it again, a task read before is unread again (#1200)", async () => {
    const { key, title } = await gatewayTask("pip", "Forget reads");
    await inject(key, "A note to read before forgetting.");
    await gatewayCall("sessions.patch", { key, unread: true });
    const row = (unread: boolean) => ({
      id: `task-${lit(key)}`,
      text: `${lit(title)}${unread ? ", unread" : ""}${ROW_TIME}`,
    });
    try {
      // Read on this read-only connection, kept on the phone: the gateway still calls it unread.
      await steps("forget-reads-read", [
        ...openBotTasks("pip"),
        waitFor({ id: "bot-tasks-pip" }, 20_000),
        waitFor(row(true), 60_000),
        tap(row(true)),
        waitFor("A note to read before forgetting\\.", 60_000),
        tap({ id: "back" }),
        waitFor(row(false), 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
      // Forgotten, and connected again with the device token it kept: unread again.
      await steps("forget-reads-again", [
        tap({ id: "settings-button" }),
        waitFor({ id: "settings" }, 20_000),
        scrollTo({ id: "forget" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "forget" }),
        waitFor(lit("Use another gateway?")),
        tap(lit("Use another gateway")),
        ...typeAddress(gateway, env.token),
        waitFor({ id: "home" }, 120_000),
        ...openBotTasks("pip"),
        waitFor({ id: "bot-tasks-pip" }, 20_000),
        waitFor(row(true), 60_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    } finally {
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it(
    "on the engine: F-235: on iPhone, Settings names each limit in the app's words, not the agent's own",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Yarrow's agent reports its limits on its reply, by its windows' own ids: "five_hour" at 42%
      // and "seven_day" at 18% (`serveEngine`).
      const [yarrow] = await engineBots(url, credential, ["Yarrow"]);
      const key = await engineTask(url, credential, yarrow!, "Water the beds");
      await until("Yarrow's reply, which reports the limits", async () =>
        (await engineTasks(url, credential, yarrow!)).some(
          (task) => task.key === key && task.status === "done",
        ),
      );
      // Each row reads as one element, its name in a sentence: "Codex's 5-hour limit: 42% used, …".
      const row = (name: string, percent: number) =>
        `Codex's ${lit(name)} limit: ${percent}% used, as of .*, resets [A-Z][a-z]{2} \\d{1,2}\\.`;
      launch({ fresh: true, engine: true });
      await steps("engine-usage-limit-words", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${yarrow}` }, 60_000),
        ...openSettings,
        waitFor({ id: "usage-open" }, 20_000),
        tap({ id: "usage-open" }),
        waitFor({ id: "usage-screen" }, 20_000),
        waitFor(row("5-hour", 42), 60_000),
        see(row("weekly", 18)),
        still,
      ]);
      // No window is named by the agent's own id, as a heading or in its sentence.
      expect(/five_hour|seven_day/i.test(await screenText())).toBe(false);
      await shoot("engine-usage-limit-words");
      await steps("engine-usage-limit-close", [
        tap({ id: "usage-back" }),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
      ]);
    },
  );

  it("F-664: iPhone Settings puts connection facts behind the gateway row", async () => {
    const summary = {
      id: "gateway-details-open",
      text: lit(`${new URL(gateway).hostname}, Connected`),
    };
    await steps("settings-rows", [
      ...openSettings,
      see(summary),
      see({ id: "disconnect" }),
      see({ id: "forget", text: lit("Use another gateway") }),
      tap({ id: "forget" }),
      waitFor(lit("Use another gateway?")),
      tap(lit("Cancel")),
      waitFor(summary),
      scrollTo({ id: "usage-open" }, "DOWN", SETTINGS_SCROLL_MS),
      scrollTo(
        { id: "bubbles-open", text: lit("Your messages, Accent") },
        "DOWN",
        SETTINGS_SCROLL_MS,
      ),
      scrollTo({ id: "conversation-open" }, "DOWN", SETTINGS_SCROLL_MS),
      scrollTo({ id: "licenses-open" }, "DOWN", SETTINGS_SCROLL_MS),
      "scroll",
      see({ id: "settings-version" }),
      notSee({ id: "gateway-address" }),
      notSee({ id: "gateway-device-id" }),
      notSee({ id: "granted-scopes" }),
      notSee({ id: "gateway-version" }),
      notSee({ id: "show-thinking" }),
      notSee({ id: "show-commands" }),
      scrollTo(summary, "UP", SETTINGS_SCROLL_MS),
    ]);
    if (phonePosture === "iphone") {
      const boxes = await layout();
      const title = boxes.get("settings-title")![0]!;
      const close = boxes.get("settings-close")![0]!;
      const card = boxes.get(summary.id)![0]!;
      expect(Math.abs(title.x1 - card.x1)).toBeLessThanOrEqual(2);
      expect(Math.abs(close.x2 - card.x2)).toBeLessThanOrEqual(2);
    }
    await shootPostures("settings");
    await steps("settings-gateway-details", [
      ...gatewayDetails,
      see({ id: "gateways-open" }),
      see({ id: "gateway-address", text: lit(addressWords(gateway)) }),
      see({ id: "gateway-state-text", text: "Connected" }),
      notSee({ id: "cleartext" }),
      scrollTo(
        { id: "gateway-version", text: "OpenClaw .+ · protocol [0-9]+" },
        "DOWN",
        SETTINGS_SCROLL_MS,
      ),
      scrollTo({ id: "gateway-device", text: "Clawtrate iPhone" }, "DOWN", SETTINGS_SCROLL_MS),
      scrollTo({ id: "gateway-device-id", text: "[a-f0-9]{8}" }, "DOWN", SETTINGS_SCROLL_MS),
      see({ id: "gateway-device-copy", text: "Copy device ID" }),
      tap({ id: "gateway-device-copy" }),
    ]);
    await until("the full device ID to be copied", async () => pasteboard() === deviceId);
    await shootPostures("gateway-details");
    await steps("settings-gateway-forget", [
      scrollTo({ id: "granted-scopes", text: "operator\\.read" }, "DOWN", SETTINGS_SCROLL_MS),
      see(lit(scopeWords("operator.read"))),
      scrollTo({ id: "settings-access", text: lit("Read-only") }, "DOWN", SETTINGS_SCROLL_MS),
      scrollTo({ id: "gateway-forget" }, "DOWN", SETTINGS_SCROLL_MS),
      tap({ id: "gateway-forget", text: "Forget" }),
      waitFor(lit("Forget?")),
      tap(lit("Cancel")),
      waitFor({ id: "gateway-details" }),
    ]);
    await shootPostures("gateway-forget");
    await steps("settings-gateway-back", [
      tap({ id: "gateway-details-back" }),
      waitFor(summary),
      tap({ id: "settings-close" }),
      waitFor({ id: "home" }),
    ]);
  });

  it("on iPhone, Settings shows gateway details: licenses, Disconnect, Reconnect, reinstall and Forget", async ({
    annotate,
  }) => {
    await steps("settings", [
      ...openSettings,
      ...gatewayDetails,
      see({ id: "gateway-address", text: lit(addressWords(gateway)) }),
      notSee({ id: "cleartext" }),
      scrollTo({ id: "granted-scopes", text: "operator\\.read" }, "DOWN", SETTINGS_SCROLL_MS),
      tap({ id: "gateway-details-back" }),
      waitFor({ id: "settings" }, 20_000),
    ]);
    await shoot("settings");
    await steps("licenses", [
      scrollTo({ id: "licenses-open" }, "DOWN", SETTINGS_SCROLL_MS),
      // The sheet's last row: Maestro calls it visible while it is still half below the sheet's
      // edge, where a tap opens nothing. One more scroll goes to the end (#1275).
      "scroll",
      tap({ id: "licenses-open" }),
      waitFor({ id: "licenses" }, 20_000),
      see("Figtree"),
      see("(?s).*SIL OPEN FONT LICENSE Version 1\\.1.*"),
    ]);
    await shootPostures("licenses");
    await steps("licenses-next", [
      // Figtree's whole license comes first: five swipes, each taking seconds
      // more on a slow runner.
      scrollTo({ text: "JetBrains Mono" }, "DOWN", 180_000),
    ]);
    await steps("licenses-back", [
      tap({ id: "licenses-back" }),
      waitFor({ id: "settings" }, 20_000),
      tap({ id: "settings-close" }),
      waitFor({ id: "home" }, 20_000),
    ]);

    // The words iOS shows when it asks for the local network are the app's own.
    const config = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8")) as {
      expo: { ios: { infoPlist: Record<string, string> } };
    };
    expect(infoPlist("NSLocalNetworkUsageDescription")).toBe(
      config.expo.ios.infoPlist.NSLocalNetworkUsageDescription,
    );

    await steps("disconnect", [
      tap({ id: "settings-button" }),
      waitFor({ id: "settings" }, 20_000),
      tap({ id: "disconnect" }),
      waitFor({ id: "gateway-details-open", text: ".*, Disconnected" }, 30_000),
      ...gatewayDetails,
      see({ id: "reconnect" }),
      tap({ id: "settings-close" }),
      waitFor({ id: "status-strip-text", text: "Disconnected.*" }, 30_000),
      see({ id: "status-strip-action", text: "Reconnect" }),
      see({ id: "connection-dot-disconnected" }),
      see({ id: "bot-otto" }),
    ]);
    // Disconnected keeps the pairing: the gateway still has the device, and Reconnect connects it.
    expect((await devices()).paired.some((d) => d.deviceId === deviceId)).toBe(true);
    // A hosted runner can take more than a minute to connect again (#611), so the wait is three.
    const upgrades = () => proxy.requests.filter((request) => request.upgrade);
    const sockets = upgrades().length;
    const tapped = Date.now();
    const bound = 60_000;
    // Then it settles: the strip goes and the dot stays connected. Reconnect opened
    // one socket that got the gateway's hello, and no other since, so nothing dropped and
    // reconnected. On a slow hosted runner the app can give up on several connects the gateway
    // hasn't answered and open another each time (#611, #1032), so up to three such abandoned
    // connects before it are allowed: none of them dropped. #678's run had two. The 180 s wait
    // is Maestro's wait for the connected dot and only limits how long they can go on; the list is
    // read after the wait of up to 120 s for the strip to go. Neither bounds how many, so the rule
    // caps them, and a fourth fails as a retry storm. Two that each got hello are a drop and a
    // reconnect, and fail. The list is logged either way, and the run's report (a notice in the
    // job's log) says how many there were and how many with hello closed, so a rising rate shows.
    // A failure, of the steps too, says which side closed each one, as the proxy saw it, and adds
    // the app's own lines about its connection since the tap, read in a minute at most (#1145).
    const opened = await reconnecting(
      async () => {
        await steps("reconnect", [
          tap({ id: "status-strip-action", text: "Reconnect" }),
          waitFor({ id: "connection-dot-connected" }, 180_000),
        ]);
        await steps("reconnect-settles", [
          waitGone({ id: "status-strip" }, 120_000),
          see({ id: "connection-dot-connected" }),
        ]);
      },
      () => upgrades().slice(sockets),
      tapped,
      () => appLogRecords(Math.ceil((Date.now() - tapped) / 1000), bound),
      annotate,
      bound,
    );
    console.log(`WebSockets since Reconnect was tapped:\n${opened}`);

    // Deleted and installed again, the app does not walk back into the gateway:
    // it offers it, and the same device reconnects when asked.
    reinstall();
    launch({ devGateway: gateway });
    await steps("reinstalled", [
      waitFor({ id: "welcome" }, 60_000),
      notSee({ id: "home" }),
      see({
        id: "reconnect-saved",
        text: lit(CONNECT_WORDS.reconnectTo(hostOf(gateway))),
      }),
    ]);
    await shoot("reinstalled");
    // Opened a second time before any choice, it still offers and does not reconnect.
    const before = proxy.connections;
    launch({ devGateway: gateway });
    await steps("reinstalled-again", [
      waitFor({ id: "welcome" }, 60_000),
      notSee({ id: "home" }),
      see({
        id: "reconnect-saved",
        text: lit(CONNECT_WORDS.reconnectTo(hostOf(gateway))),
      }),
    ]);
    expect(proxy.connections - before).toBe(0);
    await steps("reconnect-saved", [
      tap({ id: "reconnect-saved" }),
      waitFor({ id: "home" }, 90_000),
      waitFor({ id: "connection-dot-connected" }, 60_000),
    ]);

    await steps("forget", [
      ...openSettings,
      ...gatewayDetails,
      scrollTo({ id: "gateway-forget" }, "DOWN", SETTINGS_SCROLL_MS),
      tap({ id: "gateway-forget" }),
      waitFor(lit("Forget?")),
      tap(lit("Forget")),
      waitFor({ id: "address-field" }, 30_000),
    ]);
    // Opened again, the app remembers no gateway; Welcome's foot names only the app. The gateway's list below shows it is still the same device.
    launch({ devGateway: gateway });
    await steps("forgotten", [
      waitFor({ id: "welcome" }, 60_000),
      notSee({ id: "reconnect-saved" }),
      see({ id: "connect-foot", text: "^Clawtrate [^ ]+$" }),
    ]);
    // Through the whole session the device asked for nothing but read.
    const listed = await devices();
    expect(listed.paired.find((d) => d.deviceId === deviceId)?.scopes).toEqual(["operator.read"]);
    expect(listed.pending.filter((r) => r.deviceId === deviceId)).toEqual([]);
  });
  it("on iPhone, a paired gateway that repeats both of this device's tokens: bots, tasks, gateway details, accessible names, logs and files hide both", async ({
    annotate,
  }) => {
    const since = Date.now();
    const tokens = [env.token, ""];
    const version = "2026.10.6-simulator-echo";
    let echoing = false;
    let echoedVersion = false;
    const upstream = new Set<WebSocket>();
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
    // A loopback relay to the checks' gateway that, once asked, writes both tokens into
    // the server's version, Otto's name and label, and the title of Otto's disk task.
    server.on("connection", (phone) => {
      const gateway = new WebSocket(env.gateway);
      upstream.add(gateway);
      gateway.on("close", () => {
        upstream.delete(gateway);
        phone.close();
      });
      gateway.on("error", () => phone.close());
      phone.on("close", () => gateway.terminate());
      phone.on("error", () => gateway.terminate());
      phone.on("message", (data) => {
        if (gateway.readyState === WebSocket.OPEN) gateway.send(String(data));
        else gateway.once("open", () => gateway.send(String(data)));
      });
      gateway.on("message", (data) => {
        const reply = JSON.parse(String(data)) as EchoFrame;
        const issued = reply.payload?.auth?.deviceToken;
        if (issued) tokens[1] = issued;
        if (echoing && reply.ok) {
          const both = `${tokens[0]} ${tokens[1]}`;
          if (reply.payload?.server) {
            reply.payload.server.version = `${version} ${both}`;
            echoedVersion = true;
          }
          const otto = reply.payload?.agents?.find((agent) => agent.id === "otto");
          if (otto?.identity) {
            otto.identity.name = `Otto ${tokens[0]}`;
            otto.identity.theme = `Echo ${tokens[1]}`;
          }
          const rows = reply.payload?.list?.sessions ?? reply.payload?.sessions;
          const row = rows?.find((item) => item.key === "agent:otto:disk-space");
          if (row) row.label = `Disk ${both}`;
        }
        if (phone.readyState === WebSocket.OPEN) phone.send(JSON.stringify(reply));
      });
    });
    const scan = async () => {
      const text = await screenText();
      return tokens.map((token) => text.includes(token));
    };
    try {
      launch({ fresh: true, devGateway: url });
      await steps("echo-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      await steps("echo-paired", [waitFor({ id: "bot-otto" }, 120_000)]);
      expect(tokens.every((token) => token !== "")).toBe(true);
      // The gateway starts repeating them; the app reconnects in the same process and reads them.
      echoing = true;
      for (const phone of server.clients) phone.terminate();
      await steps("echo-home", [
        waitFor({ id: "bot-otto", text: `Otto ${lit(REDACTED)}.*` }, 120_000),
      ]);
      expect(await scan()).toEqual([false, false]);
      expect(echoedVersion).toBe(true);
      await steps("echo-settings", [
        ...openSettings,
        ...gatewayDetails,
        scrollTo(
          {
            id: "gateway-version",
            text: `${lit(`OpenClaw ${version} ${REDACTED} ${REDACTED} · protocol `)}\\d+`,
          },
          "DOWN",
          SETTINGS_SCROLL_MS,
        ),
      ]);
      expect(await scan()).toEqual([false, false]);
      await steps("echo-tasks", [
        tap({ id: "settings-close" }),
        waitFor({ id: "bot-otto" }),
        ...openBotTasks("otto"),
        waitFor({ id: "bot-tasks-otto" }),
        waitFor({ id: `task-${lit("agent:otto:disk-space")}` }),
      ]);
      expect(await scan()).toEqual([false, false]);
      await steps("echo-chat", [
        tap({ id: `task-${lit("agent:otto:disk-space")}` }),
        waitFor({ id: "task-line", text: `Disk ${lit(REDACTED)}.*` }, 60_000),
      ]);
      expect(await scan()).toEqual([false, false]);
      const log = timedAppLog(
        Math.ceil((Date.now() - since) / 1000) + 30,
        APP_LOG_TOTAL_MS,
        (line) => void annotate(line),
      );
      // F-001 checks that the same log reader sees a known app warning at Info.
      expectNoLogTokens(log, ...tokens);
      expect(containerHits(tokens)).toEqual([0, 0]);
    } finally {
      for (const phone of server.clients) phone.terminate();
      for (const socket of upstream) socket.terminate();
      await closeWithin(new Promise<void>((resolve) => server.close(() => resolve())));
    }
  });
  it("on iPhone, a bot whose tasks the gateway failed to send claims no count on Home and says so in its list, the strip opens the gateway's message whole on screen at the largest text size, and nothing says offline; sent an empty list, the list says it has none; a task whose live updates couldn't start says so with Try again in its chat and after a drop in the strip, until a retry works", async () => {
    let mode: "fail" | "empty" | "live" | "pass" = "fail";
    let failed = 0;
    let notLive = 0;
    // The app reads a task list the gateway may answer if asked again (an `UNAVAILABLE` with no
    // reason) READ_AGAIN_TRIES more times, then once more on the gateway's next event, which
    // arms no other read: with every task list failing, the count ends there.
    const FAILED_READS = 1 + READ_AGAIN_TRIES + 1;
    // A task's live subscription, refused the same way, is asked as many more times.
    const SUBSCRIBES = 1 + READ_AGAIN_TRIES;
    // The gateway's own words, with a control character in them and longer than the strip shows.
    const GATEWAY_WORDS = `The task list is not available\u0007 right now. ${"The gateway is still starting its agent databases. ".repeat(14)}`;
    const SHOWN = detailText(`Could not load tasks: ${GATEWAY_WORDS}`);
    const refused = (id: string, message: string): RelayFrame => ({
      type: "res",
      id,
      ok: false,
      error: { code: "UNAVAILABLE", message },
    });
    // Two tasks of the check's own: one with nothing in it, which the relay keeps empty, and one
    // with a message the gateway added.
    const empty = await gatewayTask("otto", "Live updates empty");
    const noted = await gatewayTask("otto", "Live updates noted");
    const NOTE = "The backup drive is at 80 percent.";
    const LATER = "The backup finished.";
    await inject(noted.key, NOTE);
    const emptyReads = new Set<string>();
    const proxy = await relay(env.gateway, {
      fromPhone: (frame) => {
        if (!frame.id) return null;
        // Every task list fails until the switch below, as a gateway that stays unavailable would.
        if (mode === "fail" && frame.method === "sessions.subscribe") {
          failed += 1;
          return refused(frame.id, GATEWAY_WORDS);
        }
        // Later, every task's live updates fail to start, until the last switch.
        if (mode === "live" && frame.method === "sessions.messages.subscribe") {
          notLive += 1;
          return refused(frame.id, "Live updates are not available");
        }
        const params = (frame as { params?: { sessionKey?: string } }).params;
        if (frame.method === "chat.history" && params?.sessionKey === empty.key)
          emptyReads.add(frame.id);
        return null;
      },
      fromGateway: (frame, method) => {
        if (!frame.ok || !frame.payload) return;
        // The empty task's history is empty, whatever the gateway keeps for a new task. A request
        // id names one request on one connection: the set is cleared at each drop.
        if (frame.id !== undefined && emptyReads.delete(frame.id))
          Object.assign(frame.payload, { messages: [], hasMore: false });
        // After the first switch, every task list the gateway sends is empty.
        if (mode !== "empty") return;
        if (method === "sessions.subscribe")
          frame.payload.list = { ...(frame.payload.list as object), sessions: [], hasMore: false };
        if (method === "sessions.list")
          Object.assign(frame.payload, { sessions: [], hasMore: false });
      },
    });
    /** Only the connection says offline: on a live connection, nothing on screen does. */
    const nothingOffline = [notSee(".*Offline.*"), notSee(".*Reconnecting.*")];
    try {
      launch({ fresh: true, devGateway: proxy.url });
      await steps("tasks-fail-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(proxy.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      // The tries take about 15 seconds before the failure shows; the wait covers them.
      await steps("tasks-failed-home", [
        // Spoken with its job tag (and its time, if one shows): "Otto, operations".
        waitFor({ id: "bot-otto", text: "Otto(, .*)?" }, 120_000),
        waitFor({ id: "bot-preview-otto", text: lit(TASKS_FAILED) }, 120_000),
        notSee(".*, 0 tasks.*"),
      ]);
      // The gateway's next event (a tick comes at least every 30 seconds) makes the last read.
      await until("the next event's read", async () => failed >= FAILED_READS, 90_000);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(failed).toBe(FAILED_READS);
      await steps("tasks-failed-home-after", [
        see({ id: "bot-preview-otto", text: lit(TASKS_FAILED) }),
        notSee(".*, 0 tasks.*"),
      ]);
      // The strip says what failed, and not that the gateway wasn't ready: its answer gave no
      // reason. The connection is up, and only it may say otherwise.
      // VoiceOver reads the strip's whole state, the phone showing its shorter words.
      await steps("tasks-failed-strip", [
        see({ id: "status-strip-text", text: lit("Couldn't load bots and tasks") }),
        notSee(`.*${lit(DISCOVERY_NOT_READY)}.*`),
        see({ id: "status-strip-action", text: "Retry now" }),
        see({ id: "settings-button", text: lit("Settings. Gateway connected.") }),
        see({ id: "connection-dot-connected" }),
        ...nothingOffline,
        notSee({ id: "status-strip-detail" }),
      ]);
      // The chevron's touch reaches 44 points: a tap just inside its top edge, above the 34-point
      // strip, opens the message, and one just inside its bottom edge, below it, closes it.
      const closedAt = await layout();
      const pill = closedAt.get("status-strip")![0]!;
      const chevron = closedAt.get("status-strip-detail-toggle")![0]!;
      const x = Math.round((chevron.x1 + chevron.x2) / 2);
      const above = Math.floor(chevron.y1 - DETAIL_TOGGLE_SLOP.top + 2);
      const below = Math.ceil(chevron.y2 + DETAIL_TOGGLE_SLOP.bottom - 2);
      expect(pill.y2 - pill.y1).toBeLessThanOrEqual(STRIP_HEIGHT + 1);
      expect(above).toBeLessThan(pill.y1);
      expect(below).toBeGreaterThan(pill.y2);
      await steps("tasks-failed-strip-open-at-edge", [
        ...tapUntilShown(
          { point: `${x},${above}` },
          { id: "status-strip-detail-text" },
          "open the gateway's message at its touch's top",
        ),
        // Cleaned and bounded: the control character gone, the end cut with an ellipsis.
        waitFor({ id: "status-strip-detail-text", text: `${lit(SHOWN.slice(0, 80))}.*…` }, 20_000),
        see({ id: "status-strip-detail-toggle" }),
      ]);
      const panelAt = (await layout()).get("status-strip-detail")![0]!;
      expect(below).toBeLessThan(panelAt.y1);
      await steps("tasks-failed-strip-close-at-edge", [
        ...tapUntilGone(
          { point: `${x},${below}` },
          { id: "status-strip-detail" },
          "close the gateway's message at its touch's bottom",
        ),
        ...tapUntilShown(
          { id: "status-strip-detail-toggle" },
          { id: "status-strip-detail-text" },
          "open the gateway's message again",
        ),
      ]);
      const opened = await layout();
      expect(opened.get("status-strip-detail-text")![0]!.text.length).toBeLessThanOrEqual(
        DETAIL_SHOWN_CHARS,
      );
      expect(opened.get("status-strip")![0]!.text).not.toContain("task list");
      await shoot("tasks-failed-strip-message");
      // At the largest text size the open message stays whole on screen, scrolling within.
      textSize("accessibility-extra-extra-extra-large");
      try {
        await until(
          "the strip at the largest size",
          async () => {
            const strip = (await layout()).get("status-strip")?.[0];
            return strip && strip.y2 - strip.y1 > 44 ? true : null;
          },
          60_000,
        );
        const largest = await layout();
        const panel = largest.get("status-strip-detail")![0]!;
        const home = largest.get("home")![0]!;
        expect(panel.x1).toBeGreaterThanOrEqual(0);
        expect(panel.y1).toBeGreaterThanOrEqual(0);
        expect(panel.x2).toBeLessThanOrEqual(home.x2 + 1);
        expect(panel.y2).toBeLessThanOrEqual(home.y2);
        // The message is longer than that, so it scrolls in a panel at most 40% of the screen.
        expect(panel.y2 - panel.y1).toBeLessThanOrEqual(home.y2 * 0.4 + 1);
        await shoot("tasks-failed-strip-message-largest");
      } finally {
        textSize("large");
      }
      await steps("tasks-failed-list", [
        ...openBotTasks("otto"),
        waitFor({ id: "bot-tasks-otto" }),
        see(lit(TASKS_FAILED)),
        notSee(lit(TASK_WORDS.loading)),
        notSee(lit(TASK_WORDS.none)),
        ...nothingOffline,
      ]);
      // Connected again, the gateway sends the list, and it is empty.
      mode = "empty";
      emptyReads.clear();
      proxy.drop();
      await steps("tasks-empty-list", [
        waitFor({ id: "bot-tasks-otto" }),
        waitFor(lit(TASK_WORDS.none), 120_000),
        see(lit(noTasksBody("Otto"))),
        notSee(lit(TASKS_FAILED)),
      ]);
      // Nothing failed after the switch.
      expect(failed).toBe(FAILED_READS);

      // Connected again, the lists load, but no task's live updates start.
      mode = "live";
      emptyReads.clear();
      proxy.drop();
      await steps("live-updates-list", [
        waitFor({ id: `task-${lit(noted.key)}` }, 120_000),
        waitFor({ id: `task-${lit(empty.key)}` }, 20_000),
      ]);
      // A task with nothing in it says it as the desktop's empty state does, after core's tries.
      let before = notLive;
      await steps("live-updates-empty", [
        tap({ id: `task-${lit(empty.key)}` }),
        waitFor(lit(CONVERSATION_WORDS.liveNotStarted), 90_000),
        see(lit(LIVE_UPDATES_NOT_STARTED)),
        see({ id: "chat-try-again", text: lit(CONVERSATION_WORDS.tryAgain) }),
        notSee({ id: "status-strip" }),
        ...nothingOffline,
      ]);
      expect(notLive - before).toBeGreaterThanOrEqual(SUBSCRIBES);
      await shoot("live-updates-empty");
      // A task with a message shows it, with the words and Try again above it.
      before = notLive;
      await steps("live-updates-note", [
        tap({ id: "back" }),
        waitFor({ id: `task-${lit(noted.key)}` }, 20_000),
        tap({ id: `task-${lit(noted.key)}` }),
        waitFor({ id: "refresh-note" }, 90_000),
        see(lit(LIVE_UPDATES_NOT_STARTED)),
        see({ id: "refresh-try-again", text: lit(CONVERSATION_WORDS.tryAgain) }),
        see(lit(NOTE)),
        notSee({ id: "status-strip" }),
        ...nothingOffline,
      ]);
      expect(notLive - before).toBeGreaterThanOrEqual(SUBSCRIBES);
      await shoot("live-updates-note");
      // Try again while the live updates still fail: the note keeps its words and says it is
      // retrying until core's tries end, then offers Try again once more.
      before = notLive;
      await steps("live-updates-note-retry", [
        tap({ id: "refresh-try-again", text: lit(CONVERSATION_WORDS.tryAgain) }),
        waitFor({ id: "refresh-try-again", text: lit(CONVERSATION_WORDS.retrying) }, 10_000),
        see(lit(LIVE_UPDATES_NOT_STARTED)),
        see(lit(NOTE)),
        waitFor({ id: "refresh-try-again", text: lit(CONVERSATION_WORDS.tryAgain) }, 90_000),
      ]);
      expect(notLive - before).toBe(SUBSCRIBES);
      // After a drop the strip says it, and the note leaves it to the strip.
      before = notLive;
      emptyReads.clear();
      proxy.drop();
      await steps("live-updates-strip", [
        waitFor(
          {
            id: "status-strip-text",
            text: `Couldn't sync this task · ${lit(LIVE_UPDATES_NOT_STARTED)}`,
          },
          120_000,
        ),
        see({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.tryAgain) }),
        notSee({ id: "refresh-note" }),
        see(lit(NOTE)),
      ]);
      // The reconnect's own read of the task tried its live updates again, and they failed.
      await until("the reconnect's tries", async () => notLive - before >= SUBSCRIBES, 60_000);
      await steps("live-updates-strip-after", [
        see({ id: "status-strip-text", text: `Couldn't sync this task.*` }),
        notSee({ id: "refresh-note" }),
        ...nothingOffline,
      ]);
      await shoot("live-updates-strip");
      // The strip's Try again says it is retrying; pressed again meanwhile, it asks nothing more.
      before = notLive;
      await steps("live-updates-strip-retrying", [
        tap({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.tryAgain) }),
        waitFor({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.retrying) }, 10_000),
        see({ id: "status-strip-text", text: `Couldn't sync this task.*` }),
        tap({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.retrying) }),
        waitFor({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.tryAgain) }, 90_000),
      ]);
      expect(notLive - before).toBe(SUBSCRIBES);
      // The gateway takes the subscription now: Try again starts the live updates, the words go,
      // and what the gateway adds shows in the chat.
      mode = "pass";
      await steps("live-updates-retry", [
        tap({ id: "status-strip-action", text: lit(CONVERSATION_WORDS.tryAgain) }),
        waitGone({ id: "status-strip" }, 60_000),
        notSee({ id: "refresh-note" }),
        notSee(`.*${lit(LIVE_UPDATES_NOT_STARTED)}.*`),
      ]);
      await inject(noted.key, LATER);
      await steps("live-updates-live", [
        waitFor(lit(LATER), 60_000),
        notSee({ id: "refresh-note" }),
        notSee({ id: "status-strip" }),
      ]);
      await shoot("live-updates-live");
    } finally {
      await proxy.close();
      for (const task of [empty, noted])
        await gatewayCall("sessions.delete", { key: task.key, deleteTranscript: true }).catch(
          () => {},
        );
    }
  });
  it("on iPhone, long names: a long pinned name is whole in its tile's accessible name, and at the largest text size takes more than one line, breaking only at a space", async () => {
    // The long name has one word longer than a line at the largest size: it ends in "…" there.
    const LONG_PIN = "Pip, the planner of weekend trips, errands and dinners";
    // A short name in the same place, one line at any size: the control.
    const names: Record<string, string> = { pip: LONG_PIN, marlow: "Mo" };
    const proxy = await relay(env.gateway, {
      // Pip and Marlow are pinned, as the gateway would keep it for its user.
      fromPhone: (frame) =>
        frame.method === "users.prefs.get" && frame.id
          ? {
              type: "res",
              id: frame.id,
              ok: true,
              payload: {
                status: "ok",
                entries: { "clawtrate.sidebar": { pins: ["pip", "marlow"] } },
              },
            }
          : null,
      fromGateway: (frame, method) => {
        if (!frame.ok || !frame.payload || method !== "agents.list") return;
        for (const agent of (frame.payload.agents ?? []) as Array<{
          id: string;
          identity?: { name?: string };
        }>)
          if (agent.identity && names[agent.id]) agent.identity.name = names[agent.id]!;
      },
    });
    /** Each element's height, and that it holds the whole string. */
    const heightOf = async (id: string, whole: string) => {
      const view = (await layout()).get(id)?.[0];
      expect(view?.text).toBe(whole);
      return view!.y2 - view!.y1;
    };
    try {
      launch({ fresh: true, devGateway: proxy.url });
      await steps("long-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(proxy.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      await steps("long-home", [waitFor({ id: "pin-pip" }, 120_000)]);
      // At the usual size the accessible name is whole, whatever the tile shows.
      expect((await layout()).get("pin-pip")?.[0]?.text.startsWith(`${LONG_PIN}, `)).toBe(true);
      textSize("accessibility-extra-extra-extra-large");
      await steps("long-home-largest", [
        // The long pinned name can be taller than the screen: its short neighbour brings the
        // row of tiles into view, and the layout reads both.
        scrollTo({ id: "pin-name-marlow" }, "UP", LARGEST_TEXT_SCROLL_MS),
      ]);
      // Wait for the tiles to take the new size.
      await until("the pinned names at the largest size", async () => {
        const at = await layout();
        const long = at.get("pin-name-pip")?.[0];
        const short = at.get("pin-name-marlow")?.[0];
        return long && short && long.y2 - long.y1 > 1.8 * (short.y2 - short.y1) ? true : null;
      });
      const pin = await heightOf("pin-name-pip", LONG_PIN);
      expect(pin).toBeGreaterThan(1.8 * (await heightOf("pin-name-marlow", "Mo")));
      await shoot("home-long-largest");
    } finally {
      textSize("large");
      await proxy.close();
    }
  });

  it(
    "F-535: on iPhone, a generated picture and a picture sent with the message tool appear with their messages, and a failed download can be retried",
    { tags: ["bot-pictures"] },
    async () => {
      const made = await gatewayTask("pip", "Hill illustration");
      const sent = await gatewayTask("pip", "Trail map");
      const form = instanceForm(openInstance(env.instance));
      await openclaw(["agent", "--agent", "pip", "--session-key", made.key, "--message", "#image"]);
      const hill = await pictureInHistory(made.key, false, scriptedPicture());
      if (form.pictureTurn) expect(hill.caption).toContain("Here is the picture you asked for.");
      await gatewayCall("chat.send", {
        sessionKey: sent.key,
        message: "#send-picture",
        idempotencyKey: sent.key,
      });
      const map = await pictureInHistory(sent.key, true, trailMap());
      expect(map.caption).toBe(SEND_PICTURE_TEXT);

      // The first map download fails. Every request from the phone must be one of
      // these two ticketed downloads, including its second attempt at the map.
      let failMap = true;
      const front = await protectedFront(Number(new URL(env.gateway).port), (url) => {
        if (failMap && issuedPath(sent.key, map.id, url.pathname + url.search)) {
          failMap = false;
          return { status: 503, headers: {} };
        }
        return null;
      });
      onTestFinished(() => front.close());
      await pairWritingPhone(front.url);
      const open = (key: string) => [
        waitFor({ id: `task-${lit(key)}` }),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "transcript" }),
      ];
      await steps("bot-picture-task", [
        waitFor({ id: "bot-pip" }, 120_000),
        ...openBotTasks("pip"),
        ...open(made.key),
      ]);

      await checkPicture(
        "bot-picture-made",
        `Picture made from the description: ${IMAGE_PROMPT}`,
        hill.caption,
        scriptedPicture(),
      );
      await steps("bot-picture-sent-task", [tap({ id: "back" }), ...open(sent.key)]);
      await steps("bot-picture-retry", [
        waitFor({ id: "bot-picture-error", text: ".*The gateway answered 503 for this picture.*" }),
        tap({ id: "bot-picture-retry" }),
      ]);
      await checkPicture(
        "bot-picture-sent",
        "A picture the bot handed over",
        map.caption,
        trailMap(),
        form.messageSendEndsTurn ? undefined : SEND_PICTURE_AFTER,
      );
      expect(
        front.requests.map((request) => [
          issuedPath(made.key, hill.id, request.url)
            ? "made"
            : issuedPath(sent.key, map.id, request.url)
              ? "sent"
              : "unexpected path",
          request.method,
          request.status,
          request.authorizations,
          request.cookie !== undefined,
        ]),
      ).toEqual([
        ["made", "GET", 200, 0, false],
        ["sent", "GET", 503, 0, false],
        ["sent", "GET", 200, 0, false],
      ]);
    },
  );

  it("F-683: on iPhone, pictures the bot looked at fold under its reply and its full-size picture", async () => {
    const task = await gatewayTask("pip", "Pictures looked at");
    await gatewayCall("chat.send", {
      sessionKey: task.key,
      message: "show what you looked at",
      idempotencyKey: task.key,
    });
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    await pairWritingPhone(front.url);

    const entry = { id: `task-${lit(task.key)}` };
    const line = { id: "looked-at", text: "Looked at 2 pictures" };
    const full = { id: "bot-picture", text: "A picture the bot handed over" };
    const latest = { id: "jump-to-latest" };
    const follow = {
      runFlow: { when: { visible: latest }, commands: [tap(latest), waitGone(latest)] },
    };
    const thumbnail = (n: number) => ({
      id: "looked-at-thumbnail",
      text: `Looked at picture ${n}`,
    });
    const openTask = [
      waitFor(entry, 120_000),
      tap(entry),
      waitFor({ id: "transcript" }),
      waitFor(line, 120_000),
    ];
    const posture = process.env.CLAWTRATE_IOS_FORM === "duo" ? "folded" : "iphone";
    const pictures = await shoot();
    const take = async (part: "closed" | "open") => {
      if (!pictures) return;
      await steps(`looked-at-${part}-in-view`, [follow, still]);
      await shoot(`looked-at-${part}-${posture}`, "dark");
    };
    if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
    await steps("looked-at-closed", [
      waitFor({ id: "bot-pip" }, 120_000),
      ...openBotTasks("pip"),
      ...openTask,
      waitFor(full, 120_000),
      follow,
      notSee(thumbnail(1)),
      notSee(thumbnail(2)),
    ]);
    const before = await layout(LOOKED_AT_TEXT);
    const made = before.get(full.id) ?? [];
    expect(made).toHaveLength(1);
    const count = before.get(line.id)![0]!;
    expect(before.get(LOOKED_AT_TEXT)![0]!.y2).toBeLessThanOrEqual(made[0]!.y1);
    expect(made[0]!.y2).toBeLessThanOrEqual(count.y1);
    expect(made[0]!.x2 - made[0]!.x1).toBeGreaterThan(150);
    expect(
      front.requests.filter((request) => request.url.includes("/media/outgoing/")),
    ).toHaveLength(1);
    await take("closed");

    await steps("looked-at-open", [
      follow,
      tap(line),
      waitFor(thumbnail(1), 120_000),
      waitFor(thumbnail(2), 120_000),
    ]);
    const after = await layout();
    const thumbs = after.get(thumbnail(1).id) ?? [];
    expect(thumbs).toHaveLength(2);
    for (const box of thumbs) {
      expect(box.x2 - box.x1).toBeCloseTo(96, 0);
      expect(box.y2 - box.y1).toBeCloseTo(96, 0);
    }
    await take("open");

    const viewer = { id: "picture-viewer-close" };
    await steps("looked-at-viewer", [
      follow,
      tap(thumbnail(1)),
      waitFor(viewer),
      tap(viewer),
      waitGone(viewer),
      tap({ id: "back" }),
      ...openTask,
      follow,
      notSee(thumbnail(1)),
      notSee(thumbnail(2)),
    ]);
    if (pictures && canUnfold && duoTouchTool) {
      // Finish the cover-display check before switching displays. The inner display uses a
      // different driver for taps, so the posture changes don't interrupt the cover-display driver.
      const followDuo = () => {
        if (hasDuoLabel(/Jump to latest/)) tapDuo(latest);
      };
      try {
        for (const inner of ["upright", "wide"] as const) {
          await duoPosture(inner);
          await waitForDuoLabels(/^Looked at 2 pictures$/);
          followDuo();
          await waitForDuoLabels(/^A picture the bot handed over$/);
          await shoot(`looked-at-closed-${inner}`, "dark");
          tapDuo(line);
          await waitForDuoLabels(/^Looked at picture 1$/, /^Looked at picture 2$/);
          followDuo();
          await shoot(`looked-at-open-${inner}`, "dark");
          tapDuo(line);
        }
      } finally {
        await duoPosture("folded");
        stopDuoTouch();
      }
    }
  });

  it(
    "on the engine: F-557: on iPhone, a picture you sent from another device shows in your message, read back on this device's own connection to the engine, whose requests name no credential and carry no cookie, and the credential shows nowhere on screen or in the app's log",
    { tags: ["engine"] },
    async ({ annotate }) => {
      // A picture of the check's own, sent with a message from the owner's other client.
      const SHOT_RGB: [number, number, number] = [38, 110, 196];
      const shot = encodePng({
        width: 360,
        height: 240,
        data: Uint8Array.from({ length: 360 * 240 * 4 }, (_, i) =>
          i % 4 === 3 ? 255 : SHOT_RGB[i % 4]!,
        ),
      });
      const words = "Here is the shelf I mentioned.";
      const alt = sentPictureAlt({ fileName: "shot.png", mimeType: "image/png", sizeBytes: null });
      // Through a proxy of the check's own, which keeps each connection's request head.
      const { engine, link, launchThrough } = await cuttableEngine();
      const [sedge] = await engineBots(engine.url, engine.credential, ["Sedge"], ENGINE_NOTER);
      const key = await engineTask(engine.url, engine.credential, sedge!, "Picture check");
      await engineSendFiles(engine.url, engine.credential, key, words, [
        { name: "shot.png", type: "image/png", bytes: shot },
      ]);
      const since = Date.now();
      launchThrough();
      await steps("picture-engine", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${sedge}` }, 60_000),
        ...openBotTasks(sedge!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor(lit(words), 60_000),
        // The message's picture under it, read back from the engine and named once drawn.
        scrollTo({ id: "sent-picture", text: lit(alt) }, "DOWN"),
      ]);
      // The exact picture sent, drawn from the bytes the engine gave. The picture is named as
      // soon as its bytes are in, before the image draws them and its frame takes their shape
      // (`SentFiles.tsx`), so its middle is read again until it is the shot (#878). Only the part
      // below the header's backdrop counts: the backdrop tints what scrolls under it, and fades
      // out `CHAT_HEADER_FADE` points below the header (`ChatBackdrop.tsx`).
      let seen = "no sent picture named for it";
      await until(
        () => `the sent picture's middle to be the shot; last seen ${seen}`,
        async () => {
          const at = await layout();
          const box = at.get("sent-picture")?.find((each) => each.text === alt);
          const transcript = at.get("transcript")?.[0];
          if (!box || !transcript) return null;
          const header = at.get("chat-header-overlay")?.[0];
          const clear = header ? header.y2 + CHAT_HEADER_FADE : 0;
          const top = Math.max(box.y1, clear);
          const where = `${box.x1},${box.y1} to ${box.x2},${box.y2}, the header's backdrop to ${clear}`;
          if (top >= box.y2) {
            seen = `the picture wholly under the header, in ${where}`;
            return null;
          }
          const middle = screen(transcript.x2)((box.x1 + box.x2) / 2, (top + box.y2) / 2);
          seen = `rgb(${middle.join(", ")}) in ${where}`;
          return near(middle, SHOT_RGB, 10) || null;
        },
        20_000,
      );
      await shoot("sent-picture-engine");

      // Each connection the app made was its engine socket: one request, upgraded at once, that
      // names no credential and carries no cookie or Authorization. The picture was read on that
      // socket, whose hello alone carries this device's credential (`packages/engine-client`).
      // Only booleans are asserted: a head is never printed, since one that fails could hold
      // the credential, raw or encoded.
      expect(link.heads.length).toBeGreaterThan(0);
      link.heads.forEach((head, n) => {
        const at = `connection ${n + 1}'s request`;
        expect(head.includes(engine.credential), `${at} names the credential`).toBe(false);
        expect(/^GET \/ws HTTP\/1\.1\r\n/.test(head), `${at} is a GET of /ws`).toBe(true);
        expect(/\r\nupgrade:[ \t]*websocket\b/i.test(head), `${at} upgrades`).toBe(true);
        const sends = /\r\n(?:cookie|authorization):/i.test(head);
        expect(sends, `${at} carries a cookie or Authorization`).toBe(false);
      });

      // A tap opens it larger, and Close brings the chat back. On CI a tap now and then didn't
      // open it, with the picture loaded and wholly on screen (#1106), so the check taps again
      // while the viewer isn't up, as a person would, and never while it is.
      const openViewer = tapUntilShown(
        { id: "sent-picture", text: lit(alt) },
        { id: "picture-viewer" },
        "Tap the picture",
      );
      const opening = await steps("picture-larger", [
        ...openViewer,
        waitFor({ id: "picture-viewer-close" }, 20_000),
        see({ text: lit(alt) }),
      ]);
      const opened = tapsTaken(openViewer, opening, "the picture viewer", "opened");
      await annotate(opened.message, opened.type);
      await shootPostures("picture-viewer");
      await steps("picture-larger-closed", [
        tap({ id: "picture-viewer-close" }),
        waitGone({ id: "picture-viewer-close" }, 20_000),
        see({ id: "sent-picture", text: lit(alt) }),
      ]);
      // The credential is nowhere on screen, nor in the app's log since it launched.
      expect((await screenText()).includes(engine.credential)).toBe(false);
      expectNoLogTokens(
        appLog(Math.ceil((Date.now() - since) / 1000) + 30, APP_LOG_TOTAL_MS),
        engine.credential,
      );
    },
  );

  it(
    "on the engine: F-252: on iPhone, a bot's routines show the schedule, next run and live run history",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Thistle reads its instructions and answers: each run's turn ends by itself.
      const [thistle] = await engineBots(url, credential, ["Thistle"], ENGINE_LOOKER);
      const name = "Phone routine check";
      const instruction = "Check the morning notes.";
      // Every hour from now: its first run is an hour away, long after the check has ended.
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: thistle,
        name,
        text: instruction,
        schedule: { kind: "every", ms: 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const id = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId: id });
      });
      const row = { id: `routine-${lit(id)}`, text: `${lit(name)}, Every hour, Next run, .+` };
      launch({ fresh: true, engine: true });
      // The joined phone has the engine's whole access: no connection reads without the switch.
      await steps("engine-routine-detail", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${thistle}` }, 60_000),
        ...openBotTasks(thistle!),
        scrollTo({ id: "bot-routines" }, "DOWN"),
        tap({ id: "bot-routines" }),
        waitFor(row, 60_000),
        tap(row),
        still,
        see({ id: "routines-title", text: lit(name) }),
        see({ id: "routine-active" }),
        see({ id: "routine-run-now", text: "Run now" }),
        see("Schedule"),
        see("Every hour"),
        see("Next run"),
        see("Your time"),
        scrollTo({ text: lit(instruction) }, "DOWN"),
        scrollTo({ text: "Run history" }, "DOWN"),
        waitFor(lit("No runs yet.")),
      ]);
      await shoot("engine-routine-detail");
      // A run the owner starts on the computer shows in the open history.
      await engineCommand(url, credential, "checkin.run", { checkInId: id });
      const done = await until(
        "the engine's record of the routine's run",
        async () => {
          const { runs } = await engineRoutine(url, credential, id);
          return runs.length === 1 && runs[0]!.turn?.state === "done" ? runs[0] : null;
        },
        120_000,
      );
      expect(done).toMatchObject({ status: "sent", reason: null, taskId: expect.any(String) });
      await steps("engine-routine-history", [
        scrollTo({ id: "routine-run-.*", text: ".*, Done" }, "DOWN", 60_000),
        notSee(lit("No runs yet.")),
      ]);
      await shoot("engine-routine-history");
      await steps("engine-routine-back", [
        tap({ id: "back", text: "Back to routines" }),
        waitFor(row),
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${thistle}` }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    },
  );

  it(
    "on the engine: F-189 F-195 F-352: on iPhone, a person makes, edits and deletes a routine",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const form = duo ? "duo-folded" : "iphone";
      let createdId: string | null = null;
      onTestFinished(async () => {
        if (createdId) {
          await engineCommand(url, credential, "checkin.remove", { checkInId: createdId }).catch(
            () => {},
          );
        }
        await engineRemoveBots(url, credential, ["Alder"]);
      });
      const [alder] = await engineBots(url, credential, ["Alder"]);
      const initialName = "Garden check";
      const instruction = "Check the greenhouse sensors.";
      const editedName = "Greenhouse audit";
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-routine-empty", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${alder}` }, 60_000),
          ...openBotTasks(alder!),
          ...(duo
            ? [waitFor({ id: "bot-routines" }, 30_000)]
            : [scrollTo({ id: "bot-routines" }, "DOWN")]),
          tap({ id: "bot-routines" }),
          waitFor({ id: "routines-empty" }, 60_000),
          see({ id: "new-routine" }),
          still,
        ]);
        await shoot(`engine-routine-empty-${form}`, "dark");

        // Tapping the sheet title outside the form fields dismisses any open keyboard, including
        // multiline and number-pad keyboards that have no Done key.
        const dismissKeyboard: Step[] = [tap({ id: "routine-editor-title" }), still];

        // Open New routine and pick "Every few hours or minutes"; its fields and preview scroll
        // into the form body above the Cancel/Save footer on their own.
        await steps("engine-routine-every", [
          tap({ id: "new-routine" }),
          waitFor({ id: "routine-editor" }, 30_000),
          see({ id: "routine-editor-title", text: "New routine" }),
          see({ id: "routine-bot-picker" }),
          typeInto("routine-name", initialName),
          ...dismissKeyboard,
          scrollTo({ id: "routine-instruction" }, "DOWN"),
          typeInto("routine-instruction", instruction),
          ...dismissKeyboard,
          scrollTo({ id: "routine-when-every" }, "DOWN"),
          tap({ id: "routine-when-every" }),
          still,
        ]);
        await waitForLayout(
          "routine-count and preview inside the editor body above the footer",
          (at) => {
            const body = at.get("routine-editor-body")?.[0];
            const count = at.get("routine-count")?.[0];
            const preview = at.get("routine-preview")?.[0];
            if (!body || !count || !preview) return null;
            return count.y1 >= body.y1 && count.y2 <= body.y2 && preview.y2 <= body.y2
              ? { body, count, preview }
              : null;
          },
          {
            describe: (at) =>
              `${whereAre(at, "routine-editor-body", "routine-count")}; ${whereAre(at, "routine-editor-body", "routine-preview")}`,
            ms: 15_000,
          },
        );

        // Verify the 5-minute floor refuses a 2-minute interval.
        await steps("engine-routine-floor", [
          typeInto("routine-count", "2"),
          ...dismissKeyboard,
          tap({ id: "routine-editor-save" }),
          scrollTo({ id: "routine-when-error" }, "DOWN"),
          see({ id: "routine-when-error", text: lit("Routines run at least 5 minutes apart.") }),
          still,
        ]);
        await shoot(`engine-routine-floor-${form}`, "dark");

        // Fix the schedule to 15 minutes and save.
        await steps("engine-routine-editor", [
          scrollTo({ id: "routine-count" }, "UP"),
          typeInto("routine-count", "15"),
          ...dismissKeyboard,
          scrollTo({ id: "routine-preview" }, "DOWN"),
          see({
            id: "routine-preview",
            text: "Runs every 15 minutes\\. Next: .+, then .+:\\d{2}.*, .+:\\d{2}.*\\.",
          }),
          still,
        ]);
        await shoot(`engine-routine-editor-${form}`, "dark");

        await steps("engine-routine-created", [
          tap({ id: "routine-editor-save" }),
          waitGone({ id: "routine-editor" }, 30_000),
          waitFor({ id: "routines-title", text: lit(initialName) }, 60_000),
          see({ id: "routine-edit", text: "Edit" }),
          see({ id: "routine-delete", text: "Delete" }),
          see("Every 15 minutes"),
          scrollTo({ text: lit(instruction) }, "DOWN"),
          still,
        ]);
        await shoot(`engine-routine-created-${form}`, "dark");

        const created = await until(
          "the engine's record of the created routine",
          async () => {
            const list = await engineBotRoutines(url, credential, alder!);
            return list.find((each) => each.name === initialName) ?? null;
          },
          30_000,
        );
        createdId = created.id;
        expect(created).toMatchObject({
          name: initialName,
          text: instruction,
          schedule: { kind: "every", ms: 15 * 60_000 },
        });

        // Edit the routine's name from its detail screen.
        await steps("engine-routine-edit", [
          scrollTo({ id: "routine-edit" }, "UP"),
          tap({ id: "routine-edit" }),
          waitFor({ id: "routine-editor" }, 30_000),
          see({ id: "routine-editor-title", text: "Edit routine" }),
          see({ id: "routine-name", text: lit(initialName) }),
          typeInto("routine-name", editedName),
          ...dismissKeyboard,
        ]);
        await shoot(`engine-routine-edit-${form}`, "dark");

        await steps("engine-routine-edited", [
          tap({ id: "routine-editor-save" }),
          waitGone({ id: "routine-editor" }, 30_000),
          waitFor({ id: "routines-title", text: lit(editedName) }, 60_000),
          still,
        ]);

        const edited = await until(
          "the engine's record of the edited routine",
          async () => {
            const list = await engineBotRoutines(url, credential, alder!);
            return list.find((each) => each.id === created.id && each.name === editedName) ?? null;
          },
          30_000,
        );
        expect(edited.name).toBe(editedName);

        // Delete the routine with confirmation.
        await steps("engine-routine-delete-sheet", [
          scrollTo({ id: "routine-delete" }, "UP"),
          tap({ id: "routine-delete" }),
          waitFor({ id: "routine-delete-sheet" }, 30_000),
          see({ id: "routine-delete-title", text: lit(`Delete ${editedName}?`) }),
          see({
            id: "routine-delete-body",
            text: "It won't run again, and Clawtrate can't show its runs afterwards\\..*",
          }),
          still,
        ]);
        await shoot(`engine-routine-delete-${form}`, "dark");

        await steps("engine-routine-deleted", [
          tap({ id: "routine-delete-confirm" }),
          waitGone({ id: "routine-delete-sheet" }, 30_000),
          waitFor({ id: "routines-empty" }, 60_000),
          still,
        ]);
        await shoot(`engine-routine-deleted-${form}`, "dark");
        createdId = null;

        await until(
          "the engine's removal of the routine",
          async () => {
            const list = await engineBotRoutines(url, credential, alder!);
            return list.length === 0 ? true : null;
          },
          30_000,
        );
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: a routine's message: on iPhone, a routine's Run now shows its instruction in the task it started as the Routine row, with no avatar and no bubble of yours, at both text sizes",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Samphire"]));
      const [samphire] = await engineBots(url, credential, ["Samphire"]);
      const name = "Rain gauge routine";
      const instruction = "Read the rain gauge and note the level.";
      // Every hour from now: its first run is an hour away, long after the check has ended.
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: samphire,
        name,
        text: instruction,
        schedule: { kind: "every", ms: 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const id = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId: id });
      });
      const routineRow = {
        id: `routine-${lit(id)}`,
        text: `${lit(name)}, Every hour, Next run, .+`,
      };
      // The task's run has ended: the state the row says after the instruction.
      const card = { id: "messaged-toggle", text: lit(`Routine: ${instruction} Completed.`) };
      const label = { id: "messaged-who", text: "Routine" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-routine-row-run", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${samphire}` }, 60_000),
          ...openBotTasks(samphire!),
          scrollTo({ id: "bot-routines" }, "DOWN"),
          tap({ id: "bot-routines" }),
          waitFor(routineRow, 60_000),
          tap(routineRow),
          waitFor({ id: "routine-run-now", text: "Run now" }, 60_000),
          tap({ id: "routine-run-now", text: "Run now" }),
        ]);
        const done = await until(
          "the engine's record of the routine's run",
          async () => {
            const { runs } = await engineRoutine(url, credential, id);
            return runs.length === 1 && runs[0]!.turn?.state === "done" ? runs[0] : null;
          },
          120_000,
        );
        const key = done.taskId!;
        // The engine's record: the task's one message of the person's role is the routine's, with
        // its instruction, and no bot's.
        const messages = await engineMessages(url, credential, key);
        expect(messages.filter((each) => each.role === "person")).toEqual([
          { role: "person", checkInId: id, fromBot: null, text: instruction },
        ]);
        const task = { id: `task-${lit(key)}` };
        const open = (largest = false): Step[] => [
          waitFor(task, 60_000),
          tap(task),
          waitFor({ id: "transcript" }, 60_000),
          // At the largest size the chat opens on its first lines, and from its end the row is
          // under the floating header, where Maestro still counts it in view: a slow, short drag
          // down brings it clear.
          ...(largest
            ? [
                { tapOn: { id: "jump-to-latest", optional: true } },
                waitGone({ id: "jump-to-latest" }, 20_000),
                { swipe: { start: "50%,35%", end: "50%,60%", duration: 1_000 } },
                still,
                see(label),
                see({ id: "messaged-first", text: lit(instruction) }),
              ]
            : [waitFor(card, 60_000), still]),
          // The chat is showing: the bot's reply is there, and no bubble of the person's.
          notSee({ id: "turn-user" }),
        ];
        await steps("engine-routine-row", [
          tap({ id: "back", text: "Back to routines" }),
          waitFor(routineRow),
          tap({ id: "back" }),
          waitFor({ id: `bot-tasks-${samphire}` }, 20_000),
          ...open(),
          see(label),
          see({ id: "messaged-first", text: lit(instruction) }),
          see(lit(ENGINE_REPLY)),
          notSee({ id: "messaged-body" }),
        ]);
        await shoot("engine-routine-row", "dark");
        // Open: the instruction, with no sender above it, and the run's note.
        await steps("engine-routine-row-open", [
          tap(card),
          waitFor({ id: "messaged-body" }, 10_000),
          see({ id: "messaged-sent", text: lit(instruction) }),
          see({ id: "messaged-note", text: lit("This run has finished.") }),
          notSee({ id: "messaged-open" }),
          still,
        ]);
        await shoot("engine-routine-row-open", "dark");
        await steps("engine-routine-row-closed", [tap(card), waitGone({ id: "messaged-body" })]);
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-routine-row-ax5", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${samphire}` }, 60_000),
          ...openBotTasks(samphire!),
          ...open(true),
        ]);
        await shoot("engine-routine-row-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: the live row with its turn: on iPhone, a reply still being written and the line that says the bot works stay under the message they answer, above the routines queued behind it, and go with the next turn when it starts",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const made: string[] = [];
      // The routines first, then the bot, which stops its held turns as its name is freed.
      onTestFinished(async () => {
        for (const checkInId of made)
          await engineCommand(url, credential, "checkin.remove", { checkInId }).catch(() => {});
        await engineRemoveBots(url, credential, ["Purslane"]);
      });
      // Purslane holds each turn's reply until the check lets it go on.
      const [purslane] = await engineBots(url, credential, ["Purslane"], ENGINE_BRIEF);
      const { key, routines } = await engineQueuedRounds(url, credential, purslane!);
      made.push(...routines);
      // The engine's record: the two messages behind the held turn are the routines' own, which
      // Purslane made itself, so they are Purslane's.
      const messages = await engineMessages(url, credential, key);
      expect(messages.filter((each) => each.checkInId !== null)).toEqual(
        ENGINE_ROUNDS.map((text, at) => ({
          role: "person",
          checkInId: routines[at],
          fromBot: purslane,
          text,
        })),
      );
      const routine = (text: string, state: string) => ({
        id: "messaged-toggle",
        text: `Routine: ${lit(text)} ${state}\\.`,
      });
      const [beans, roses] = ENGINE_ROUNDS as [string, string];
      const box = (shown: Awaited<ReturnType<typeof layout>>, id: string, at = 0) => {
        const found = shown.get(id)?.[at];
        expect(found, `${id} ${at}`).toBeDefined();
        return found!;
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-live-row-queued", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${purslane}` }, 60_000),
          ...openBotTasks(purslane!),
          waitFor({ id: `task-${lit(key)}` }, 60_000),
          tap({ id: `task-${lit(key)}` }),
          waitFor({ id: "running" }, 60_000),
          waitFor(routine(beans, "Queued"), 60_000),
          see(routine(roses, "Queued")),
          see(lit(HELD_FIRST)),
          still,
        ]);
        // The held reply and the line that says Purslane works, then both routines, in order.
        const queued = await layout(HELD_FIRST);
        expect(box(queued, HELD_FIRST).y2).toBeLessThanOrEqual(box(queued, "running").y1);
        expect(box(queued, "running").y2).toBeLessThanOrEqual(box(queued, "messaged-toggle").y1);
        expect(box(queued, "messaged-toggle").y2).toBeLessThanOrEqual(
          box(queued, "messaged-toggle", 1).y1,
        );
        await shoot("engine-live-row-queued", "dark");
        // The turn goes on to its end, and the first routine's turn starts, held in its turn.
        await engineGoOn(url, credential, purslane!);
        await engineGoOn(url, credential, purslane!);
        await steps("engine-live-row-next", [
          waitFor(routine(beans, "Working"), 120_000),
          see(routine(roses, "Queued")),
          waitFor({ id: "running" }, 60_000),
          waitFor(lit(HELD_FIRST), 60_000),
          still,
        ]);
        const next = await layout(HELD_FIRST);
        // The first routine's row, then its held reply and the working line, then the second.
        expect(box(next, "messaged-toggle").y2).toBeLessThanOrEqual(box(next, HELD_FIRST).y1);
        expect(box(next, HELD_FIRST).y2).toBeLessThanOrEqual(box(next, "running").y1);
        expect(box(next, "running").y2).toBeLessThanOrEqual(box(next, "messaged-toggle", 1).y1);
        await shoot("engine-live-row-next", "dark");
        // The same at the largest text size, in place: the working line between the two routines.
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-live-row-next-ax5", [
          still,
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitGone({ id: "jump-to-latest" }, 20_000),
          // From the chat's end, where the second routine is, a slow drag down brings the working
          // line above it into view, clear of the header that Maestro counts as in view.
          { swipe: { start: "50%,35%", end: "50%,65%", duration: 1_500 } },
          still,
          see({ id: "running" }),
        ]);
        await shoot("engine-live-row-next-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-351: on iPhone, Run once now runs a paused routine once and leaves it paused, and a second while that run goes on is skipped",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Burnet holds each turn's reply until it is told twice to go on (`ENGINE_BRIEF`).
      const [burnet] = await engineBots(url, credential, ["Burnet"], ENGINE_BRIEF);
      const name = "Morning notes";
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: burnet,
        name,
        text: "Please reply in plain text about the morning notes.",
        schedule: { kind: "every", ms: 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const id = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId: id });
        // A run's held turn ends, wherever the check stopped.
        await engineGoOn(url, credential, burnet!);
        await engineGoOn(url, credential, burnet!);
      });
      await engineCommand(url, credential, "checkin.disable", { checkInId: id });
      const row = { id: `routine-${lit(id)}`, text: `${lit(name)}, Paused, .+` };
      const run = { id: "routine-run-now", text: "Run once now", enabled: true };
      launch({ fresh: true, engine: true });
      await steps("engine-routine-paused", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${burnet}` }, 60_000),
        ...openBotTasks(burnet!),
        scrollTo({ id: "bot-routines" }, "DOWN"),
        tap({ id: "bot-routines" }),
        waitFor(row, 60_000),
        tap(row),
        waitFor({ id: "routines-title", text: lit(name) }),
        waitFor({ id: "routine-active" }, 60_000),
        see(run),
      ]);
      await shoot("engine-routine-paused");
      await steps("engine-routine-run-once", [
        tap(run),
        scrollTo({ id: "routine-run-.*", text: ".*, Running" }, "DOWN", 120_000),
      ]);
      const once = await until("the engine's record of the run", async () => {
        const read = await engineRoutine(url, credential, id);
        return read.runs.length === 1 ? read : null;
      });
      expect(once.routine.enabled).toBe(false);
      expect(once.runs[0]).toMatchObject({ status: "sent", turn: { state: "running" } });
      // The engine records a second run while the first goes on, and skips it.
      const skipped = {
        id: "routine-run-.*",
        text: `.*${lit(", Skipped: Its last run has not finished.")}`,
      };
      await steps("engine-routine-run-again", [
        scrollTo(run, "UP"),
        tap(run),
        scrollTo(skipped, "DOWN", 120_000),
        see({ id: "routine-run-.*", text: ".*, Running" }),
      ]);
      await shoot("engine-routine-skipped");
      const twice = await engineRoutine(url, credential, id);
      expect(twice.routine.enabled).toBe(false);
      expect(twice.runs).toMatchObject([
        { status: "skipped-busy", taskId: null },
        { status: "sent", turn: { state: "running" } },
      ]);
      await engineGoOn(url, credential, burnet!);
      await engineGoOn(url, credential, burnet!);
      const ended = await until("the run's turn to end", async () => {
        const read = await engineRoutine(url, credential, id);
        return read.runs[1]?.turn?.state === "done" ? read : null;
      });
      expect(ended.routine.enabled).toBe(false);
      expect(ended.runs).toHaveLength(2);
      await annotate(
        "The engine recorded one run that sent its message and one skipped while it went on, and kept the routine paused throughout.",
        "notice",
      );
      // The run's row says how its turn ended; still paused, the button runs it once. Turned on
      // elsewhere, it says Run now.
      try {
        await steps("engine-routine-run-finished", [
          scrollTo({ id: "routine-run-.*", text: ".*, Done" }, "DOWN", 60_000),
          notSee({ id: "routine-run-.*", text: ".*, Running" }),
        ]);
      } finally {
        await shoot("engine-routine-run-finished");
      }
      await steps("engine-routine-still-paused", [scrollTo(run, "UP")]);
      await engineCommand(url, credential, "checkin.enable", { checkInId: id });
      await steps("engine-routine-now-active", [
        waitFor({ id: "routine-run-now", text: "Run now" }, 60_000),
      ]);
    },
  );

  it(
    "on the engine: F-115: on iPhone, a file a bot attaches shows under its message with its name and size, and Save opens the share sheet for it at once, from a file of the app's own that is gone once the sheet closes",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // Teasel writes a two-page PDF and a text note in its own folder and hands both over.
      const [teasel] = await engineBots(engine.url, engine.credential, ["Teasel"], ENGINE_FILER);
      const key = await engineTask(engine.url, engine.credential, teasel!, "File check");
      await engineHandOver(engine.url, engine.credential, key, [ATTACH_PDF_PATH, ATTACH_TEXT_PATH]);
      // A line the PDF holds, and nothing else the app keeps: where the shared file is.
      const inPdf = "Lake loop review";
      launch({ fresh: true, engine: true });
      const pdf = { id: "bot-file-info", text: lit("reviews-draft.pdf, 1 KB") };
      const save = { id: "bot-file-save", text: lit("Save reviews-draft.pdf") };
      await steps("file-row", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${teasel}` }, 60_000),
        ...openBotTasks(teasel!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor(lit(ENGINE_FILED), 60_000),
        scrollTo({ id: "bot-file-info", text: lit("reviews.txt, 1 KB") }, "DOWN"),
        see(pdf),
        see({ id: "bot-file-info", text: lit("reviews.txt, 1 KB") }),
        see(save),
        see({ id: "bot-file-save", text: lit("Save reviews.txt") }),
        notSee({ id: "bot-file-note" }),
      ]);
      await shoot("bot-files-ready");
      expect(sharedFolders()).toEqual([]);

      // Save: the sheet opens with no question first, for the file the app wrote of its own.
      // Its header names the file and its exact size, as iOS reads it from the file the app wrote.
      const savedAt = Date.now();
      await steps("file-sheet", [
        tap(save),
        waitFor("Save to Files", SHARE_SHEET_MS),
        // The header's name and size are iOS's own caption, filled in after the sheet is up:
        // waited for, as the size below is, never assumed at once. As long as the sheet: on a
        // loaded runner the sheet took most of its minute and the name came after 20 s (#963).
        waitFor("reviews-draft", SHARE_SHEET_MS),
        // While the sheet is open the row says nothing: no failure, no outcome yet.
        notSee({ id: "bot-file-note" }),
        // iOS reads the size from the file once it has the sheet up: given a moment, never
        // assumed at once.
        waitFor(lit(`PDF Document · ${reviewsDraftPdf().length} bytes`), SHARE_SHEET_MS),
        notSee({ id: "bot-file-note" }),
      ]);
      await annotate(
        `F-115: Save, and the share sheet with its name and size, took ${Math.round((Date.now() - savedAt) / 1000)} s, Maestro's start included`,
        "notice",
      );
      await shoot("bot-files-share-sheet");
      expect(containerHits([inPdf])[0]).toBeGreaterThan(0);
      // One folder of the share step's own, holding the file the sheet offers.
      const [folder, ...others] = sharedFolders();
      expect(others).toEqual([]);
      expect(folder).toBeDefined();

      // A person closes the sheet with a tap outside it, at a point with no control under it,
      // near the top beside the title. On iOS 27 that tap also reaches the screen under the
      // sheet, so it isn't the centre of the sheet's full-screen dismiss region, which is the
      // row's own Save button. On a loaded runner a tap now and then didn't close it, and the
      // sheet stayed up and at rest (#1025), so the check taps again, as a person would.
      const closeSheet = tapUntilGone(
        { point: "75%,11%" },
        "Save to Files",
        "Tap outside the share sheet",
      );
      // Closed without choosing: the row is ready again and the file is gone.
      const closing = await steps("file-sheet-closed", [
        ...closeSheet,
        see(save),
        notSee({ id: "bot-file-note", text: lit(BOT_FILE_WORDS.saved) }),
      ]);
      // Which tap closed it, said in the run's report (a notice on CI), read from the flow that
      // tapped. A person's first tap has to close it: a later tap on run after run is the app
      // dropping that tap, not the runner (#1025).
      const closed = tapsTaken(closeSheet, closing, "the share sheet");
      await annotate(closed.message, closed.type);
      await until("the shared file deleted", async () => containerHits([inPdf])[0] === 0);
      expect(sharedFolders()).not.toContain(folder);

      // Ready again: Save opens the sheet a second time, for a folder of its own. Save to Files
      // picked there and ended without saving, the sheet is done with, the row is ready, and that
      // folder is gone too: nothing waits for an answer that doesn't come.
      await steps("file-sheet-again", [
        tap(save),
        waitFor("Save to Files", SHARE_SHEET_MS),
        waitFor(lit(`PDF Document · ${reviewsDraftPdf().length} bytes`), SHARE_SHEET_MS),
        notSee({ id: "bot-file-note" }),
      ]);
      const [again, ...more] = sharedFolders();
      expect(more).toEqual([]);
      expect(again).toBeDefined();
      expect(again).not.toBe(folder);
      // On the Simulator iOS can end Save to Files without a picker; where one shows, it is
      // cancelled, and a sheet left up to choose again is closed with a tap outside it.
      const choose = "Choose Save to Files";
      const cancelPicker = "Cancel the Save to Files picker";
      const closeLeft = "Close the share sheet left up";
      const saving = await steps("file-save-to-files-cancelled", [
        { tapOn: { text: "Save to Files", label: choose } },
        { extendedWaitUntil: { visible: "Cancel", timeout: 15_000, optional: true } },
        {
          runFlow: {
            when: { visible: "Cancel" },
            commands: [{ tapOn: { text: "Cancel", label: cancelPicker } }],
          },
        },
        { runFlow: { when: { visible: "Save to Files" }, commands: closeSheet, label: closeLeft } },
      ]);
      // Which of the two this run tested, said in the run's report (a notice on CI). It is read
      // from the flow that taps, whose output names each command that ran, so a picker that
      // shows late is still told right. Every assertion below holds whichever it was.
      const ran = (label: string) => saving.includes(`${label}... COMPLETED`);
      await annotate(
        !ran(choose)
          ? "Maestro's output didn't say which path Save to Files took"
          : ran(cancelPicker)
            ? "the picker was shown and cancelled"
            : "Save to Files ended without a picker",
        ran(choose) ? "notice" : "warning",
      );
      // And which tap closed a sheet left up, as above, or that none was needed.
      const left: ReportLine = saving.includes(`${closeLeft}... SKIPPED`)
        ? {
            message: "the share sheet had gone after Save to Files, so no tap was needed",
            type: "notice",
          }
        : tapsTaken(closeSheet, saving, "the share sheet left up after Save to Files");
      await annotate(left.message, left.type);
      await steps("file-save-to-files-closed", [
        waitGone("Save to Files", 30_000),
        see(save),
        // Cancelled is not saved: the row says nothing, so a wrong "Saved to Files." fails here.
        notSee({ id: "bot-file-note" }),
      ]);
      await until("the second shared file deleted", async () => !sharedFolders().includes(again!));
      expect(containerHits([inPdf])).toEqual([0]);
    },
  );

  it(
    "on the engine: F-115: on iPhone, tapping a PDF: chat and Task details open the reader with file information, and Close returns to its opener",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [bryony] = await engineBots(engine.url, engine.credential, ["Bryony"], ENGINE_FILER);
      // Bryony writes the PDF and note in its own folder and hands them over while the chat is open.
      const key = await engineTask(engine.url, engine.credential, bryony!, "Preview check");
      const pdf = { id: "bot-file-info", text: "reviews-draft\\.pdf.*" };
      const close = { id: "document-preview-close" };
      const info = { id: "document-preview-info" };
      launch({ fresh: true, engine: true });
      await steps("preview-open-chat", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bryony}` }, 60_000),
        ...openBotTasks(bryony!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 60_000),
        waitFor(lit(ENGINE_FILED), 60_000),
        notSee({ id: "bot-file-info" }),
      ]);
      await engineHandOver(engine.url, engine.credential, key, [ATTACH_PDF_PATH, ATTACH_TEXT_PATH]);
      // Handed over while the chat stays open.
      await steps("preview-live-files", [
        waitFor(pdf, 60_000),
        waitFor({ id: "bot-file-info", text: "reviews\\.txt.*" }, 60_000),
      ]);
      await steps("preview-pdf", [
        tap(pdf),
        waitFor(close, 60_000),
        waitFor("PDF.*"),
        waitFor("Lake loop review"),
        notSee("reviews-draft.*"),
      ]);
      await shoot("pdf-reader");
      const at = await layout("Lake loop review");
      const line = at.get("Lake loop review")![0]!;
      const closeButton = at.get(close.id)![0]!;
      const infoButton = at.get(info.id)![0]!;
      // The fixture is 300 PDF points wide. Its first 14-point line has a baseline
      // 80 points below the paper's top edge. Allow for font metrics and the bar's inset.
      const width = infoButton.x2 + closeButton.x1;
      const gap = line.y1 - closeButton.y2 - (70 * width) / 300;
      expect(gap).toBeGreaterThan(-12);
      expect(gap).toBeLessThan(32);
      await steps("preview-share", [
        tap("Share"),
        waitFor("Save to Files", SHARE_SHEET_MS),
        waitFor("reviews-draft", SHARE_SHEET_MS),
      ]);
      expect(containerHits([reviewsDraftPdf()])[0]).toBeGreaterThan(0);
      await steps("preview-file-info-and-return", [
        ...tapUntilGone({ point: "75%,11%" }, "Save to Files", "Close the reader’s share sheet"),
        tap(info),
        waitFor("Done"),
        see("(?s).*reviews-draft\\.pdf.*"),
        tap("Done"),
        waitFor(close),
        tap(close),
        waitFor(pdf, 30_000),
        ...chatAction("Task details"),
        waitFor({ id: "task-handed-over-files" }),
        scrollTo(pdf, "DOWN"),
        tap(pdf),
        waitFor(close),
        see("PDF.*"),
        tap(close),
        waitFor({ id: "task-handed-over-files" }),
        waitFor(pdf, 30_000),
      ]);
      await until(
        "the preview copy deleted after Close",
        async () => containerHits([reviewsDraftPdf()])[0] === 0,
      );
      await shoot("handed-over-files");
    },
  );

  it("F-002: on iPhone, a first pairing at a protected address asks once for what sending needs and nothing at the admin tier, lists those scopes, and once approved holds them: Settings asks for nothing more, and a task's chat has no read-only line", async () => {
    const own = await gatewayTask("pip", "Write check");
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("write-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      const request = await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      // One request: the interactive tier, in its order, and neither admin nor device access.
      expect(request.scopes).toEqual(INTERACTIVE);
      const profiles = lit("About OpenClaw profiles");
      await steps("write-approval-note", [waitFor({ id: "approve-note" }), see(profiles)]);
      await shootPostures("pairing-approval-note");
      await steps("write-profile-help", [tap(profiles), see("Add .*profile.* after openclaw.*")]);
      await shootPostures("pairing-profile-help");
      await steps("write-pairing", [
        ...INTERACTIVE.map((scope) =>
          scrollTo({ id: `scope-${lit(scope)}`, text: lit(scopeWords(scope)) }, "DOWN"),
        ),
        notSee({ id: "scope-operator.admin" }),
        notSee({ id: "scope-operator.pairing" }),
        notSee({ id: "scopes-differ" }),
      ]);
      await shoot("pairing-write");
      devGateway("approve");
      await steps("write-home", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-pip" }, 60_000),
      ]);
      const paired = (await devices()).paired.find((d) => d.deviceId === request.deviceId);
      expect(paired?.scopes).toEqual(INTERACTIVE);
      await steps("write-settings", [
        ...openSettings,
        ...gatewayDetails,
        scrollTo(
          { id: "granted-scopes", text: lit(INTERACTIVE.join(", ")) },
          "DOWN",
          SETTINGS_SCROLL_MS,
        ),
        notSee({ id: "settings-access" }),
        notSee({ id: "settings-access-ask" }),
        tap({ id: "settings-close" }),
        waitGone({ id: "settings" }, 20_000),
      ]);
      await steps("write-chat", [
        ...openBotTasks("pip"),
        waitFor({ id: `task-${lit(own.key)}` }, 60_000),
        tap({ id: `task-${lit(own.key)}` }),
        waitFor({ id: "transcript" }, 30_000),
        notSee({ id: "read-only" }),
        notSee({ id: "read-only-ask" }),
      ]);
      await shoot("chat-write");
      // Holding what it asked for, the app asked the gateway's owner for nothing more.
      expect((await devices()).pending.filter((r) => r.deviceId === request.deviceId)).toEqual([]);
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key: own.key, deleteTranscript: true }).catch(
        () => {},
      );
    }
  });

  it("F-648: on iPhone, Regenerate name replaces a task's name", async () => {
    const isIPhoneSE = process.env.CLAWTRATE_IOS_DEVICE_TYPE === "iPhone SE (3rd generation)";
    type Provider = { models: Record<string, unknown>[] };
    type Config = { hash: string; config: { models: { providers: Record<string, Provider> } } };
    const config = await gatewayCall<Config>("config.get", {});
    const models = config.config.models.providers.scripted!.models;
    const utility = { ...models[0]!, id: "dev-2", name: "Scripted small model" };
    await gatewayCall("config.patch", {
      baseHash: config.hash,
      raw: JSON.stringify({
        models: { providers: { scripted: { models: [...models, utility] } } },
        agents: { defaults: { utilityModel: "scripted/dev-2" } },
      }),
    });
    onTestFinished(async () => {
      const latest = await gatewayCall<Config>("config.get", {});
      await gatewayCall("config.patch", {
        baseHash: latest.hash,
        raw: JSON.stringify({
          models: { providers: { scripted: { models } } },
          agents: { defaults: { utilityModel: null } },
        }),
        replacePaths: ["models.providers.scripted.models"],
      });
    });

    const key = `agent:marlow:dashboard:${randomBytes(6).toString("hex")}`;
    const title = "Weekend garden plan";
    await gatewayCall("sessions.create", { key, agentId: "marlow", label: title });
    onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
    await gatewayCall("chat.send", {
      sessionKey: key,
      message: "Plan the spring garden beds. #text",
      idempotencyKey: key,
    });
    await until(
      "Marlow's scripted reply",
      async () => {
        const row = (await sessions()).find((each) => each.key === key);
        return row?.status === "done" && row.lastMessagePreview;
      },
      180_000,
    );

    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    launch({ fresh: true, devGateway: front.url });
    await steps("regenerate-name-connect", [
      waitFor({ id: "welcome" }),
      ...(isIPhoneSE ? [scrollTo({ id: "connect-a-gateway" }, "DOWN")] : []),
      tap({ id: "connect-a-gateway" }),
      ...typeAddress(front.url, env.token),
      waitFor({ id: "pairing" }, 90_000),
    ]);
    await until("the app's pairing request", async () =>
      (await devices()).pending.find((each) => each.displayName === "Clawtrate iPhone"),
    );
    devGateway("approve");
    const row = { id: `task-${lit(key)}` };
    const titleId = `task-title-${lit(key)}`;
    const showTask = (step: string) =>
      steps(step, [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: titleId, text: lit(title) }, 60_000),
      ]);
    const showLargeText = (step: string) => {
      textSize("accessibility-extra-extra-extra-large");
      return steps(step, [scrollTo(row, "DOWN", LARGEST_TEXT_SCROLL_MS)]);
    };
    await showTask("regenerate-name-open");
    if (isIPhoneSE) {
      onTestFinished(() => textSize("large"));
      await showLargeText("regenerate-name-large-text");
    }
    await shoot("regenerate-name-before");
    const openMenu = (step: string) =>
      steps(step, [{ longPressOn: row }, waitFor("Regenerate name", 10_000), see("Rename")]);
    await openMenu("regenerate-name-menu");
    if (await shoot("regenerate-name-menu", "light")) {
      // The native action sheet takes the app's appearance when it opens.
      if (!isIPhoneSE) {
        await steps("regenerate-name-close-menu", [tap("Cancel"), waitGone("Regenerate name")]);
      }
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      await pause(1_500);
      if (isIPhoneSE) {
        // At AX5, the native sheet puts Cancel below the visible options.
        textSize("large");
        launch({ devGateway: front.url });
        await showTask("regenerate-name-reopen-task");
        await showLargeText("regenerate-name-dark-large-text");
      }
      await openMenu("regenerate-name-dark-menu");
      await shoot("regenerate-name-menu", "dark");
    }
    await steps("regenerate-name-choose", [tap("Regenerate name")]);
    const name = await until(
      "the regenerated name on the gateway",
      async () => {
        const { session } = await gatewayCall<{ session?: { autoLabel?: string; label?: string } }>(
          "sessions.describe",
          { key },
        );
        return session?.autoLabel && !session.label ? session.autoLabel : null;
      },
      60_000,
    );
    await steps("regenerate-name-renamed", [
      waitFor({ id: titleId, text: lit(name) }, 30_000),
      notSee({ id: "task-notice-text" }),
    ]);
    if (isIPhoneSE) {
      await steps("regenerate-name-show-row", [
        { swipe: { start: "50%,70%", end: "50%,60%", duration: 1_000 } },
        still,
        see({ id: titleId, text: lit(name) }),
      ]);
    }
    await shoot("regenerate-name-renamed");
  });

  async function tapFastSwitch(id: string) {
    const boxes = (await layout()).get(id);
    expect(boxes).toHaveLength(1);
    const { x1, y1, x2, y2 } = boxes![0]!;
    return tap({ point: `${Math.round((x1 + x2) / 2)},${Math.round((y1 + y2) / 2)}` });
  }

  it(
    "on the engine: F-322 F-450: on iPhone, task info lists changed files, sorts them from a menu, opens a workspace file with share actions, and Back restores the chat; with no files it shows no sort or Refresh",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [heath] = await engineBots(engine.url, engine.credential, ["Heath"], ENGINE_CHANGER);
      // Heath's turn makes a file in its own folder and says so.
      const key = await engineTask(engine.url, engine.credential, heath!, "Free some disk space");
      await until("Heath's reply", async () => {
        const tasks = await engineTasks(engine.url, engine.credential, heath!, 2);
        return tasks.find((task) => task.key === key)?.status === "done" || null;
      });
      const file = { id: "task-file-row", text: "2026-transcode-cache\\.md, .*" };
      const folder = { id: "task-folder-row", text: "changes, .*" };
      launch({ fresh: true, engine: true });
      // Heath's main conversation touched no files (#2432).
      await steps("task-files-none", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${heath}` }, 60_000),
        tap({ id: `bot-${heath}` }),
        waitFor({ id: "composer-field" }, 60_000),
        ...chatAction("Task details"),
        waitFor({ id: "task-info-details" }),
        scrollTo({ text: "No files yet" }, "DOWN"),
        see({ id: "task-folder-row", text: "Heath's workspace, .*" }),
        notSee({ text: "Sort: .*" }),
        notSee("Refresh"),
        notSee({ text: "Checked .*" }),
      ]);
      await shoot("task-files-none");
      launch({ engine: true });
      await steps("task-files", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${heath}` }, 60_000),
        ...openBotTasks(heath!),
        waitFor({ id: `bot-tasks-${heath}` }, 20_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "title-pill" }, 60_000),
        ...chatAction("Task details"),
        waitFor({ id: "task-info-details" }),
        waitFor(file, 60_000),
        see({ text: "Changed" }),
        see({ text: "Sort: Modified.*" }),
        see("Refresh"),
      ]);
      await shoot("task-files");
      await steps("task-files-sort-sheet", [
        tap({ text: "Sort: Modified.*" }),
        waitFor("Modified, newest first"),
        see("Cancel"),
      ]);
      await shoot("task-files-sort-sheet");
      await steps("task-files-sort-name", [
        tap("Name"),
        waitFor({ text: "Sort: Name" }),
        see(file),
      ]);
      await shoot("task-files-sort-name");
      await steps("task-folder", [
        scrollTo({ id: "task-folder-row", text: "Heath's workspace, .*" }, "DOWN"),
        tap({ id: "task-folder-row", text: "Heath's workspace, .*" }),
        waitFor(folder, 60_000),
        tap(folder),
        waitFor(file, 60_000),
        see({ text: "Sort: Name" }),
      ]);
      await shoot("task-folder");
      await steps("task-files-open", [
        tap(file),
        waitFor({ id: "task-file-text" }, 60_000),
        still,
        see("Cleared transcode cache"),
        see("Share"),
        see("Save to Files"),
        tap({ id: "back", text: "Back to changes" }),
        tap({ id: "back", text: "Back to Heath's workspace" }),
        tap({ id: "back", text: "Back to this task's files" }),
        tap({ id: "back", text: "Back to chat" }),
        see({ id: "transcript" }),
        tap({ id: "back", text: "Back to Heath's tasks" }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    },
  );

  it("F-119 F-121 F-122 F-123 F-124 F-440: on iPhone, a Messaged card opens to the exchange and collapses in place; touch and hold copies the message, and after reopening, Back from the recipient's task or its deletion returns to the open card", async ({
    annotate,
  }) => {
    await firstRun("pip", annotate);
    await firstRun("marlow", annotate);
    const { key } = await gatewayTask("pip", "Messaged check");
    // The task of Marlow's the message goes to: one the gateway can delete, as it can't a main task.
    const there = await gatewayTask("marlow", "Messaged here");
    // Pip messages it, and Marlow replies in the same call (the scripted model's `#message`).
    const sent = "#reply Could you look over the plan?";
    const reply = "Happy to help. The plan looks sound; I would leave half an hour earlier.";
    const card = { id: "messaged-toggle", text: lit(`Messaged Marlow: ${sent} Replied.`) };
    const body = { id: "messaged-body" };
    const sentText = { id: "messaged-sent", text: lit(sent) };
    const replyText = { id: "messaged-reply", text: lit(reply) };
    // Maestro counts Open as shown while the transcript's lower edge cuts it off, and then taps the
    // read-only bar below it (#1961), so Open is tapped once it is wholly in the transcript.
    const openButton = /^Open this message in Marlow's task$/;
    try {
      await gatewayCall("chat.send", {
        sessionKey: key,
        message: `#message ${there.key}`,
        idempotencyKey: `ios-messaged-${Date.now().toString(36)}`,
      });
      await until(
        "the check's run to end",
        async () => {
          const row = (await sessions()).find((each) => each.key === key);
          return row && !row.hasActiveRun && row.status !== "running" ? row : null;
        },
        // As long as a `#message` run may take: `SAME_CALL_RUN_MS` in tools/dev-gateway's scenarios.
        300_000,
      );
      // Leave more transcript below the exchange than fits on screen, so a jump to the end is visible.
      await inject(
        key,
        Array.from({ length: 20 }, (_, i) => `Stop ${i + 1} on the route.`).join("\n\n"),
      );
      await steps("messaged-card", [
        ...openBotTasks("pip"),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        // History can arrive after the chat opens. Start the search above the card, even if
        // the phone is already showing the later route note at the bottom.
        waitFor({ id: "turn-bot" }, 60_000),
        scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
        still,
        ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "run-line", text: ".*actions?.*" }),
        scrollTo(card, "DOWN", TRANSCRIPT_SCROLL_MS),
        still,
        see({ id: "jump-to-latest" }),
        notSee(body),
      ]);
      // The user's directive above the toggle and Pip's final answer below it are transcript
      // anchors. Maestro reads their bounds in screen points, including any scroll offset.
      const box = (shown: Awaited<ReturnType<typeof layout>>, id: string) => {
        // iOS can expose both a paragraph and its nested text with the same label and frame.
        const first = shown.get(id)?.[0];
        expect(first, id).toBeDefined();
        return first!;
      };
      const answer = "Marlow replied:";
      const closed = await layout(answer);
      await shoot("messaged-closed");
      expect(box(closed, "turn-user").y2).toBeLessThanOrEqual(box(closed, card.id).y1);
      expect(box(closed, card.id).y2).toBeLessThanOrEqual(box(closed, answer).y1);
      // F-440: a placeholder, read back first, makes a Copy that did nothing fail the check.
      setPasteboard("messaged-hold", "Clawtrate messaged check: before Copy message");
      await steps("messaged-hold", [
        { longPressOn: card },
        waitFor("Copy message", 10_000),
        see("Copy raw"),
        tap("Copy message"),
        waitGone("Copy message", 10_000),
      ]);
      expect(pasteboard()).toBe(sent);
      await steps("messaged-open", [tap(card), waitFor(replyText, 10_000), see(sentText), still]);
      const open = await layout();
      await shoot("messaged-open");
      for (const id of ["turn-user", card.id]) expect(box(open, id)).toEqual(box(closed, id));
      // No scroll or navigation between these taps: compare the same three native elements.
      await steps("messaged-reclose", [
        tap(card),
        waitGone(body, 10_000),
        notSee(sentText),
        notSee(replyText),
        see(card),
        still,
      ]);
      const reclosed = await layout(answer);
      await shoot("messaged-reclosed");
      for (const id of ["turn-user", card.id, answer])
        expect(box(reclosed, id)).toEqual(box(closed, id));
      await annotate(
        `After collapse, the prompt, Messaged row and answer returned to y = ${["turn-user", card.id, answer].map((id) => box(reclosed, id).y1).join(", ")} points.`,
      );
      await steps("messaged-recipient-scroll", [
        tap(card),
        waitFor(replyText, 10_000),
        see(sentText),
        ...scrollToChat({ id: "messaged-open" }, "DOWN"),
      ]);
      await steps("messaged-recipient", [
        await transcriptLinkTap(openButton),
        // Marlow's task, at the Message from Pip card of the run this message started, open.
        waitFor({ id: "messaged-toggle", text: "Message from Pip: .*" }, 60_000),
        still,
        see({ id: "messaged-sent" }),
      ]);
      await shoot("messaged-recipient");
      await steps("messaged-back-scroll", [
        tap({ id: "back" }),
        waitFor(card, 20_000),
        see({ id: "messaged-reply" }),
        ...scrollToChat({ id: "messaged-open" }, "DOWN"),
      ]);
      await steps("messaged-back", [
        await transcriptLinkTap(openButton),
        waitFor({ id: "messaged-toggle", text: "Message from Pip: .*" }, 60_000),
        still,
      ]);
      // Marlow's task deleted on the gateway while it shows: the phone goes back to Pip's chat,
      // the card still open.
      await gatewayCall("sessions.delete", { key: there.key, deleteTranscript: true });
      await steps("messaged-gone", [
        waitFor(card, 60_000),
        see({ id: "messaged-reply" }),
        notSee({ id: "messaged-toggle", text: "Message from Pip: .*" }),
      ]);
      await shoot("messaged-gone");
      await steps("messaged-home", [
        tap({ id: "back" }),
        waitFor({ id: "bot-tasks-pip" }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    } finally {
      for (const each of [key, there.key])
        await gatewayCall("sessions.delete", { key: each, deleteTranscript: true }).catch(() => {});
    }
  });

  it(
    "on the engine: F-125 F-440: on iPhone, another bot's message shows in the task it started as Message from that bot, never as yours, opens to the message and collapses in place, and touch and hold copies it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const names = ["Dunnock", "Plover"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const [dunnock, plover] = await engineBots(url, credential, names);
      // Dunnock's agent messages Plover with the engine's `message_bot`, which starts Plover's task.
      const sent = await engineMessagedBot(url, credential, dunnock!, "Plover");
      // The engine's record: the message is Dunnock's, from the task whose turn sent it, and not
      // the person's.
      expect(sent.received).toEqual([
        { text: ENGINE_PASSED, senderId: dunnock, fromTask: sent.key, sender: "bot" },
      ]);
      const [first, second] = ENGINE_PASSED.split("\n") as [string, string];
      const task = { id: `task-${lit(sent.there)}` };
      // Its run here has ended: the state the row says after the first line.
      const card = {
        id: "messaged-toggle",
        text: lit(`Message from Dunnock: ${first} Completed.`),
      };
      const body = { id: "messaged-body" };
      const sentText = { id: "messaged-sent", text: `(?s)${lit(first)}.*${lit(second)}` };
      const who = { id: "messaged-who", text: "Message from.*Dunnock" };
      const open = (largest = false): Step[] => [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${plover}` }, 60_000),
        ...openBotTasks(plover!),
        waitFor(task, 60_000),
        tap(task),
        waitFor({ id: "transcript" }, 60_000),
        // At the largest size the chat opens on its first lines, with the row below them, and the
        // whole row is taller than the room under the header: from the chat's end, its sender's
        // line is scrolled to.
        ...(largest
          ? [
              { tapOn: { id: "jump-to-latest", optional: true } },
              waitGone({ id: "jump-to-latest" }, 20_000),
              scrollTo(who, "UP", TRANSCRIPT_SCROLL_MS),
              // A slow, short drag up, so "Jump to latest" doesn't cover the sender's name.
              { swipe: { start: "50%,60%", end: "50%,40%", duration: 1_000 } },
              still,
              see(who),
            ]
          : [waitFor(card, 60_000)]),
        still,
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-message-from", [
          ...open(),
          see(who),
          see({ id: "messaged-first", text: lit(first) }),
          notSee(body),
          // The chat is showing: the bot's reply to the message is there, and the message is no
          // bubble of the person's.
          see(lit(ENGINE_REPLY)),
          notSee({ id: "turn-user" }),
          notSee({ text: `(?s).*${lit(second)}.*` }),
        ]);
        const closed = await layout();
        const box = (shown: Awaited<ReturnType<typeof layout>>) => {
          const found = shown.get(card.id)?.[0];
          expect(found, card.id).toBeDefined();
          return found!;
        };
        await shoot("engine-message-from", "dark");
        // F-440: a placeholder, read back first, makes a Copy that did nothing fail the check.
        setPasteboard("engine-message-from-hold", "Clawtrate engine check: before Copy message");
        await steps("engine-message-from-hold", [
          { longPressOn: card },
          waitFor("Copy message", 10_000),
          see("Copy raw"),
          tap("Copy message"),
          waitGone("Copy message", 10_000),
        ]);
        expect(pasteboard()).toBe(ENGINE_PASSED);
        await steps("engine-message-from-open", [
          tap(card),
          waitFor(body, 10_000),
          see(sentText),
          see({ id: "messaged-note", text: lit("This run has finished.") }),
          still,
        ]);
        await shoot("engine-message-from-open", "dark");
        await steps("engine-message-from-reclose", [
          tap(card),
          waitGone(body, 10_000),
          notSee(sentText),
          see(card),
          still,
        ]);
        expect(box(await layout())).toEqual(box(closed));
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-message-from-ax5", [...open(true), notSee({ id: "turn-user" })]);
        await shoot("engine-message-from-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-119 F-121 F-122 F-124 F-440: on iPhone, a Messaged card says the conversation is in the recipient's task and collapses in place; touch and hold copies its Raw, Open in goes to the task the message started, and Back from that task or its deletion returns to the open card",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const names = ["Bunting", "Tern"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const [bunting] = await engineBots(url, credential, names);
      // Bunting's agent messages Tern with the engine's `message_bot`, which starts Tern's task.
      const sent = await engineMessagedBot(url, credential, bunting!, "Tern");
      // The engine's record: Bunting's call started exactly the task Tern's message is in, and
      // that message is Bunting's, from the task whose turn made the call.
      expect(sent.opens).toEqual([sent.there]);
      expect(sent.received).toEqual([
        { text: ENGINE_PASSED, senderId: bunting, fromTask: sent.key, sender: "bot" },
      ]);
      const [first] = ENGINE_PASSED.split("\n") as [string];
      // The engine keeps no message text or reply on the call: the card says Sent, and nothing more.
      const card = { id: "messaged-toggle", text: lit("Messaged Tern. Sent.") };
      const body = { id: "messaged-body" };
      const line = { id: "messaged-note", text: lit("The conversation is in Tern's task.") };
      const openIn = { id: "messaged-open", text: lit("Open this message in Tern's task") };
      const openButton = /^Open this message in Tern's task$/;
      const received = {
        id: "messaged-toggle",
        text: lit(`Message from Bunting: ${first} Completed.`),
      };
      const toCard: Step[] = [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bunting}` }, 60_000),
        ...openBotTasks(bunting!),
        waitFor({ id: `task-${lit(sent.key)}` }, 60_000),
        tap({ id: `task-${lit(sent.key)}` }),
        waitFor({ id: "transcript" }, 60_000),
        ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "run-line", text: ".*actions?.*" }),
        // Maestro counts a row behind the composer in view, and at the largest size the card can
        // stop there: from the chat's end it comes in from above, to the middle.
        { tapOn: { id: "jump-to-latest", optional: true } },
        waitGone({ id: "jump-to-latest" }, 20_000),
        {
          scrollUntilVisible: {
            element: card,
            direction: "UP",
            timeout: TRANSCRIPT_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
      ];
      const box = (shown: Awaited<ReturnType<typeof layout>>, id: string) => {
        const found = shown.get(id)?.[0];
        expect(found, id).toBeDefined();
        return found!;
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-messaged-card", [
          ...toCard,
          see({ id: "messaged-who", text: "Messaged.*Tern" }),
          notSee(body),
        ]);
        const closed = await layout();
        await shoot("engine-messaged-closed", "dark");
        // F-440: the engine kept no message text, so touch and hold offers Copy raw alone. A
        // placeholder, read back first, makes a Copy that did nothing fail the check.
        setPasteboard("engine-messaged-hold", "Clawtrate engine check: before Copy raw");
        await steps("engine-messaged-hold", [
          { longPressOn: card },
          waitFor("Copy raw", 10_000),
          notSee("Copy message"),
          tap("Copy raw"),
          waitGone("Copy raw", 10_000),
        ]);
        const raw = pasteboard();
        expect(raw).toContain("clawtrate: message_bot");
        expect(raw).toContain(`Recipient task: ${sent.there}`);
        await steps("engine-messaged-open", [
          tap(card),
          waitFor(body, 10_000),
          see(line),
          see(openIn),
          notSee({ id: "messaged-sent" }),
          notSee(lit("This call's record has no message text.")),
          still,
        ]);
        await shoot("engine-messaged-open", "dark");
        expect(box(await layout(), card.id)).toEqual(box(closed, card.id));
        // No scroll or navigation between these taps: the card closes back to where it was.
        await steps("engine-messaged-reclose", [
          tap(card),
          waitGone(body, 10_000),
          notSee(line),
          see(card),
          still,
        ]);
        const reclosed = await layout();
        for (const id of ["turn-user", card.id]) expect(box(reclosed, id)).toEqual(box(closed, id));
        // The opened card at the largest text size, for the desk, then back at the default size.
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        // Taller than the screen: its top as it opens, then its foot.
        await steps("engine-messaged-ax5-top", [
          ...toCard,
          tap(card),
          waitFor(body, 10_000),
          still,
        ]);
        await shoot("engine-messaged-open-ax5-top", "dark");
        await steps("engine-messaged-ax5", [
          // The opened card is taller than the room between the header and the composer, and
          // Maestro counts what is behind the composer in view: from the chat's end, below the
          // run's details, Open in is brought to the middle, its line above it.
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitGone({ id: "jump-to-latest" }, 20_000),
          {
            scrollUntilVisible: {
              element: openIn,
              direction: "UP",
              timeout: TRANSCRIPT_SCROLL_MS,
              centerElement: true,
            },
          },
          still,
          see(line),
          see(openIn),
        ]);
        await shoot("engine-messaged-open-ax5", "dark");
        textSize("large");
        launch({ engine: true });
        await steps("engine-messaged-again", toCard);
        await steps("engine-messaged-recipient-scroll", [
          tap(card),
          waitFor(line, 10_000),
          ...scrollToChat(openIn, "DOWN"),
        ]);
        // Open in is found where it is now, once the card is open.
        await steps("engine-messaged-recipient", [
          await transcriptLinkTap(openButton),
          // Tern's task the message started, at its Message from Bunting row.
          waitFor(received, 60_000),
          still,
        ]);
        await shoot("engine-messaged-recipient", "dark");
        await steps("engine-messaged-back", [
          tap({ id: "back" }),
          // Bunting's task, the card still open.
          waitFor(line, 20_000),
          see(card),
          ...scrollToChat(openIn, "DOWN"),
        ]);
        await shoot("engine-messaged-back", "dark");
        await steps("engine-messaged-recipient-again", [
          await transcriptLinkTap(openButton),
          waitFor(received, 60_000),
          still,
        ]);
        // Tern's task deleted on the engine while it shows: the phone goes back to Bunting's task,
        // the card still open, saying only that the task isn't listed here: no line that points to
        // it and no Open in.
        await engineCommand(url, credential, "task.delete", { taskId: sent.there });
        await steps("engine-messaged-gone", [
          waitFor({ id: "messaged-not-listed" }, 60_000),
          see(card),
          notSee(received),
          notSee(line),
          notSee(openIn),
          notSee({ id: "messaged-open" }),
        ]);
        await shoot("engine-messaged-gone", "dark");
        // The same at the largest text size, in place: a relaunch folds the task again, and the
        // fold draws no Messaged card for a task no longer listed (#2473).
        const notListed = { id: "messaged-not-listed" };
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-messaged-gone-ax5", [
          still,
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitGone({ id: "jump-to-latest" }, 20_000),
          {
            scrollUntilVisible: {
              element: notListed,
              direction: "UP",
              timeout: TRANSCRIPT_SCROLL_MS,
              centerElement: true,
            },
          },
          still,
          notSee(line),
          notSee({ id: "messaged-open" }),
        ]);
        await shoot("engine-messaged-gone-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  const dismissKeyboard = {
    swipe: { from: { id: "transcript" }, direction: "UP", duration: 400 },
  };

  it(
    "on the engine: F-675: try sample bots, send one message offline and return to the welcome screen",
    { tags: ["engine"] },
    async () => {
      const entry = { id: "try-sample-bots", text: "Try sample bots" };
      const hint = lit(SETUP_CODE_WORDS.sampleNote);
      const sent = "Could you check the fan?";
      const errandSent = "Add the post office.";
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const take = async (name: string, both = false) => {
        if (!pictures) return;
        try {
          for (const appearance of both ? (["dark", "light"] as const) : (["dark"] as const)) {
            if (canUnfold) await duoPosture("folded");
            if (both) {
              simctlOnce(["ui", env.device, "appearance", appearance]);
              await pause(1200);
            }
            await shoot(`sample-${name}-${duo ? "folded" : "iphone"}`, appearance);
            if (!canUnfold) continue;
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              await pause(1200);
              await shoot(`sample-${name}-${posture}`, appearance);
            }
          }
        } finally {
          if (canUnfold) await duoPosture("folded");
          if (both) simctlOnce(["ui", env.device, "appearance", "dark"]);
        }
      };
      try {
        if (canUnfold) await duoPosture("folded");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
        quit();
        // No engine session is saved, so the app opens on the welcome and dials nothing.
        launch({ fresh: true, engine: "joined", args: [`-${SAMPLE_ROW_PROOF_ARG}`, "1"] });
        await steps("sample-welcome", [waitFor({ id: "welcome" }), see(entry), see(hint)]);
        await take("welcome");
        if (pictures && !duo) {
          textSize("accessibility-extra-extra-extra-large");
          await steps("sample-welcome-ax5", [still, scrollTo({ text: hint }, "DOWN"), see(entry)]);
          await shoot("sample-welcome-iphone-ax5", "dark");
          textSize("large");
        }
        await steps("sample-home", [
          tap(entry),
          waitFor({ id: "home" }),
          see(lit("Sample bots. Nothing here is real.")),
          see({ id: "leave-sample-bots", text: "Connect to your computer" }),
          see({ id: "bot-otto" }),
          see({ id: "bot-marlow" }),
          see({ id: "bot-pip" }),
          see({ id: "bot-otto", text: "Otto, .*Home server maintenance and backups, 10:27.PM" }),
          notSee(lit(CONVERSATION_WORDS.noChat)),
          notSee({ id: "new-bot-open" }),
        ]);
        await take("home", true);
        await steps("sample-send", [
          tap({ id: "bot-otto" }),
          waitFor({ id: "composer-field" }),
          typeInto("composer-field", sent),
          // Dragging the transcript also closes the system's text editing menu.
          dismissKeyboard,
          still,
          tap({ id: "send" }),
          waitGone({ id: "send" }),
          dismissKeyboard,
          still,
          waitFor(lit(SAMPLE_REPLY)),
          see(lit(sent)),
        ]);
        // Maestro can report the same text on both the bubble and its child.
        // The chat started with one bot bubble and a send should add just one.
        expect((await layout()).get("turn-bot")).toHaveLength(2);
        await take("chat");
        if (pictures && !duo) {
          textSize("accessibility-extra-extra-extra-large");
          // The reply is taller than the screen at this size: the chat opens on its end.
          await steps("sample-chat-ax5", [still]);
          await shoot("sample-chat-iphone-ax5", "dark");
          textSize("large");
          await steps("sample-chat-large", [still]);
        }
        await steps("sample-task-send", [
          tap({ id: "back", text: "Back to bots" }),
          waitFor({ id: "home" }),
          ...openBotTasks("pip"),
          waitFor({ id: "bot-tasks-pip" }),
          tap({ id: "task-agent:pip:sample-\\d+-errands" }),
          waitFor({ id: "composer-field" }),
          typeInto("composer-field", errandSent),
          dismissKeyboard,
          still,
          tap({ id: "send" }),
          waitGone({ id: "send" }),
          dismissKeyboard,
          still,
          waitFor(lit(SAMPLE_REPLY)),
          see(lit(errandSent)),
          tap({ id: "back", text: "Back to Pip's tasks" }),
          waitFor({ id: "bot-tasks-pip" }),
        ]);
        const pipTasks = await layout();
        const errandRow = [...pipTasks.entries()].find(([id]) =>
          /^task-agent:pip:sample-\d+-errands$/.test(id),
        )?.[1][0];
        const picnicRow = [...pipTasks.entries()].find(([id]) =>
          /^task-agent:pip:sample-\d+-picnic$/.test(id),
        )?.[1][0];
        expect(errandRow).toBeDefined();
        expect(picnicRow).toBeDefined();
        expect(errandRow!.y1).toBeLessThan(picnicRow!.y1);
        await take("tasks-after-send");
        await steps("sample-home-after-send", [
          ...backToBots(),
          waitFor({ id: "home" }),
          see({ id: "recent-preview-agent:pip:sample-\\d+-errands", text: lit(SAMPLE_REPLY) }),
          see({ id: "recent-preview-agent:otto:sample-\\d+-main", text: lit(SAMPLE_REPLY) }),
        ]);
        const homeAfter = await layout();
        expect(homeAfter.get("bot-pip")?.[0]?.y1).toBeLessThan(homeAfter.get("bot-otto")![0]!.y1);
        expect(homeAfter.get("bot-otto")?.[0]?.y1).toBeLessThan(
          homeAfter.get("bot-marlow")![0]!.y1,
        );
        await take("home-after-send", true);
        await steps("sample-settings", [
          ...openSettings,
          see({ id: "gateway-details-open", text: "Sample bots" }),
          see({ id: "settings-leave-sample-bots", text: "Connect to your computer" }),
          notSee({ id: "disconnect" }),
        ]);
        await take("settings");
        // As on the engine, Usage reads only the limits, which the sample doesn't have.
        await steps("sample-usage", [
          tap({ id: "usage-open" }),
          waitFor(lit("No limits reported on your machine.")),
          notSee(lit("This gateway doesn't report usage.")),
        ]);
        launch({ engine: "joined" });
        await steps("sample-relaunch-and-leave", [
          waitFor(entry),
          notSee({ id: "home" }),
          notSee({ id: "connect-gateways" }),
          tap(entry),
          waitFor({ id: "home" }),
          tap({ id: "bot-otto" }),
          waitFor({ id: "composer-field" }),
          notSee(lit(sent)),
          notSee(lit(SAMPLE_REPLY)),
          tap({ id: "back", text: "Back to bots" }),
          waitFor({ id: "home" }),
          tap({ id: "leave-sample-bots" }),
          waitFor(entry),
          notSee({ id: "connect-gateways" }),
        ]);
        expect(containerHits([sent, errandSent])).toEqual([0, 0]);
      } finally {
        textSize("large");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-684: iPhone first-run choices and empty panes make it clear what to do next",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const phone = duo ? "folded" : "iphone";
      const take = async (name: string, check?: (posture: "upright" | "wide") => Promise<void>) => {
        if (pictures) await shoot(`${name}-${phone}`, "dark");
        if (!canUnfold || (!pictures && !check)) return;
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(1200);
            if (pictures) await shoot(`${name}-${posture}`, "dark");
            await check?.(posture);
          }
        } finally {
          await duoPosture("folded");
        }
      };
      const open = async (name: string, flow: Step[], check?: Parameters<typeof take>[1]) => {
        await steps(`first-run-${name}`, flow);
        await take(name, check);
      };
      const centerSettings =
        (...labels: RegExp[]) =>
        async (posture: "upright" | "wide") => {
          if (posture !== "wide" || !duoTouchTool) return;
          const { screen, entries } = await waitForDuoLabels(...labels);
          const start = Math.min(...entries.map(({ frame }) => frame.x));
          const end = Math.max(...entries.map(({ frame }) => frame.x + frame.width));
          expect(Math.abs(start + end - screen.width)).toBeLessThanOrEqual(2);
        };
      const alignSettingsHeader = (row: RegExp) => async () => {
        if (!duoTouchTool) return;
        const {
          entries: [title, close, card],
        } = await waitForDuoLabels(/^Settings$/, /^Close$/, row);
        expect(Math.abs(title!.frame.x - card!.frame.x)).toBeLessThanOrEqual(2);
        expect(
          Math.abs(close!.frame.x + close!.frame.width - card!.frame.x - card!.frame.width),
        ).toBeLessThanOrEqual(2);
      };
      const welcome = { id: "welcome" };
      const footer = { id: "connect-foot", text: "^Clawtrate [^ ]+$" };
      const [linnet] = await engineBots(engine.url, engine.credential, ["Linnet"]);
      const title =
        "Check the spare batteries and label every cable before packing the field notebook";
      const key = await engineTask(
        engine.url,
        engine.credential,
        linnet!,
        "Did the backup finish?",
        title,
      );
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(engine.url, engine.credential)));
      try {
        launch({ fresh: true, engine: "joined" });
        if (canUnfold) await duoPosture("folded");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
        await open("welcome", [
          waitFor(welcome, 120_000),
          see(footer),
          see({ id: "try-sample-bots" }),
        ]);
        await open("sample-home", [
          tap({ id: "try-sample-bots" }),
          waitFor({ id: "home" }),
          see(lit("Sample bots. Nothing here is real.")),
        ]);
        if (pictures) {
          try {
            if (canUnfold) await duoPosture("upright");
            simctlOnce(["ui", env.device, "appearance", "light"]);
            await pause(1200);
            await shoot(`home-${canUnfold ? "upright" : phone}`, "light");
          } finally {
            simctlOnce(["ui", env.device, "appearance", "dark"]);
            if (canUnfold) await duoPosture("folded");
          }
        }
        await open(
          "settings-sample",
          [
            ...openSettings,
            see({ id: "gateway-details-open", text: "Sample bots" }),
            see({ id: "settings-leave-sample-bots", text: "Connect to your computer" }),
          ],
          async (posture) => {
            await centerSettings(/^Connect to your computer$/)(posture);
            await alignSettingsHeader(/^Sample bots$/)();
          },
        );
        await open("paste-code", [
          tap({ id: "settings-leave-sample-bots" }),
          waitFor(welcome),
          tap({ id: "paste-setup-code" }),
          waitFor({ id: "setup-code-field" }),
          see({ id: "setup-code-back", text: "Back" }),
        ]);

        // Joined from the paste page, with a code made just now: a code lasts five minutes.
        const link = await engineLink(engine.url, engine.credential);
        await withSetupCode("first-run-join", link, () =>
          steps("first-run-join", [
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
          ]),
        );
        await open(
          "home-idle",
          [waitFor({ id: "home" }, 120_000), waitFor({ id: `bot-${linnet}` }, 60_000)],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(idleChat);
          },
        );
        await open("search", [
          tap({ id: "search-button" }),
          waitFor({ id: "search-field" }),
          see(lit("Search bots, tasks, links and messages.")),
        ]);
        // The machine's state beside its name; its one action, Forget, is on its own page.
        const machine = new RegExp(`^${lit(MACHINE_WORDS.machines)}`);
        await open(
          "settings",
          [
            tap({ id: "search-cancel" }),
            ...openSettings,
            see({
              id: "settings-machine-line",
              text: lit(MACHINE_WORDS.line(ENGINE_COMPUTER, true)),
            }),
            notSee({ id: "disconnect" }),
            notSee({ id: "forget" }),
          ],
          alignSettingsHeader(machine),
        );

        const taskTitle = new RegExp(`^${lit(title)}`);
        await open(
          "bot-tasks",
          [
            tap({ id: "settings-close" }),
            waitFor({ id: "home" }, 20_000),
            ...openBotTasks(linnet!),
            waitFor({ id: "task-time-" + lit(key) }),
          ],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(taskTitle, emptyChat);
          },
        );
        await open(
          "new-task",
          [
            // Folding returns to the bot's main chat, with its tasks kept on the inner display.
            ...(canUnfold ? chatTasks() : []),
            tap({ id: "new-task-button" }),
            waitFor({ id: "new-task" }),
          ],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(taskTitle);
          },
        );
        await open("routines", [
          tap({ id: "back" }),
          waitFor({ id: `bot-tasks-${linnet}` }),
          tap({ id: "bot-routines" }),
          waitFor({ id: "routines-screen" }),
          // The engine lists routines: this bot has none yet.
          waitFor(lit("No routines yet"), 30_000),
          see(
            lit(
              "A routine runs one of your bots on a schedule: a morning summary, a weekly check.",
            ),
          ),
        ]);
      } finally {
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-081: on iPhone, your message in an idle chat shows at once, with Sending in the status line before the engine answers, then Thinking in its place, and the engine keeps it once, at both text sizes",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Orache"]));
      // Orache's turns say nothing for two minutes: its run shows Thinking.
      const [orache] = await engineBots(url, credential, ["Orache"], ENGINE_PONDERER);
      const key = await engineNewTask(url, credential, orache!, "Seed order");
      const pictures = await shoot();
      onTestFinished(() => {
        link.release();
        textSize("large");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      launchThrough();
      await steps("sending-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${orache}` }, 60_000),
        ...openBotTasks(orache!),
        waitFor({ id: `task-${lit(key)}` }, 30_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 60_000),
      ]);
      const sent: string[] = [];
      for (const [size, text] of [
        ["large", "Order the seeds"],
        ["accessibility-extra-extra-extra-large", "Order the bulbs"],
      ] as const) {
        textSize(size);
        await steps(`sending-typed-${size}`, [
          typeInto("composer-field", text),
          waitFor({ id: "send" }),
        ]);
        // Nothing the engine sends reaches the app until let go: its answer, its events, its run.
        link.hold();
        await steps(`sending-${size}`, [
          tap({ id: "send" }),
          waitFor({ id: "outgoing-waiting", text: `${lit(text)}, Sending` }, 30_000),
          // Once, by what the app knows: "Sending", nothing of the bot.
          see({ id: "running", text: "Sending" }),
          see({ id: "running-text", text: "Sending" }),
        ]);
        await shoot(`sending-${size}`, "dark");
        link.release();
        await steps(`sending-thinking-${size}`, [
          waitFor({ id: "running", text: "Orache, thinking\\." }, 60_000),
          see({ id: "running-text", text: "Thinking" }),
          notSee({ id: "outgoing-waiting" }),
        ]);
        await shoot(`sending-thinking-${size}`, "dark");
        await steps(`sending-answered-${size}`, [waitGone({ id: "running" }, 240_000)]);
        // The engine's own record holds each message once.
        sent.push(text);
        const persons = (await engineMessages(url, credential, key)).filter(
          (message) => message.role === "person",
        );
        expect(persons.map((message) => message.text)).toEqual(sent);
      }
    },
  );

  it(
    "on the engine: F-685: iPhone values share a line when they fit and wrap under their names",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      if (canUnfold && pictures && duoTouchTool) onTestFinished(stopDuoTouch);
      const largest = "accessibility-extra-extra-extra-large";
      const take = async (
        name: string,
        anchor: Selector,
        atLargest?: { check?: () => Promise<void>; reveal?: () => Promise<void> },
      ) => {
        await shoot(`${name}-${duo ? "folded" : "iphone"}`, "dark");
        if (canUnfold && pictures) {
          try {
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              if (name === "bot-profile" && duoTouchTool) scrollDuoUntilVisible("Effort", "DOWN");
              await pause(900);
              await shoot(`${name}-${posture}`, "dark");
            }
          } finally {
            await duoPosture("folded");
          }
        }
        if (duo || (!pictures && !atLargest?.check)) return;
        textSize(largest);
        try {
          if (atLargest?.reveal) await atLargest.reveal();
          else
            await steps(`value-${name}-ax5`, [scrollTo(anchor, "DOWN", SETTINGS_SCROLL_MS), still]);
          await atLargest?.check?.();
          await shoot(`${name}-iphone-ax5`, "dark");
        } finally {
          textSize("large");
        }
      };

      // A bot whose task's turn asks a question and waits for it.
      const [mallow] = await engineBots(engine.url, engine.credential, ["Mallow"], ENGINE_ASKER);
      const title = "Route question";
      const key = await engineTask(
        engine.url,
        engine.credential,
        mallow!,
        "Plan Saturday's walk",
        title,
      );
      onTestFinished(() => engineSkipQuestions(engine.url, engine.credential, key));
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(engine.url, engine.credential)));

      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        // Joined by a code, as a person's phone is: the machine's page shows what it joined.
        launch({ fresh: true, engine: "joined" });
        const link = await engineLink(engine.url, engine.credential);
        await withSetupCode("value-join", link, () =>
          steps("value-join", [
            waitFor({ id: "welcome" }, 120_000),
            scrollTo({ id: "paste-setup-code" }, "DOWN"),
            tap({ id: "paste-setup-code" }),
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
          ]),
        );
        const name = { id: "new-bot-name" };
        await steps("value-new-bot", [
          waitFor({ id: "new-bot-open" }, 120_000),
          tap({ id: "new-bot-open" }),
          waitFor(name),
          { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
          still,
        ]);
        await take("new-bot", name, {
          reveal: async () => {
            await steps("value-new-bot-ax5", [
              tap({ id: "new-bot-close" }),
              waitFor({ id: "home" }),
              tap({ id: "new-bot-open" }),
              waitFor(name),
              still,
            ]);
          },
        });
        const machine = { id: "machine-open", text: `.*${lit(ENGINE_COMPUTER)}.*` };
        await steps("value-machines", [
          tap({ id: "new-bot-close" }),
          waitFor({ id: "home" }),
          ...openSettings,
          tap({ id: "gateway-details-open" }),
          waitFor(machine, 20_000),
        ]);
        await take("machines", machine);
        await steps("value-machine", [
          tap({ id: "machine-open" }),
          waitFor({ id: "gateway-details" }, 20_000),
          waitFor({ id: "gateway-state-text", text: "Connected" }),
        ]);
        const version = { id: "gateway-version" };
        await steps("value-gateway-version", [
          scrollTo(version, "DOWN", SETTINGS_SCROLL_MS),
          still,
        ]);
        const boxes = await layout();
        const addressRow = boxes.get("gateway-address-row")![0]!;
        const label = boxes.get("gateway-address-label")![0]!;
        const value = boxes.get("gateway-address")![0]!;
        expect(value.y1).toBeLessThan(label.y2);
        expect(value.x1).toBeGreaterThan(addressRow.x1 + 16);
        expect(Math.abs(addressRow.x2 - 16 - value.x2)).toBeLessThanOrEqual(2);
        await take("settings-machine", version, {
          check: async () => {
            const at = await layout();
            const software = at.get("gateway-version-label")![0]!;
            const reported = at.get("gateway-version")![0]!;
            expect(reported.y1).toBeGreaterThanOrEqual(software.y2 - 1);
            expect(Math.abs(reported.x1 - software.x1)).toBeLessThanOrEqual(2);
          },
        });

        await steps("value-open-tasks", [
          tap({ id: "gateway-details-back" }),
          waitFor({ id: "machines" }),
          tap({ id: "gateways-back" }),
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }),
          ...openBotTasks(mallow!),
          waitFor({ id: `bot-tasks-${mallow}` }),
        ]);
        const task = {
          id: `task-${lit(key)}`,
          text: lit(`${title}, needs you`) + ROW_TIME,
        };
        // The asker's turn waits on its question: the row says so.
        await steps("value-waiting", [waitFor(task, 300_000)]);
        await take("question-waiting-task", task);

        const model = { id: "task-model-row" };
        await steps("value-task-details", [
          ...tapUntilShown(task, { id: "transcript" }, "Open the waiting task"),
          ...chatAction("Task details"),
          waitFor(model),
        ]);
        await take("task-info", model, {
          reveal: async () => {
            await steps("value-task-info-ax5", [
              still,
              {
                scrollUntilVisible: {
                  element: model,
                  direction: "DOWN",
                  timeout: LARGEST_TEXT_SCROLL_MS,
                  centerElement: true,
                },
              },
              still,
            ]);
          },
        });
        const effort = { id: "profile-effort-value" };
        await steps("value-bot-profile", [
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "title-pill", text: "Mallow" }),
          tap({ id: "title-pill", text: "Mallow" }),
          waitFor({ id: "bot-profile" }),
          {
            scrollUntilVisible: {
              element: effort,
              direction: "DOWN",
              timeout: SETTINGS_SCROLL_MS,
              centerElement: true,
            },
          },
          still,
        ]);
        await take("bot-profile", effort);
      } finally {
        textSize("large");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-686: iPhone bot actions center and the Duo lists fill their pane",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const canReadInner = canUnfold && duoTouchTool;
      if (canReadInner) onTestFinished(stopDuoTouch);
      const home = { id: "home" };
      const [clary] = await engineBots(engine.url, engine.credential, ["Clary"]);
      const tasks = { id: `bot-tasks-${clary}` };
      const newTask = { id: "new-task-button" };
      const routines = { id: "bot-routines" };
      const title =
        "Check the spare batteries and label every cable before packing the field notebook";
      const key = await engineTask(
        engine.url,
        engine.credential,
        clary!,
        "Are the spare batteries ready?",
        title,
      );

      let divider: number;
      const checkWide = async (row: RegExp, home: boolean) => {
        const { screen, entries } = await waitForDuoLabels(row, home ? idleChat : emptyChat);
        const listRow = entries[0]!.frame;
        // Measure on Home, before the chat reserves space for the system bar.
        if (home) {
          const prompt = entries[1]!.frame;
          divider = 2 * prompt.x + prompt.width - screen.width;
        }
        const gutter = divider - (listRow.x + listRow.width);
        expect(gutter).toBeGreaterThanOrEqual(0);
        expect(gutter).toBeLessThanOrEqual(12);
      };
      const take = async (name: string, row: RegExp, checkUpright?: () => Promise<void>) => {
        if (pictures) await shoot(`${name}-${duo ? "folded" : "iphone"}`, "dark");
        if (!canUnfold || (!pictures && !canReadInner)) return;
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(1200);
            if (pictures) await shoot(`${name}-${posture}`, "dark");
            if (canReadInner && posture === "upright") await checkUpright?.();
            if (canReadInner && posture === "wide") await checkWide(row, name === "home-idle");
          }
        } finally {
          await duoPosture("folded");
        }
      };

      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("lists-home", [
          waitFor(home, 120_000),
          waitFor({ id: `bot-${clary}` }, 60_000),
          still,
        ]);
        await take("home-idle", /^Clary(?:,|$)/);
        await steps("lists-bot-tasks", [
          ...openBotTasks(clary!),
          waitFor(tasks),
          waitFor({ id: `task-${lit(key)}` }),
          still,
        ]);
        await take("bot-tasks", new RegExp(`^${lit(title)}`), async () => {
          const { entries } = await waitForDuoLabels(/^New task$/, /^Routines$/, /^Clary$/);
          const first = entries[0]!.frame;
          const second = entries[1]!.frame;
          const header = entries[2]!.frame;
          expect(first.x + first.width).toBeLessThan(second.x);
          expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(2);
          expect(
            Math.abs(first.x + second.x + second.width - 2 * header.x - header.width),
          ).toBeLessThanOrEqual(2);
        });
        if (!duo) {
          const checkButtons = async (stacked: boolean) => {
            const boxes = await layout();
            const page = boxes.get(tasks.id)![0]!;
            const first = boxes.get(newTask.id)![0]!;
            const second = boxes.get(routines.id)![0]!;
            const center = page.x1 + page.x2;
            if (stacked) {
              expect(first.y2).toBeLessThan(second.y1);
              expect(Math.abs(first.x1 + first.x2 - center)).toBeLessThanOrEqual(2);
              expect(Math.abs(second.x1 + second.x2 - center)).toBeLessThanOrEqual(2);
            } else {
              expect(first.x2).toBeLessThan(second.x1);
              expect(Math.abs(first.y1 - second.y1)).toBeLessThanOrEqual(2);
              expect(Math.abs(first.x1 + second.x2 - center)).toBeLessThanOrEqual(2);
            }
          };
          await checkButtons(false);
          textSize("accessibility-extra-extra-extra-large");
          await steps("lists-bot-tasks-ax5", [waitFor(newTask), waitFor(routines), still]);
          await checkButtons(true);
          if (pictures) await shoot("bot-tasks-iphone-ax5", "dark");
        }
      } finally {
        if (!duo) textSize("large");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-687: iPhone sent files keep the file name and size together",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const [vetch] = await engineBots(engine.url, engine.credential, ["Vetch"], ENGINE_NOTER);
      const key = await engineTask(engine.url, engine.credential, vetch!, "Sent file");
      // A file sent from the owner's other client, under the message that carried it.
      await engineSendFiles(engine.url, engine.credential, key, "Here are the field notes.", [
        {
          name: "field-notes.md",
          type: "text/markdown",
          bytes: Buffer.from("# Field notes\n\nThe east bed floods after rain.\n"),
        },
      ]);

      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        const fileRow = {
          id: "sent-file",
          text: `${lit("field-notes.md")}, [\\d.]+ (?:B|KB|MB)`,
        };
        await steps("value-sent-file", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${vetch}` }, 60_000),
          ...openBotTasks(vetch!),
          ...tapUntilShown(
            { id: `task-${lit(key)}` },
            { id: "transcript" },
            "Open the sent file task",
          ),
          ...scrollToChat(fileRow, "DOWN", TRANSCRIPT_SCROLL_MS),
        ]);
        if (!pictures) return;
        await shoot(`chat-sent-file-${duo ? "folded" : "iphone"}`, "dark");
        if (canUnfold) {
          try {
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              await pause(900);
              await shoot(`chat-sent-file-${posture}`, "dark");
            }
          } finally {
            await duoPosture("folded");
          }
        }
        if (!duo) {
          textSize("accessibility-extra-extra-extra-large");
          const latest = { id: "jump-to-latest" };
          await steps("value-file-ax5", [
            still,
            { runFlow: { when: { visible: latest }, commands: [tap(latest), still] } },
            ...scrollToChat(fileRow, "UP", LARGEST_TEXT_SCROLL_MS),
          ]);
          // The name and size sit together in the file's row.
          // Bring its top below the pinned chat header before taking the picture.
          await until(
            "the sent file row below the chat header",
            async () => {
              const boxes = await layout();
              const card = boxes.get(fileRow.id)?.[0];
              const chat = boxes.get("transcript")?.[0];
              const header =
                boxes.get("chat-header-overlay")?.[0] ?? boxes.get("chat-header-compact")?.[0];
              if (!card || !chat || !header) return false;
              const top = Math.max(chat.y1, header.y2 + CHAT_HEADER_FADE);
              const shift = top + 12 - card.y1;
              if (Math.abs(shift) <= 16) return true;
              const x = Math.round((chat.x1 + chat.x2) / 2);
              const room = chat.y2 - top;
              const travel = Math.sign(shift) * Math.min(Math.abs(shift) * 0.75, room / 2);
              const center = (top + chat.y2) / 2;
              await steps("value-file-ax5-row", [
                {
                  swipe: {
                    start: `${x},${Math.round(center - travel / 2)}`,
                    end: `${x},${Math.round(center + travel / 2)}`,
                    duration: 1000,
                  },
                },
                still,
              ]);
              return false;
            },
            // It takes four swipes or so. Each took about 20 s here and 90 s on a hosted runner,
            // where three minutes ran out after two.
            4 * LARGEST_TEXT_SCROLL_MS,
          );
          await shoot("chat-sent-file-iphone-ax5", "dark");
        }
      } finally {
        if (pictures && !duo) textSize("large");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-678: iPhone frames center search and keep scroll bodies clear of the status items",
    // Every framed screen in turn, and on the Duo each posture, share this deadline.
    { tags: ["engine"], timeout: 90 * 60_000 },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const take = async (name: string) => {
        if (!pictures) return;
        await shoot(`frame-${name}-${duo ? "folded" : "iphone"}`, "dark");
        if (!canUnfold) return;
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(1200);
            await shoot(`frame-${name}-${posture}`, "dark");
          }
        } finally {
          await duoPosture("folded");
        }
      };
      const open = async (name: string, flow: Step[]) => {
        await steps(`frame-${name}`, flow);
        await take(name);
      };
      const viewport = async (
        id: string,
        frameId: string,
        contentId?: string,
        gutter = 0,
        protectsRail = false,
      ) => {
        const boxes = await layout();
        const body = boxes.get(id)?.[0];
        expect(body, id).toBeDefined();
        const frame = boxes.get(frameId)?.[0];
        expect(frame, frameId).toBeDefined();
        if (duo && protectsRail) {
          const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
          expect(body!.x1).toBeGreaterThanOrEqual(shape.safe.left - 2);
          expect(body!.x2).toBeLessThanOrEqual(shape.width - shape.safe.right + 2);
        } else {
          expect(Math.abs(body!.x1 + body!.x2 - frame!.x1 - frame!.x2)).toBeLessThanOrEqual(2);
          expect(body!.x1 - frame!.x1).toBeLessThanOrEqual(18);
        }
        if (duo && !protectsRail) {
          const recent = appLog(Math.ceil((Date.now() - started) / 1000) + 30, APP_LOG_TOTAL_MS);
          const window = [...recent.matchAll(/window (\d+x\d+) hinge=/g)].at(-1)?.[1];
          expect(window, "the window dimensions").toBeDefined();
          const boundary = new RegExp(
            `scroll header ${lit(id)} window=${window} top=[\\d.]+ bottom=([\\d.]+)`,
            "g",
          );
          const bottom = [...recent.matchAll(boundary)].at(-1);
          expect(bottom, `${id} reports the status boundary`).toBeDefined();
          expect(Number(bottom![1])).toBeGreaterThan(0);
          expect(body!.y1).toBeGreaterThanOrEqual(Number(bottom![1]) - 2);
        }
        if (contentId) {
          const content = boxes.get(contentId)?.[0];
          expect(content, contentId).toBeDefined();
          expect(Math.abs(content!.x1 - body!.x1 - gutter)).toBeLessThanOrEqual(2);
          expect(Math.abs(content!.x2 - body!.x2 + gutter)).toBeLessThanOrEqual(2);
        }
        return body!;
      };
      // A sheet's Cancel and its filled button share the top row, the button clear of the clock
      // and connection mark; on the folded Duo the title is whole on its own row under them.
      const sheetHeader = async (id: string, cancelId: string, actionId: string, title: RegExp) => {
        const boxes = await layout();
        const [cancel, action, heading] = [cancelId, actionId, `${id}-title`].map((each) => {
          const box = boxes.get(each)?.[0];
          expect(box, each).toBeDefined();
          return box!;
        });
        expect(Math.min(cancel!.y2, action!.y2)).toBeGreaterThan(Math.max(cancel!.y1, action!.y1));
        expect(heading!.text).toMatch(title);
        if (!duo) return;
        const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        const left = shape.bar === "left" ? shape.safe.left - 2 : 0;
        const right = shape.width - (shape.bar === "right" ? shape.safe.right : 0) + 2;
        expect(cancel!.x1).toBeGreaterThanOrEqual(left);
        expect(action!.x2).toBeLessThanOrEqual(right);
        expect(heading!.y1).toBeGreaterThanOrEqual(Math.max(cancel!.y2, action!.y2) - 2);
        expect(heading!.x1).toBeGreaterThanOrEqual(left);
        expect(heading!.x2).toBeLessThanOrEqual(right);
      };
      // A bot that answers "Noted: " and its message, with long instructions and one task.
      const [agrimony] = await engineBots(url, credential, ["Agrimony"], ENGINE_NOTER);
      const tasksPage = { id: `bot-tasks-${agrimony}` };
      const passage =
        "Before leaving the workshop, check the spare batteries, label the charger, and pack the field notebook with the equipment.";
      const content = Array.from({ length: 24 }, (_, i) => `${i + 1}. ${passage}`).join("\n\n");
      await engineInstruction(url, credential, agrimony!, "AGENTS.md", content);
      const taskName = "Screen frame check";
      const key = await engineTask(
        url,
        credential,
        agrimony!,
        // Short, so its reply is on screen when the task opens.
        "The backup finished at noon.",
        taskName,
      );
      const task = { id: `task-${lit(key)}` };
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(url, credential)));
      // An added subscription, which Providers can rename.
      const subscriptionHome = mkdtempSync(join(tmpdir(), "clawtrate-ios-frame-"));
      onTestFinished(() => rmSync(subscriptionHome, { recursive: true, force: true }));
      const {
        made: [subscription],
      } = await engineSubscription(url, credential, "Cold frame", subscriptionHome);
      onTestFinished(
        async () => void (await engineRemoveSubscription(url, credential, subscription!)),
      );
      try {
        launch({ fresh: true, engine: "joined" });
        const welcome = { id: "welcome" };
        await steps("frame-welcome", [waitFor(welcome, 120_000)]);
        if (
          canUnfold &&
          !displays().some((d) => d.id === 1 && d.active && d.on && d.rotation === "rot0")
        )
          await duoPosture("folded");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
        await take("welcome");
        await open("paste-code", [
          tap({ id: "paste-setup-code" }),
          waitFor({ id: "setup-code-field" }),
        ]);
        // Joined from the paste page with a code made just now: a code lasts five minutes.
        const link = await engineLink(url, credential);
        await withSetupCode("frame-join", link, () =>
          steps("frame-join", [
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
          ]),
        );
        await steps("frame-search", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${agrimony}` }, 60_000),
          tap({ id: "search-button" }),
          waitFor({ id: "search-field" }),
          { pressKey: "Enter" },
        ]);
        const boxes = await layout();
        const body = boxes.get("search-results")?.[0];
        const row = boxes.get("search-controls")?.[0];
        expect(body).toBeDefined();
        expect(row).toBeDefined();
        const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        expect(shape).toBeDefined();
        expect(Math.abs(body!.x1 + body!.x2 - shape.width)).toBeLessThanOrEqual(2);
        const rail = shape.bar === "none" ? 0 : shape.safe[shape.bar];
        if (rail > 0 && shape.bar === "right") {
          expect(Math.abs(row!.x1 - body!.x1)).toBeLessThanOrEqual(2);
          expect(row!.x2).toBeLessThanOrEqual(shape.width - rail + 2);
          expect(row!.x2).toBeLessThan(body!.x2);
        } else if (rail > 0 && shape.bar === "left") {
          expect(row!.x1).toBeGreaterThanOrEqual(rail - 2);
          expect(Math.abs(row!.x2 - body!.x2)).toBeLessThanOrEqual(2);
          expect(body!.x1).toBeLessThan(row!.x1);
        } else {
          expect(Math.abs(row!.x1 + row!.x2 - shape.width)).toBeLessThanOrEqual(2);
        }
        await take("search");

        // Also capture the other screens that use the frame when pictures were requested.
        if (pictures) {
          await open("machines", [
            tap({ id: "search-cancel" }),
            ...openSettings,
            tap({ id: "gateway-details-open" }),
            waitFor({ id: "machines" }),
          ]);
          await open("machine", [tap({ id: "machine-open" }), waitFor({ id: "gateway-details" })]);
          await steps("frame-return-home", [
            tap({ id: "gateway-details-back" }),
            waitFor({ id: "machines" }),
            tap({ id: "gateways-back" }),
            tap({ id: "settings-close" }),
            waitFor({ id: "home" }),
          ]);
          await open("new-bot", [tap({ id: "new-bot-open" }), waitFor({ id: "new-bot" })]);
          await steps("frame-close-new-bot", [tap({ id: "new-bot-close" })]);
        } else {
          await steps("frame-close-search", [
            tap({ id: "search-cancel" }),
            waitFor({ id: "home" }),
          ]);
        }
        const bot = { id: `bot-${agrimony}` };
        await steps("frame-duplicate", [
          waitFor(bot, 60_000),
          ...holdUntilShown(bot, "Duplicate…", "Hold Agrimony"),
          tap("Duplicate…"),
          waitFor({ id: "duplicate-name" }, 20_000),
        ]);
        await sheetHeader(
          "duplicate",
          "duplicate-cancel",
          "duplicate-send",
          /^Duplicate Agrimony$/,
        );
        await take("duplicate");
        await steps("frame-import", [
          tap({ id: "duplicate-cancel" }),
          waitGone({ id: "duplicate-name" }),
          tap({ id: "new-bot-open" }),
          waitFor({ id: "new-bot-import" }, 20_000),
          tap({ id: "new-bot-import" }),
          waitFor({ id: "import-choose" }, 20_000),
        ]);
        await sheetHeader("import", "import-cancel", "import-send", /^Import a bot$/);
        await take("import");
        await steps("frame-provider-rename", [
          tap({ id: "import-cancel" }),
          waitGone({ id: "import-choose" }),
          waitFor(bot, 20_000),
          ...openSettings,
          scrollTo({ id: "providers-open" }, "DOWN", SETTINGS_SCROLL_MS),
          tap({ id: "providers-open" }),
          waitFor({ id: "providers" }, 20_000),
          scrollTo({ id: `provider-rename-codex:${subscription}` }, "DOWN"),
          tap({ id: `provider-rename-codex:${subscription}` }),
          waitFor({ id: "provider-rename-field" }, 20_000),
        ]);
        await sheetHeader(
          "provider-rename",
          "provider-rename-cancel",
          "provider-rename-done",
          /Cold frame$/,
        );
        await take("provider-rename");
        await steps("frame-provider-rename-close", [
          tap({ id: "provider-rename-cancel" }),
          waitGone({ id: "provider-rename-field" }),
          tap({ id: "providers-back" }),
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }),
        ]);
        // The engine keeps no arrangement of the bots, so Home has no Sort and a bot no Move to…:
        // the order editor and the section sheet are a gateway's.
        await open("bot-tasks", [...openBotTasks(agrimony!), waitFor(tasksPage)]);
        await open("new-task", [tap({ id: "new-task-button" }), waitFor({ id: "new-task" })]);
        await open("bot-profile", [
          tap({ id: "back" }),
          waitFor(tasksPage),
          tap({ id: "bot-name" }),
          waitFor({ id: "bot-profile" }),
        ]);
        const instructions = { id: "profile-AGENTS.md" };
        await steps("frame-profile-detail", [
          scrollTo(instructions, "DOWN", SETTINGS_SCROLL_MS),
          still,
          ...tapUntilShown(instructions, { id: "profile-document" }, "Open AGENTS.md"),
        ]);
        await viewport("profile-detail-body", "profile-detail", "profile-document", 16, true);
        await take("profile-detail");
        await steps("frame-profile-back", [tap({ id: "back", text: "Back to profile" })]);
        if (pictures) {
          await open("profile-files", [
            scrollTo({ id: "profile-files" }, "UP", SETTINGS_SCROLL_MS),
            tap({ id: "profile-files" }),
            waitFor({ id: "bot-files" }),
          ]);
          await steps("frame-profile-files-back", [tap({ id: "back", text: "Back to profile" })]);
        }
        await open("routines", [
          tap({ id: "back" }),
          waitFor(tasksPage),
          scrollTo({ id: "bot-routines" }, "DOWN"),
          tap({ id: "bot-routines" }),
          waitFor({ id: "routines-screen" }),
        ]);
        await steps("frame-task-rename", [
          tap({ id: "back" }),
          waitFor(tasksPage),
          waitFor(task),
          { longPressOn: task },
          tap("Rename"),
          waitFor({ id: "rename-field" }),
        ]);
        // On the folded Duo the field starts below the foot of the clock and connection mark.
        await viewport("rename-sheet", "rename-frame", "rename-field", 16);
        await sheetHeader("rename", "rename-cancel", "rename-save", /^Rename task$/);
        await take("task-rename");
        // The field opens focused with the keyboard up and the cursor after the name: words typed
        // with no tap go on its end. A fresh device's first keyboard shows its tip about sliding to
        // type, closed once it comes.
        await steps("frame-task-rename-focus", [
          still,
          {
            runFlow: {
              when: { visible: { text: "Continue" } },
              commands: [tap({ text: "Continue" })],
            },
          },
          waitFor({ id: "space" }, 20_000),
          { inputText: "Frames" },
          see({ id: "rename-field", text: lit(`${taskName}Frames`) }),
        ]);
        await steps("frame-select-text", [
          tap({ id: "rename-cancel" }),
          ...tapUntilShown(task, { id: "transcript" }, "Open the frame check task"),
          waitFor({ id: "turn-bot" }, 120_000),
          { longPressOn: { id: "turn-bot" } },
          tap("Select Text"),
          waitFor({ id: "select-text-field" }),
        ]);
        await viewport("select-text", "select-text-frame", "select-text-field", 16);
        await take("select-text");
        await steps("frame-close-selection", [tap({ id: "select-text-done" })]);
        await steps("frame-reply-thread", [
          waitFor({ id: "turn-bot" }, 60_000),
          { longPressOn: { id: "turn-bot" } },
          waitFor("Reply", 10_000),
          tap("Reply"),
          waitFor({ id: "reply-bar" }, 10_000),
          typeInto("composer-field", "And the logs"),
          tap({ id: "send" }),
          waitFor(lit("Noted: And the logs"), 120_000),
          waitFor({ id: "reply-quote" }, 60_000),
          tap({ id: "reply-quote" }),
          waitFor({ id: "thread-close" }, 10_000),
          waitFor({ id: "thread-reply", text: lit("And the logs") }, 10_000),
          still,
        ]);
        const threadBoxes = await layout();
        const threadBody = threadBoxes.get("reply-thread")?.[0];
        const threadParent = threadBoxes.get("thread-parent")?.[0];
        const threadClose = threadBoxes.get("thread-close")?.[0];
        expect(threadBody).toBeDefined();
        expect(threadParent).toBeDefined();
        expect(threadClose).toBeDefined();
        if (rail > 0 && shape.bar === "right") {
          expect(Math.abs(threadParent!.x1 - threadBody!.x1 - 16)).toBeLessThanOrEqual(2);
          expect(threadParent!.x2).toBeLessThanOrEqual(shape.width - rail + 2);
          expect(threadParent!.x2).toBeLessThan(threadBody!.x2 - 16);
          expect(threadClose!.x2).toBeLessThanOrEqual(shape.width - rail + 2);
        } else if (rail > 0 && shape.bar === "left") {
          expect(threadParent!.x1).toBeGreaterThanOrEqual(rail - 2);
          expect(Math.abs(threadParent!.x2 - threadBody!.x2 + 16)).toBeLessThanOrEqual(2);
        } else {
          expect(Math.abs(threadParent!.x1 - threadBody!.x1 - 16)).toBeLessThanOrEqual(2);
          expect(Math.abs(threadParent!.x2 - threadBody!.x2 + 16)).toBeLessThanOrEqual(2);
        }
        await take("reply-thread");
        await steps("frame-close-reply-thread", [tap({ id: "thread-close" })]);
        if (pictures)
          await open("task-info", [
            waitFor({ id: "chat-more" }),
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }),
          ]);
      } finally {
        if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: on iPhone, Home lists the engine's bots, a chat shows the reply to a message, and Stop stops a running reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada, otto] = await engineBots(engine.url, engine.credential, ["Ada", "Otto"]);
      launch({ fresh: true, engine: true });
      await steps("engine-home", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${ada}`, text: ".*Ada.*" }, 60_000),
        see({ id: `bot-${otto}`, text: ".*Otto.*" }),
      ]);
      await shoot("engine-home");
      await steps("engine-reply", [
        tap({ id: `bot-${ada}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", "Water the beds"),
        waitFor({ id: "send" }),
        tap({ id: "send" }),
        waitFor(lit(ENGINE_REPLY), 120_000),
        waitGone({ id: "stop" }, 60_000),
      ]);
      await shoot("engine-reply");
      await steps("engine-running", [
        typeInto("composer-field", "And the next one?"),
        tap({ id: "send" }),
        waitFor(lit(ENGINE_WORKING), 120_000),
        waitFor({ id: "stop", text: "Stop Ada" }, 60_000),
      ]);
      await steps("engine-stop", [
        tap({ id: "stop" }),
        waitFor({ text: "Stopped.*Completed actions are not undone\\." }, 120_000),
        notSee({ id: "stop" }),
      ]);
      await shoot("engine-stopped");
    },
  );

  it(
    "on the engine: F-011: on iPhone, the system asks for notifications at the first message sent, not at launch, and a second message asks nothing",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [juniper] = await engineBots(engine.url, engine.credential, ["Juniper"]);
      const push = await standInSender();
      // iOS keeps the answer until the app is deleted.
      reinstall();
      launch({ fresh: true, engine: true, push });
      await steps("notifications-launch", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${juniper}` }, 60_000),
        tap({ id: `bot-${juniper}` }),
        waitFor({ id: "composer-field" }, 60_000),
        notSee(ASKING),
      ]);
      await steps("notifications-first-send", [
        typeInto("composer-field", "Water the beds"),
        waitFor({ id: "send" }),
        tap({ id: "send" }),
        waitFor(ASKING, 30_000),
      ]);
      await shoot("notifications-ask");
      await steps("notifications-allowed", [
        tap({ text: "Allow" }),
        waitGone(ASKING, 10_000),
        waitFor(lit(ENGINE_REPLY), 120_000),
        waitGone({ id: "stop" }, 60_000),
        typeInto("composer-field", "And the roses?"),
        tap({ id: "send" }),
        waitFor({ text: ".*And the roses\\?.*" }, 30_000),
        notSee(ASKING),
      ]);
    },
  );

  it(
    "on the engine: F-206: on iPhone, Settings says notifications are not asked yet, then off with Open Settings after a No, or on after Allow",
    { tags: ["engine"] },
    async () => {
      if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const push = await standInSender();
      // A fresh install each time: iOS keeps the answer until the app is deleted.
      const askFromSettings = async (name: string, answer: Selector) => {
        reinstall();
        launch({ fresh: true, engine: true, push });
        await steps(name, [
          waitFor({ id: "home" }, 120_000),
          ...openSettings,
          scrollTo({ id: "notifications" }, "DOWN", SETTINGS_SCROLL_MS),
          see(lit("Notifications, Not asked yet")),
          tap({ id: "notifications" }),
          waitFor(ASKING, 30_000),
          tap(answer),
          waitGone(ASKING, 10_000),
        ]);
      };
      await askFromSettings("notifications-denied", { text: "Don.t Allow" });
      await steps("notifications-off", [
        waitFor({ id: "notifications-off" }, 20_000),
        see(lit("Notifications are off")),
        see({ id: "notifications-open-settings" }),
        notSee(lit("Notifications, Not asked yet")),
        still,
      ]);
      await shoot("notifications-off");
      await askFromSettings("notifications-allowed", { text: "Allow" });
      await steps("notifications-on", [
        waitFor(lit("Notifications, On"), 20_000),
        notSee(lit("Notifications are off")),
        still,
      ]);
      await shoot("notifications-on");
    },
  );

  it(
    "on the engine: F-017 jobs: on iPhone, a bot's job shows beside its name on Home only when it fits whole, and Recent shows the task's reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [otto, pip] = await engineBots(url, credential, ["Otto", "Pip"]);
      await engineCommand(url, credential, "bot.update", {
        botId: otto,
        label: "Tidies the media box and checks backups",
      });
      await engineCommand(url, credential, "bot.update", { botId: pip, label: "Trips" });
      const garden = await engineTask(url, credential, otto!, "Water the beds", "Garden");
      if (await shoot()) {
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        onTestFinished(() => {
          simctlOnce(["ui", env.device, "appearance", "light"]);
        });
      }
      launch({ fresh: true, engine: true });
      await steps("engine-home-jobs", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `recent-preview-${garden}`, text: lit(ENGINE_REPLY) }, 120_000),
        see({ id: `bot-name-${otto}`, text: "Otto" }),
        see({ id: `bot-time-${otto}` }),
        notSee({ id: `bot-label-${otto}` }),
        see({ id: `bot-name-${pip}`, text: "Pip" }),
        see({ id: `bot-label-${pip}`, text: "Trips" }),
      ]);
      const form = process.env.CLAWTRATE_IOS_FORM === "duo" ? "duo-folded" : "iphone";
      await shoot(`engine-home-jobs-${form}`, "dark");
      // At the largest text size the row stacks, and the job wraps whole under the name.
      textSize("accessibility-extra-extra-extra-large");
      try {
        await steps("engine-home-jobs-largest", [
          waitFor({ id: `bot-label-${otto}`, text: "Tidies the media box and checks backups" }),
          see({ id: `recent-preview-${garden}`, text: lit(ENGINE_REPLY) }),
        ]);
        await shoot(`engine-home-jobs-largest-${form}`, "dark");
      } finally {
        textSize("large");
      }
    },
  );

  it(
    "on the engine: F-017 plain: on iPhone, Recent shows a reply with Markdown as plain text",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [ada] = await engineBots(url, credential, ["Ada"], ENGINE_NOTER);
      const errands = await engineTask(
        url,
        credential,
        ada!,
        "- **Groceries:** $412, paid with `card 2`",
        "Errands",
      );
      if (await shoot()) {
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        onTestFinished(() => {
          simctlOnce(["ui", env.device, "appearance", "light"]);
        });
      }
      launch({ fresh: true, engine: true });
      await steps("engine-home-plain", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `recent-preview-${errands}`, text: lit("Noted:") + ".*" }, 120_000),
      ]);
      const form = process.env.CLAWTRATE_IOS_FORM === "duo" ? "duo-folded" : "iphone";
      await shoot(`engine-home-plain-${form}`, "dark");
      await steps("engine-home-plain-text", [
        see({
          id: `recent-preview-${errands}`,
          text: lit("Noted: Groceries: $412, paid with card 2"),
        }),
      ]);
    },
  );

  /** Otto with two tasks and Pip with one, made on the engine, each task answered once. */
  const engineGarden = async () => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const { url, credential } = engine;
    const [otto, pip] = await engineBots(url, credential, ["Otto", "Pip"]);
    const task = (bot: string, text: string, title: string) =>
      engineTask(url, credential, bot, text, title);
    return {
      engine,
      otto: otto!,
      pip: pip!,
      disk: await task(otto!, "What is eating the space?", "Disk almost full on the media box"),
      backup: await task(otto!, "Did last night's backup run?", "Backup check"),
      trip: await task(pip!, "Plan two days in the mountains", "Weekend trip"),
    };
  };

  it(
    "on the engine: on iPhone, the app switcher shows Home and covers a setup code",
    { tags: ["engine"] },
    async ({ annotate }) => {
      if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const shots = await shoot();
      try {
        for (const appearance of shots ? (["light", "dark"] as const) : (["light"] as const)) {
          if (shots) simctlOnce(["ui", env.device, "appearance", appearance]);
          launch({ fresh: true, engine: true });
          await steps(`engine-switcher-home-${appearance}`, [waitFor({ id: "home" }, 120_000)]);
          // Home holds nothing private, so the switcher's picture is Home itself (#2185).
          const fromHome = leaving();
          await steps(`engine-switcher-leave-home-${appearance}`, [{ pressKey: "home" }]);
          const home = await switcherSnapshot(fromHome.since);
          expectNoCover(home);
          await shoot("switcher-home", appearance, home.path);
          // When Home doesn't show, the device is asked why, and a running app is launched once more.
          await backInFront((name) => steps(name, [waitFor({ id: "home" }, 30_000)]), {
            ...fromHome,
            noProcess: activate({ checked: true }),
            annotate,
          });
          // A phone that hasn't joined yet pastes its code on Welcome's paste page.
          launch({ fresh: true, engine: "joined" });
          await steps(`engine-switcher-code-open-${appearance}`, [
            waitFor({ id: "welcome" }, 120_000),
            scrollTo({ id: "paste-setup-code" }, "DOWN"),
            tap({ id: "paste-setup-code" }),
            waitFor({ id: "setup-code-field" }),
          ]);
          // A setup code is a credential, so its page is covered before iOS saves the picture.
          const fromCode = leaving();
          await steps(`engine-switcher-code-${appearance}`, [{ pressKey: "home" }]);
          const code = await switcherSnapshot(fromCode.since);
          expectSwitcherCover(code);
          await shoot("switcher-setup-code", appearance, code.path);
          // Leaving ends the code attempt, so the app comes back to Welcome.
          await backInFront((name) => steps(name, [waitFor({ id: "welcome" }, 30_000)]), {
            ...fromCode,
            noProcess: activate({ checked: true }),
            annotate,
          });
        }
      } finally {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-427: on iPhone, tapping a bot opens its main conversation and Tasks opens its list",
    { tags: ["engine"] },
    async () => {
      const { engine, otto } = await engineGarden();
      const before = await engineTasks(engine.url, engine.credential, otto, 3);
      const main = before.find((task) => task.isMain)!;
      launch({ fresh: true, engine: true });
      await steps("engine-bot-main", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${otto}` }, 60_000),
        tap({ id: `bot-${otto}` }),
        waitFor({ id: "chat-more" }),
        see({ id: "title-pill", text: "Otto" }),
        notSee({ id: `bot-tasks-${otto}` }),
        waitFor(lit("Ask Otto anything, or to put work in a task.")),
        ...chatAction(lit("Tasks (2)")),
        waitFor({ id: `bot-tasks-${otto}` }),
        notSee({ id: `task-${main.key}` }),
        tap({ id: "back", text: "Back to Otto" }),
        waitFor({ id: "chat-more" }),
        tap({ id: "back", text: "Back to bots" }),
        waitFor({ id: "home" }),
      ]);
      // Opening the bot made no other main conversation.
      const after = await engineTasks(engine.url, engine.credential, otto, 3);
      expect(after.filter((task) => task.isMain).map((task) => task.key)).toEqual([main.key]);
    },
  );

  it(
    "on the engine: on iPhone, a bot's Tasks list opens a task and Back returns to the list, with one task or many",
    { tags: ["engine"] },
    async () => {
      const { otto, pip, disk, backup, trip } = await engineGarden();
      launch({ fresh: true, engine: true });
      await steps("engine-bot-tasks", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${otto}` }, 60_000),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        see({ id: "bot-name", text: "Otto" }),
        see({ id: `task-${disk}`, text: `${lit("Disk almost full on the media box")}.*` }),
        see({ id: `task-${backup}`, text: `${lit("Backup check")}.*` }),
      ]);
      await shoot("engine-bot-tasks");
      await steps("engine-open-and-back", [
        tap({ id: `task-${disk}` }),
        waitFor({ id: "transcript" }, 20_000),
        see({ id: "title-pill", text: "Otto" }),
        see({ id: "task-line", text: "Disk almost full on the media box" }),
        tap({ id: "back", text: "Back to Otto's tasks" }),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
      // A bot with one task.
      await steps("engine-single-task", [
        waitFor({ id: `bot-${pip}`, text: "Pip, (.+, )?1 task(, .+)?" }, 60_000),
        ...openBotTasks(pip),
        waitFor({ id: `bot-tasks-${pip}` }, 20_000),
        see({ id: `task-${trip}` }),
        tap({ id: `task-${trip}` }),
        waitFor({ id: "transcript" }, 20_000),
        see({ id: "title-pill", text: "Pip" }),
        tap({ id: "back", text: "Back to Pip's tasks" }),
        waitFor({ id: `bot-tasks-${pip}` }, 20_000),
        see({ id: `task-${trip}` }),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: F-696: on iPhone, a left swipe on a task in a bot's Tasks list shows Archive, which archives it, the line after offers Restore, and the Archived group brings it back",
    { tags: ["engine"] },
    async () => {
      const { otto, backup } = await engineGarden();
      const row = { id: `task-${backup}` };
      const archive = { id: `swipe-archive-${backup}` };
      launch({ fresh: true, engine: true });
      await steps("engine-task-swipe", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${otto}` }, 60_000),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        { longPressOn: row },
        waitFor("Archive", 10_000),
      ]);
      await shoot("engine-task-held");
      await steps("engine-task-swiped", [
        tap("Cancel"),
        { swipe: { from: row, direction: "LEFT" } },
        waitFor({ ...archive, text: "Archive" }, 10_000),
      ]);
      await shoot("engine-task-swiped");
      // The line goes after the desktop's eight seconds, sooner than a picture in each appearance
      // or the end of a flow takes: it is drawn in dark from within the flow, and the task comes
      // back from the Archived group.
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        await steps("engine-task-archived", [
          tap(archive),
          waitGone(row, 20_000),
          waitFor({ id: "task-notice-restore" }, 20_000),
          see({ id: "task-notice-text", text: "Archived Backup check." }),
          // Maestro writes it only within the flow's own output folder.
          ...(shots ? [{ takeScreenshot: "archived-line" }] : []),
        ]);
        if (shots) {
          const flow = join(import.meta.dirname, "../build/maestro/engine-task-archived");
          const taken = readdirSync(flow, { recursive: true, encoding: "utf8" }).find((file) =>
            file.endsWith("archived-line.png"),
          );
          if (!taken) throw new Error(`No picture of the archive's line in ${flow}.`);
          await shoot("engine-task-archived", "dark", join(flow, taken));
        }
      } finally {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      }
      await steps("engine-task-restored", [
        tap({ id: "archived-toggle" }),
        waitFor({ id: `archived-task-${backup}` }, 20_000),
        tap({ id: `archived-task-${backup}` }),
        waitFor("Restore", 10_000),
        tap("Restore"),
        waitFor(row, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: F-618: on iPhone, a left-edge swipe returns from a task to its list, the bot conversation and Home, while a short drag stays in chat",
    { tags: ["engine"] },
    async () => {
      const { otto, disk } = await engineGarden();
      const swipeBack = { swipe: { start: "1%,50%", end: "80%,50%", duration: 400 } };
      launch({ fresh: true, engine: true });
      await steps("engine-swipe-back", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${otto}` }, 60_000),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }),
        tap({ id: `task-${disk}` }),
        waitFor({ id: "transcript" }),
        { swipe: { start: "1%,50%", end: "22%,50%", duration: 650 } },
        still,
        see({ id: "transcript" }),
        swipeBack,
        waitFor({ id: `bot-tasks-${otto}` }),
        swipeBack,
        waitFor({ id: "chat-more" }),
        swipeBack,
        waitFor({ id: "home" }),
      ]);
    },
  );

  it(
    "on the engine: F-646: on iPhone, an empty chat has a large bot face and a task with messages a compact header, each with a profile pill and a menu for its other actions",
    { tags: ["engine"] },
    async () => {
      const { otto, disk } = await engineGarden();
      const profile = { id: "title-pill", text: "Otto" };
      const color = rgb(AVATAR_COLORS[defaultAvatar(otto).color]);
      const expectFace = (
        width: number,
        box: { x1: number; y1: number; x2: number; y2: number },
      ) => {
        const pixel = screen(width);
        let left = box.x2;
        let right = box.x1;
        for (let y = box.y1; y < box.y2; y += 2)
          for (let x = box.x1; x < box.x2; x += 2)
            if (near(pixel(x, y), color)) {
              left = Math.min(left, x);
              right = Math.max(right, x);
            }
        expect(right - left).toBeGreaterThan(TOUCH.avatarRow * 1.25);
        expect(Math.abs(left + right - box.x1 - box.x2)).toBeLessThanOrEqual(8);
      };
      launch({ fresh: true, engine: true });
      await steps("engine-chat-face", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${otto}` }, 60_000),
        tap({ id: `bot-${otto}` }),
        waitFor(profile),
        see({ id: "back" }),
        see({ id: "chat-more" }),
        notSee({ id: "conversation-tasks" }),
      ]);
      // A fresh engine's main conversation is empty: the large creature is its face.
      const chat = await layout();
      const pill = chat.get("title-pill")![0]!;
      expect(chat.get("chat-header-overlay")).toHaveLength(1);
      expectFace(chat.get("chat-header")![0]!.x2, pill);
      const back = chat.get("back")![0]!;
      // The folded Duo puts Back beside More, away from its hinge side.
      if (isDuo) expect(back.x1).toBeGreaterThan(pill.x2);
      else expect(back.x2).toBeLessThan(pill.x1);
      expect(chat.get("chat-more")![0]!.x1).toBeGreaterThan(pill.x2);
      await shoot("engine-chat-face");
      await steps("engine-chat-more", [
        tap({ id: "chat-more" }),
        waitFor("Tasks \\(\\d+\\)"),
        see("Task details"),
        notSee("Cancel"),
        tap("Task details"),
        waitFor({ id: "task-info" }),
        tap({ id: "back", text: "Back to chat" }),
        waitFor(profile),
      ]);
      await steps("engine-chat-profile", [
        tap(profile),
        waitFor({ id: "profile-name", text: "Otto" }),
        tap({ id: "back", text: "Back to chat" }),
        waitFor(profile),
        tap({ id: "back", text: "Back to bots" }),
        waitFor({ id: `bot-${otto}` }),
      ]);
      // A task with messages gives them the room: a compact header, and nothing under it at rest.
      await steps("engine-chat-history", [
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        tap({ id: `task-${disk}` }),
        waitFor({ id: "task-line", text: "Disk almost full on the media box" }, 20_000),
        waitFor({ id: "turn-user" }, 60_000),
        see(lit("What is eating the space?")),
        still,
      ]);
      await shoot("engine-chat-history");
      const history = await layout();
      expect(history.get("chat-header-overlay")).toBeUndefined();
      const header = history.get("chat-header-compact")![0]!;
      const small = history.get("title-pill")![0]!;
      expect(small.y2 - small.y1).toBeLessThan(TOUCH.avatarRow);
      expect(header.y2).toBeLessThanOrEqual(history.get("transcript")![0]!.y1 + 1);
      // The first message sits in the top fifth of the whole screen, read from a screenshot.
      const shot = frame();
      const scale = shot.width / (shot.pointsWide ?? header.x2);
      const tall = shot.data.length / 4 / shot.width / scale;
      expect(history.get("turn-user")![0]!.y1).toBeLessThanOrEqual(tall / 5);
    },
  );

  it(
    "on the engine: F-646 MENU: More opens an anchored chat menu",
    { tags: ["engine"] },
    async () => {
      const { otto } = await engineGarden();
      const more = { id: "chat-more" };
      const postures = canUnfold ? (["folded", "upright", "wide"] as const) : (["folded"] as const);
      if (canUnfold && !duoTouchTool)
        throw new Error("Set CLAWTRATE_IOS_SIM_USE to check the chat menu on the inner display.");
      launch({ fresh: true, engine: true });
      try {
        await steps("engine-chat-menu-start", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${otto}` }, 60_000),
          tap({ id: `bot-${otto}` }),
          waitFor(more),
          notSee({ id: "conversation-tasks" }),
        ]);
        for (const posture of postures) {
          if (canUnfold) await duoPosture(posture);
          for (const size of ["default", "ax5"] as const) {
            textSize(size === "default" ? "large" : "accessibility-extra-extra-extra-large");
            for (const appearance of ["light", "dark"] as const) {
              simctlOnce(["ui", env.device, "appearance", appearance]);
              const name = `engine-chat-menu-${isDuo ? posture : "iphone"}-${size}`;
              if (posture === "folded") {
                await steps(`${name}-${appearance}-open`, [
                  waitFor(more),
                  tap(more),
                  waitFor("Tasks \\(\\d+\\)"),
                  see("Task details"),
                  notSee("Cancel"),
                ]);
              } else {
                tapDuo(more);
                await waitForDuoLabels(/^Tasks \(\d+\)$/, /^Task details$/);
              }
              const tookPicture = await shoot(name, appearance);
              if (posture === "folded") {
                await steps(`${name}-${appearance}-close`, [
                  tap("Task details"),
                  waitFor({ id: "task-info" }),
                  tap({ id: "back", text: "Back to chat" }),
                  waitFor(more),
                ]);
              } else {
                tapDuo({ label: "Task details" });
                tapDuo({ label: "Back to chat" });
              }
              if (!tookPicture) break;
            }
          }
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        if (canUnfold) await duoPosture("folded");
        if (canUnfold) stopDuoTouch();
      }
      await steps("engine-chat-menu-tasks", [
        ...chatTasks(),
        waitFor({ id: `bot-tasks-${otto}` }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    },
  );

  it(
    "on the engine: on iPhone at the largest text size, a bot's name and a task's title stay whole, and the time moves to a line of its own",
    { tags: ["engine"] },
    async () => {
      const { otto, disk } = await engineGarden();
      launch({ fresh: true, engine: true });
      await steps("engine-largest-start", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-time-${otto}` }, 60_000),
      ]);
      textSize("accessibility-extra-extra-extra-large");
      try {
        await steps("engine-largest-home", [
          // At this size Otto's row may be below the fold, and its time, the row's last line,
          // under the preview's two: the name alone in view can leave it there.
          scrollTo({ id: `bot-time-${otto}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        // Wait for the rows to take the new size: Otto's time under its name.
        let reads = 0;
        let seen = "";
        const what = () => `the rows at the largest size: read ${reads} times, last ${seen}`;
        await until(what, async () => {
          const at = await layout();
          reads += 1;
          seen = whereAre(at, `bot-name-${otto}`, `bot-time-${otto}`);
          const name = at.get(`bot-name-${otto}`)?.[0];
          const time = at.get(`bot-time-${otto}`)?.[0];
          return name && time && time.y1 >= name.y2 - 1 ? true : null;
        });
        const home = await layout();
        const ids = [...home.keys()].filter((id) => id.startsWith("bot-name-"));
        let checked = 0;
        for (const id of ids) {
          const bot = id.slice("bot-name-".length);
          const name = home.get(id)![0]!;
          const time = home.get(`bot-time-${bot}`)?.[0];
          if (!time) continue;
          expect(time.y1).toBeGreaterThanOrEqual(name.y2 - 1);
          checked += 1;
        }
        expect(checked).toBeGreaterThanOrEqual(2);
        await shoot("engine-home-largest");
        await steps("engine-largest-tasks", [
          ...openBotTasks(otto),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          // At this size a task may be below the fold too.
          scrollTo({ id: `task-title-${disk}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        const tasks = await layout();
        const titles = [...tasks.keys()].filter((id) => id.startsWith("task-title-"));
        checked = 0;
        for (const id of titles) {
          const title = tasks.get(id)![0]!;
          const time = tasks.get(`task-time-${id.slice("task-title-".length)}`)?.[0];
          if (!time) continue;
          expect(time.y1).toBeGreaterThanOrEqual(title.y2 - 1);
          checked += 1;
        }
        expect(checked).toBeGreaterThanOrEqual(2);
        await shoot("engine-bot-tasks-largest");
        await steps("engine-normal-size", [...backToBots(), waitFor({ id: "home" }, 20_000)]);
      } finally {
        // Whatever happened, the checks after this one see the usual size.
        textSize("large");
      }
    },
  );

  /** Opens Otto's main conversation on the engine with the phone folded. */
  const openEngineDuoChat = async (otto: string) => {
    launch({ fresh: true, engine: true });
    await steps("engine-open-a-chat-from-folded-home", [
      waitFor({ id: "home" }, 120_000),
      waitFor({ id: `bot-${otto}` }, 60_000),
      tap({ id: `bot-${otto}` }),
      waitFor({ id: "title-pill", text: "Otto" }),
      notSee({ id: "conversation-list-toggle" }),
    ]);
  };

  it(
    "on the engine: F-666: the conversation list hides and returns in both open postures",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const { otto } = await engineGarden();
      const toggle = { id: "conversation-list-toggle" };
      const list = { id: "conversation-list" };
      await openEngineDuoChat(otto);
      try {
        for (const posture of ["upright", "wide"] as const) {
          await duoPosture(posture);
          await steps(`engine-${posture}-with-list`, [waitFor(list), see(toggle)]);
          const before = (await layout()).get("transcript")?.[0];
          await steps(`engine-${posture}-hide-list`, [
            tap(toggle),
            waitGone(list),
            see({ id: "title-pill", text: "Otto" }),
          ]);
          const expanded = (await layout()).get("transcript")?.[0];
          expect(before).toBeDefined();
          expect(expanded).toBeDefined();
          expect(expanded!.x2 - expanded!.x1).toBeGreaterThan(before!.x2 - before!.x1);
          await shoot(`engine-chat-${posture}-list-hidden`);
          await steps(`engine-${posture}-restore-list`, [tap(toggle), waitFor(list)]);
          await shoot(`engine-chat-${posture}-list-shown`);
        }
      } finally {
        await duoPosture("folded");
      }
    },
  );

  it(
    "on the engine: F-667: a task under another bot opens directly from the conversation list",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const { otto, trip } = await engineGarden();
      await openEngineDuoChat(otto);
      try {
        await duoPosture("upright");
        const otherTask = { id: `pane-task-${trip}` };
        await steps("engine-switch-to-another-bots-task", [
          waitFor({ id: "conversation-list" }),
          {
            repeat: {
              times: 5,
              while: { notVisible: otherTask },
              commands: [{ swipe: { start: "20%,80%", end: "20%,38%", duration: 450 } }, still],
            },
          },
          tap(otherTask),
          waitFor({ id: "title-pill", text: "Pip" }),
          see({ id: "task-line", text: "Weekend trip" }),
        ]);
        await shoot("engine-chat-from-another-bot");
        await steps("engine-search-beside-the-same-chat", [
          tap({ id: "pane-search" }),
          waitFor({ id: "search-field" }),
          see({ id: "title-pill", text: "Pip" }),
          tap({ id: "search-cancel" }),
          waitFor({ id: "conversation-list" }),
          see({ id: "title-pill", text: "Pip" }),
        ]);
      } finally {
        await duoPosture("folded");
      }
    },
  );

  it(
    "on the engine: F-695 F-696: beside a chat on the open iPhone Duo, a bot's chevron folds its tasks, a task swipes open to Archive and a hold opens its actions",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const { otto, backup } = await engineGarden();
      await openEngineDuoChat(otto);
      try {
        await duoPosture("upright");
        const fold = { id: `pane-fold-${otto}` };
        const row = { id: `pane-task-${backup}` };
        await steps("engine-duo-list-unfolded", [
          waitFor({ id: "conversation-list" }),
          see(fold),
          see(row),
        ]);
        await shoot("engine-duo-list-unfolded");
        await steps("engine-duo-list-folded", [tap(fold), waitGone(row), see(fold)]);
        await shoot("engine-duo-list-folded");
        await steps("engine-duo-list-swiped", [
          tap(fold),
          waitFor(row),
          { swipe: { from: row, direction: "LEFT" } },
          waitFor({ id: `swipe-archive-${backup}`, text: "Archive" }, 10_000),
        ]);
        await shoot("engine-duo-list-swiped");
        await steps("engine-duo-list-held", [
          // A tap on a row closes the one swiped open, and opens nothing.
          tap(row),
          waitGone({ id: `swipe-archive-${backup}` }),
          { longPressOn: row },
          waitFor("Archive", 10_000),
          see("Rename"),
        ]);
        await shoot("engine-duo-list-held");
        await steps("engine-duo-list-held-cancel", [tap("Cancel"), waitFor(row)]);
      } finally {
        await duoPosture("folded");
      }
    },
  );

  // Registered only when `pnpm mobile:check` runs on an iPhone Duo (CLAWTRATE_IOS_DEVICE_TYPE),
  // never on the run's usual iPhone; see docs/development/ios.md.
  if (process.env.CLAWTRATE_IOS_FORM === "duo") {
    it(
      "on the engine: F-622 F-668: one Back and one More stay in order around the centered chat header",
      { tags: ["engine"] },
      async () => {
        const { otto } = await engineGarden();
        launch({ fresh: true, engine: true });
        await steps("engine-duo-chat-controls", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${otto}` }, 60_000),
          tap({ id: `bot-${otto}` }),
          waitFor({ id: "title-pill", text: "Otto" }),
          see({ id: "back" }),
          see({ id: "chat-more" }),
        ]);
        const check = async (posture: "folded" | "upright" | "wide") => {
          const boxes = await layout();
          for (const id of ["back", "chat-more", "title-pill", "chat-header", "transcript"]) {
            expect(boxes.get(id), id).toHaveLength(1);
          }
          const [back] = boxes.get("back")!;
          const [more] = boxes.get("chat-more")!;
          const [pill] = boxes.get("title-pill")!;
          const [header] = boxes.get("chat-header")!;
          const [transcript] = boxes.get("transcript")!;
          const center = (box: typeof header) => (box!.x1 + box!.x2) / 2;
          expect(Math.abs(center(pill) - center(header))).toBeLessThanOrEqual(1);
          expect(Math.abs(transcript!.y1 - header!.y1)).toBeLessThanOrEqual(1);
          expect(boxes.has("conversation-tasks")).toBe(false);
          if (posture === "upright") {
            expect(center(back)).toBeLessThan(center(more));
            expect(Math.abs(back!.y1 - more!.y1)).toBeLessThanOrEqual(1);
          } else {
            expect(Math.abs(center(back) - center(more))).toBeLessThanOrEqual(2);
            expect(back!.y1).toBeLessThan(more!.y1);
          }
          await shoot(`engine-duo-chat-controls-${posture}`);
        };
        await check("folded");
        if (canUnfold) {
          try {
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              await steps(`engine-duo-controls-${posture}`, [
                waitFor({ id: "conversation-list" }),
                waitFor({ id: "back" }),
                waitFor({ id: "chat-more" }),
              ]);
              await check(posture);
            }
          } finally {
            await duoPosture("folded");
          }
        }
        await steps("engine-duo-chat-controls-open-menu", [
          ...chatAction("Task details"),
          waitFor({ id: "task-info" }),
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "chat-more" }),
          tap({ id: "back" }),
          waitFor({ id: "home" }),
        ]);
      },
    );

    it(
      "on the engine: F-622: on iPhone Duo folded, Settings, Back and More work from the vertical bar",
      { tags: ["engine"] },
      async () => {
        const { otto } = await engineGarden();
        launch({ fresh: true, engine: true });
        await steps("engine-duo-bar-home", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${otto}` }, 60_000),
        ]);
        const seen = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1);
        expect(seen?.bar === "left" || seen?.bar === "right").toBe(true);
        const inBar = async (...ids: string[]) => {
          const boxes = await layout();
          for (const id of ids) {
            expect(boxes.get(id), id).toHaveLength(1);
            const box = boxes.get(id)![0]!;
            const center = (box.x1 + box.x2) / 2;
            if (seen!.bar === "left") expect(center, id).toBeLessThan(seen!.safe.left);
            else expect(center, id).toBeGreaterThan(seen!.width - seen!.safe.right);
          }
        };
        await inBar("settings-button", "search-button", "home-new-task");
        await steps("engine-duo-bar-new-task", [
          tap({ id: "home-new-task" }),
          waitFor({ id: "new-task" }),
          waitFor({ id: "composer-field" }),
          tap({ id: "back" }),
          waitFor({ id: "home" }),
        ]);
        await shoot("engine-duo-bar-home");
        await steps("engine-duo-bar-settings", [
          tap({ id: "settings-button" }),
          waitFor({ id: "settings" }, 20_000),
        ]);
        await inBar("settings-close");
        await steps("engine-duo-bar-conversation", [
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }, 20_000),
          tap({ id: `bot-${otto}` }),
          waitFor({ id: "chat-more" }, 20_000),
          see({ id: "title-pill", text: "Otto" }),
        ]);
        await inBar("back", "chat-more");
        await shoot("engine-duo-bar-conversation");
        await steps("engine-duo-bar-task-details", [
          ...chatAction("Task details"),
          waitFor({ id: "task-info" }),
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "chat-more" }),
        ]);
        await inBar("back", "chat-more");
        await steps("engine-duo-bar-back-and-tasks", [
          ...chatTasks(),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          tap({ id: "back" }),
          waitFor({ id: "chat-more" }, 20_000),
          tap({ id: "back" }),
          waitFor({ id: "home" }, 20_000),
        ]);
      },
    );

    it(
      "on the engine: on iPhone Duo folded, the outer display keeps the phone's layout: Home, a bot's tasks and a task's chat each fill the screen inside its safe area, one at a time, clear of the clock and camera at its side, and Back goes from the task through the list and bot conversation to Home",
      { tags: ["engine"] },
      async () => {
        const { otto, disk } = await engineGarden();
        launch({ fresh: true, engine: true });
        await steps("engine-duo-folded-start", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${otto}` }, 60_000),
        ]);
        // Folded: the outer display is the one in use, and the inner one is off.
        const [outer, inner] = displays().sort((a, b) => a.width * a.height - b.width * b.height);
        expect(outer?.active).toBe(true);
        expect(inner?.active).toBe(false);
        expect(inner?.on).toBe(false);
        // The app found the hinge, and only ever measured the outer display's compact window.
        const seen = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.at(-1)).toMatchObject({ hinge: true, sizeClass: "compact" });
        expect(seen.every((w) => w.sizeClass === "compact")).toBe(true);
        const { width, safe } = seen.at(-1)!;
        expect(Math.abs(width - outer!.width)).toBeLessThanOrEqual(1);
        // The outer display keeps its clock and camera at a side, not along the top.
        expect(safe.left + safe.right).toBeGreaterThan(0);
        /** The element spans the window between its side safe areas, as a screen spans an iPhone. */
        const fills = async (id: string) => {
          const box = (await layout()).get(id)?.[0];
          expect(box, id).toBeDefined();
          expect(Math.abs(box!.x1 - safe.left), id).toBeLessThanOrEqual(1);
          expect(Math.abs(box!.x2 - (width - safe.right)), id).toBeLessThanOrEqual(1);
        };
        await steps("engine-duo-folded-home", [notSee({ id: "no-chat" })]);
        await fills("home");
        await shoot("engine-duo-folded-home");
        await steps("engine-duo-folded-bot", [
          ...openBotTasks(otto),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          notSee({ id: "no-chat" }),
        ]);
        await fills(`bot-tasks-${otto}`);
        await shoot("engine-duo-folded-bot-tasks");
        await steps("engine-duo-folded-chat", [
          tap({ id: `task-${disk}` }),
          waitFor({ id: "turn-bot" }, 60_000),
          notSee({ id: `bot-tasks-${otto}` }),
          see({ id: "back", text: "Back to Otto's tasks" }),
        ]);
        await fills("transcript");
        await shoot("engine-duo-folded-chat");
        await steps("engine-duo-folded-back", [
          tap({ id: "back", text: "Back to Otto's tasks" }),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          ...backToBots(),
          waitFor({ id: "home" }, 20_000),
        ]);
      },
    );
  }

  it(
    "on the engine: F-064: on iPhone, Appearance changes your sent bubbles to neutral, keeps them after relaunch and switches them back to accent",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const otto = (await engineBots(engine.url, engine.credential, ["Juno"]))[0]!;
      const disk = await engineTask(
        engine.url,
        engine.credential,
        otto,
        "What is eating the space?",
      );
      const openChat = [
        waitFor({ id: `bot-${otto}` }, 60_000),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }),
        tap({ id: `task-${disk}` }),
        waitFor({ id: "turn-bot" }, 120_000),
      ];
      const leaveChat = [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${otto}` }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ];
      const openChooser = [
        tap({ id: "settings-button" }),
        waitFor({ id: "settings" }),
        scrollTo({ id: "bubbles-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "bubbles-open" }),
        waitFor({ id: "messages-settings" }),
        see("Your messages"),
        see({ id: "bubbles-accent" }),
      ];
      const closeChooser = [tap({ id: "settings-close" }), waitFor({ id: "home" })];

      async function checkChat(choice: "accent" | "neutral", shot: string) {
        await steps(shot, openChat);
        const { width, user, bot } = chatBubbles(await layout());
        try {
          for (const [scheme, c] of [
            ["light", LIGHT],
            ["dark", DARK],
          ] as const) {
            simctlOnce(["ui", env.device, "appearance", scheme]);
            const pixel = await until(`chat to draw in ${scheme}`, async () => {
              const read = screen(width);
              return near(read(bot.x1 + 6, (bot.y1 + bot.y2) / 2), rgb(c["bg-bubble"]))
                ? read
                : null;
            });
            const fill = rgb(c[choice === "accent" ? "bubble-user" : "bg-inverse"]);
            const ink = rgb(c[choice === "accent" ? "bubble-user-text" : "text-inverse"]);
            expect(
              near(pixel(user.x1 + 6, (user.y1 + user.y2) / 2), fill),
              `${scheme} ${choice} fill`,
            ).toBe(true);
            expect(near(pixel(user.x1 + 1, user.y1 + 1), rgb(c.bg)), "rounded corner").toBe(true);
            let letters = 0;
            for (let y = user.y1 + 8; y < user.y2 - 8; y++)
              for (let x = user.x1 + 14; x < user.x2 - 14; x++)
                if (near(pixel(x, y), ink, 12)) letters++;
            expect(letters, `${scheme} ${choice} text`).toBeGreaterThan(20);
          }
          await shoot(shot);
        } finally {
          simctlOnce(["ui", env.device, "appearance", "light"]);
        }
        await steps(`${shot}-back`, leaveChat);
      }

      launch({ fresh: true, engine: true });
      await steps("engine-bubbles-start", [waitFor({ id: "home" }, 120_000)]);
      await checkChat("accent", "engine-bubbles-default");
      await steps("engine-bubbles-choose-neutral", [
        ...openChooser,
        tap({ id: "bubbles-neutral" }),
      ]);
      await shootPostures("engine-your-messages");
      if (phonePosture === "iphone" && (await shoot())) {
        try {
          textSize("accessibility-extra-extra-extra-large");
          await steps("engine-messages-largest-title", [
            see("Your messages"),
            see({ id: "bubbles-neutral" }),
          ]);
          await shoot("engine-your-messages-largest-iphone");
        } finally {
          textSize("large");
        }
      }
      await steps("engine-bubbles-close", closeChooser);
      await checkChat("neutral", "engine-bubbles-neutral");
      launch({ engine: true });
      await steps("engine-bubbles-relaunch", [waitFor({ id: "home" }, 120_000)]);
      await checkChat("neutral", "engine-bubbles-kept");
      await steps("engine-bubbles-choose-accent", [
        ...openChooser,
        tap({ id: "bubbles-accent" }),
        ...closeChooser,
      ]);
      await checkChat("accent", "engine-bubbles-restored");
    },
  );

  it(
    "on the engine: F-017: on iPhone, Home shows the latest interaction in Recent and the time beside the bot's name and avatar, and a working creature moves unless Reduce Motion is on",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const photoColor = "#c71fd5";
      const photo = `data:image/png;base64,${encodePng({
        width: 2,
        height: 2,
        data: Uint8Array.from(Array.from({ length: 4 }, () => [...rgb(photoColor), 255]).flat()),
      }).toString("base64")}`;
      const shellfolk = firstChoice("shellfolk", "orchid");
      const lantern = firstChoice("lantern", "sky");
      const [otto, pip, marlow, fern] = await engineBots(url, credential, [
        "Wren",
        "Lark",
        "Moss",
        "Fern",
      ]);
      await engineSetPicture(url, credential, otto!, pictureWithChoice(photo, shellfolk)!);
      await engineSetPicture(url, credential, pip!, pictureWithChoice(photo, lantern)!);
      await engineSetPicture(url, credential, marlow!, photo);
      const earlier = await engineTask(
        url,
        credential,
        otto!,
        "What is eating the space?",
        "Earlier reply",
      );
      // The latest task's second reply hands over a picture and a file and ends: its last message
      // is one the earlier task, answered once, doesn't have, and Wren is at rest after it.
      const latest = await engineHandedFiles(url, credential, otto!);
      const tasks = await engineTasks(url, credential, otto!, 3);
      const shown = tasks.find((task) => task.key === latest)!;
      const before = tasks.find((task) => task.key === earlier)!;
      const source = plainPreview(shown.preview);
      expect(source).not.toBeNull();
      expect(source).not.toBe(plainPreview(before.preview));
      expect(shown.updatedAt).toBeGreaterThan(before.updatedAt ?? 0);
      launch({ fresh: true, engine: true });
      await steps("engine-home-interaction", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-name-${otto}`, text: "Wren" }, 60_000),
        waitFor({ id: `recent-preview-${latest}`, text: `${lit(source!.slice(0, 20))}.*` }, 60_000),
      ]);
      await shoot("engine-home-interaction");
      const earliestClock = Date.now() - 30_000;
      const home = await layout();
      const preview = home.get(`recent-preview-${latest}`)![0]!;
      const stamp = home.get(`bot-time-${otto}`)![0]!;
      const expectedTimes = [earliestClock, Date.now()].map((now) =>
        rowTime(shown.updatedAt, now).replace(/\s+/g, " "),
      );
      const line = preview.text.replace(/…$/, "");
      const time = stamp.text.replace(/\s+/g, " ");
      await annotate(`Home preview "${preview.text}", time "${time}".`);
      // The line is the latest task's, not the earlier one's.
      expect(source!.startsWith(line), `expected "${source}", saw "${line}"`).toBe(true);
      expect(expectedTimes).toContain(time);
      expect(preview.y2 - preview.y1).toBeLessThan(2 * SIZE_TOKENS["text-md"]);
      expect(stamp.x1).toBeGreaterThan(home.get(`bot-name-${otto}`)![0]!.x2);
      expect(Math.abs(home.get(`bot-${otto}`)![0]!.x2 - stamp.x2 - 12)).toBeLessThanOrEqual(2);

      // Map points inside the shared scene to the Home row's avatar.
      const side = TOUCH.avatarRow;
      const avatarBounds = (positions: Awaited<ReturnType<typeof layout>>, id: string) => {
        const row = positions.get(`bot-${id}`)![0]!;
        return [row.x1 + 12, (row.y1 + row.y2 - side) / 2] as const;
      };
      const expectPaint = (
        positions: Awaited<ReturnType<typeof layout>>,
        read: ReturnType<typeof screen>,
        id: string,
        choice: AvatarChoice,
        probes: Array<[x: number, y: number, paint: string]>,
      ) => {
        const { fit, shift } = avatarScene(choice, "idle", avatarVariation(id));
        const [x0, y0] = avatarBounds(positions, id);
        for (const [x, y, paint] of probes) {
          const actual = read(
            x0 + ((20 + shift[0] + (x - 20) * fit) * side) / 40,
            y0 + ((20 + shift[1] + (y - 20) * fit) * side) / 40,
          );
          expect(near(actual, rgb(paint)), `${id} at scene point (${x}, ${y}): ${actual}`).toBe(
            true,
          );
        }
      };
      await steps("engine-avatars-choices", [
        see({ id: `bot-name-${pip}`, text: "Lark" }),
        see({ id: `bot-name-${marlow}`, text: "Moss" }),
        see({ id: `bot-name-${fern}`, text: "Fern" }),
        // The bots probed below are at rest, so each is drawn in its idle pose.
        ...[otto, pip, fern].map((id) => notSee({ id: "state-.*", childOf: { id: `bot-${id}` } })),
      ]);
      await shoot("engine-avatars-choices");
      const positions = await layout();
      const read = screen(positions.get("home")![0]!.x2);
      // A cream foot and the shell. The marked PNG itself is a solid square.
      expectPaint(positions, read, otto!, shellfolk, [
        [21, 33, SHELLFOLK_CREAM],
        [32, 21, AVATAR_COLORS.orchid],
      ]);
      expectPaint(positions, read, pip!, lantern, [
        [20, 32, AVATAR_COLORS.sky],
        [30.6, 10.2, AVATAR_BALL],
      ]);
      // Fern has no picture: its own clawling, its body in its colour on the screen's background.
      const clawling = defaultAvatar(fern!);
      const { neck } = avatarScene(clawling, "idle", avatarVariation(fern!)).sockets;
      expectPaint(positions, read, fern!, clawling, [
        [neck!.x, neck!.y, AVATAR_COLORS[clawling.color]],
        [2, 2, LIGHT.bg],
      ]);
      const [x, y] = avatarBounds(positions, marlow!);
      expect(near(read(x + side / 2, y + side / 2), rgb(photoColor))).toBe(true);
      expect(near(read(x + 1, y + 1), rgb(LIGHT.bg))).toBe(true);

      // While Lark works its Lantern conducts with its lure; with Reduce Motion
      // on it holds the pose still, the lure upright as at rest.
      const run = await engineWorking(url, credential, pip!);
      onTestFinished(() => engineStop(url, credential, run));
      const working = async (name: string) => {
        await steps(name, [
          waitFor({ id: `bot-${pip}`, text: "Lark, working, .*" }, 90_000),
          see({ id: "avatar-working", childOf: { id: `bot-${pip}` } }),
        ]);
        const at = await layout();
        const [left, top] = avatarBounds(at, pip!);
        const wide = at.get("home")![0]!.x2;
        return { at, wide, region: { x1: left, y1: top, x2: left + side, y2: top + side } };
      };
      const moving = await working("engine-avatar-moving");
      await expectMoving(pip!, moving.region, moving.wide, (line) => void annotate(line));
      reduceMotion(true);
      onTestFinished(() => reduceMotion(false));
      launch({ engine: true });
      await steps("engine-avatar-relaunch", [waitFor({ id: "home" }, 120_000)]);
      const still = await working("engine-avatar-still");
      const look = await moves(still.region, still.wide);
      void annotate(lookWords(look));
      expect(look.answer).toBe("still");
      expectPaint(still.at, screen(still.wide), pip!, lantern, [[30.6, 10.2, AVATAR_BALL]]);
    },
  );

  it(
    "on the engine: F-015 F-017 F-019: on iPhone, Home lifts no bot, not one named Clawtrate Main Bot either, and lists the bots by latest activity with their avatar, name, label and time, with previews in Recent",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const labels: Record<string, string> = {
        "Clawtrate Main Bot": "Chores",
        Clover: "Lawn",
        Basil: "Kitchen",
        Tansy: "Borders",
      };
      // What each is asked, which it notes back: each row's line is its own.
      const asks: Record<string, string> = {
        "Clawtrate Main Bot": "Sort the shed",
        Clover: "Mow the lawn",
        Basil: "Pick the herbs",
        Tansy: "Weed the borders",
      };
      const names = Object.keys(labels);
      // The engine makes a bot's id from its name: this one has the id a gateway's Main Bot has.
      const ids = await engineBots(url, credential, names, ENGINE_NOTER);
      expect(ids[0]).toBe(MAIN_BOT);
      for (const [i, name] of names.entries())
        await engineCommand(url, credential, "bot.update", { botId: ids[i], label: labels[name] });
      // Its task is the oldest, and the others' are made in an order of their own.
      for (const i of [0, 2, 3, 1])
        await engineTask(url, credential, ids[i]!, asks[names[i]!]!, `${names[i]}'s job`);
      // Each task answered, so no row's time or line moves after it is read.
      const tasks = await until("each task's reply", async () => {
        const all = await Promise.all(ids.map((id) => engineTasks(url, credential, id, 2)));
        return all.flat().every((task) => task.isMain || task.status === "done") ? all : null;
      });
      const newest = (list: readonly Task[]) =>
        [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]!;
      const order = names
        .map((name, i) => ({
          name,
          id: ids[i]!,
          label: labels[name]!,
          line: `Noted: ${asks[name]}`,
          tasks: tasks[i]!,
        }))
        .sort((a, b) => (newest(b.tasks).updatedAt ?? 0) - (newest(a.tasks).updatedAt ?? 0));
      expect(order.map((bot) => bot.name)).toEqual([
        "Clover",
        "Tansy",
        "Basil",
        "Clawtrate Main Bot",
      ]);
      launch({ fresh: true, engine: true });
      await steps("engine-home-rows", [
        waitFor({ id: "home" }, 120_000),
        ...order.flatMap((bot) => [
          waitFor({ id: `bot-${bot.id}`, text: `${lit(bot.name)}, 1 task.*` }, 60_000),
          notSee({ id: `bot-${bot.id}`, text: ".*, primary bot.*" }),
          see({ id: `bot-label-${bot.id}`, text: lit(bot.label) }),
          notSee({ id: `bot-preview-${bot.id}` }),
          see({ id: `bot-time-${bot.id}`, text: ".+" }),
        ]),
        // In order of their latest activity, newest first, the one named Clawtrate Main Bot too.
        ...order
          .slice(1)
          .map((bot, i) => see({ id: `bot-${bot.id}`, below: { id: `bot-${order[i]!.id}` } })),
        // No bot is lifted above the list, and the engine has no primary bot: no star.
        notSee({ id: "main-bot-face" }),
        notSee({ id: "primary-star" }),
      ]);
      // The app refreshes its display clock every 30 seconds: either side of midnight may show.
      const earliestClock = Date.now() - 30_000;
      const positions = await layout();
      const latestClock = Date.now();
      for (const bot of order) {
        const latest = newest(bot.tasks);
        const expectedTimes = [earliestClock, latestClock].map((now) =>
          rowTime(latest.updatedAt, now).replace(/\s+/g, " "),
        );
        const time = positions.get(`bot-time-${bot.id}`)?.[0]?.text.replace(/\s+/g, " ");
        expect(expectedTimes, `latest activity for ${bot.name}`).toContain(time);
        // Its main conversation, with nothing said in it, gives no line: the task's reply gives it.
        expect(plainPreview(newest(bot.tasks.filter((task) => !task.isMain)).preview)).toBe(
          bot.line,
        );
        const preview = positions.get(`recent-preview-${latest.key}`)?.[0]?.text;
        expect(preview).toBe(order.indexOf(bot) < 3 ? bot.line : undefined);
      }
      await shoot("engine-home");
    },
  );

  it(
    "on the engine: F-016 F-027 F-266 F-417 F-624: on iPhone, Home keeps Hide, Move and Edit order on this device for the engine, never Pin: a held bot's sheet says This device only, a swiped row shows Hide alone, and Hide moves the bot into Hidden bots, which Unhide brings back",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // The engine keeps no arrangement of the bots: this iPhone keeps its own, per engine, and
      // pins no bot there (#2379 item 58; `arrangementPlace` in src/presentation/bot-actions.ts).
      const names = ["Burdock", "Lovage"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const ids = await engineBots(url, credential, names);
      const rows = ids.map((id) => ({ id: `bot-${id}` }));
      const [row] = rows;
      const id = ids[0]!;
      const sheet = () => [
        ...holdUntilShown(row!, "Profile", `Hold ${names[0]}`),
        see("This device only"),
        see("Hide from sidebar"),
        see("Move to…"),
        notSee("Pin"),
        notSee("Unpin"),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-arrange-home", [
          waitFor({ id: "home" }, 120_000),
          ...rows.map((each) => waitFor(each, 60_000)),
          see({ id: "home-sort" }),
          notSee({ id: "hidden-toggle" }),
        ]);
        await steps("engine-arrange-swipe", [
          { swipe: { from: row!, direction: "LEFT" } },
          waitFor({ id: `swipe-hide-${id}`, text: "Hide" }, 10_000),
          notSee({ id: `swipe-pin-${id}` }),
          notSee({ id: `swipe-unpin-${id}` }),
        ]);
        await shoot("engine-arrange-swiped", "dark");
        // A tap on the row closes it and opens nothing.
        await steps("engine-arrange-swipe-closed", [
          tap(row!),
          waitGone({ id: `swipe-hide-${id}` }, 10_000),
        ]);
        await steps("engine-arrange-sheet", sheet());
        await shoot("engine-arrange-sheet", "dark");
        await steps("engine-arrange-hidden", [
          tap("Hide from sidebar"),
          waitGone(row!, 10_000),
          scrollTo({ id: "hidden-toggle" }, "DOWN"),
          tap({ id: "hidden-toggle" }),
          waitFor({ id: `unhide-${id}` }, 10_000),
          see(row!),
        ]);
        await shoot("engine-arrange-hidden", "dark");
        // At the largest text size: the sheet of the hidden bot, and Hidden bots open.
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-arrange-hidden-ax5", [still, waitFor({ id: `unhide-${id}` }, 20_000)]);
        await shoot("engine-arrange-hidden-ax5", "dark");
        await steps("engine-arrange-sheet-ax5", [
          ...holdUntilShown(row!, "Profile", `Hold ${names[0]}`),
          see("This device only"),
          see("Unhide"),
          notSee("Pin"),
        ]);
        await shoot("engine-arrange-sheet-ax5", "dark");
        await steps("engine-arrange-unhidden", [
          tap("Unhide"),
          waitGone({ id: "hidden-toggle" }, 10_000),
          waitFor(row!, 10_000),
        ]);
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-048 F-049 F-265: on iPhone, a held bot's Duplicate… keeps a refused name with its reason and opens the copy, Share… opens the share sheet with the bot's file, and New bot's Import a bot file… opens the import sheet",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const names = ["Vervain", "Orache"];
      onTestFinished(() => engineRemoveBots(url, credential, [...names, "Vervain two"]));
      const [vervain, orache] = await engineBots(url, credential, names);
      const row = { id: `bot-${vervain}` };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("bot-copy-home", [
          waitFor({ id: "home" }, 120_000),
          waitFor(row, 60_000),
          waitFor({ id: `bot-${orache}` }, 60_000),
        ]);
        await steps("bot-copy-menu", [
          ...holdUntilShown(row, "Duplicate…", "Hold Vervain"),
          see("Share…"),
        ]);
        await shoot("bot-copy-menu", "dark");
        // Another bot's name: the engine's reason under the field, and the name kept.
        await steps("bot-copy-refused", [
          tap("Duplicate…"),
          waitFor({ id: "duplicate-name", text: "Vervain copy" }, 20_000),
          typeInto("duplicate-name", "Orache"),
          tap({ id: "duplicate-send" }),
          waitFor(
            { id: "duplicate-error", text: lit("Another bot is already called Orache.") },
            30_000,
          ),
          see({ id: "duplicate-name", text: "Orache" }),
        ]);
        await shoot("bot-copy-duplicate-refused", "dark");
        await steps("bot-copy-made", [
          typeInto("duplicate-name", "Vervain two"),
          notSee({ id: "duplicate-error" }),
          tap({ id: "duplicate-send" }),
          waitFor({ id: "title-pill", text: "Vervain two" }, 60_000),
        ]);
        await shoot("bot-copy-opened", "dark");
        await steps("bot-copy-import", [
          tap({ id: "back", text: "Back to bots" }),
          waitFor({ id: "new-bot-open" }, 20_000),
          tap({ id: "new-bot-open" }),
          waitFor({ id: "new-bot-import" }, 20_000),
          tap({ id: "new-bot-import" }),
          waitFor({ id: "import-choose", text: lit("Choose file…") }, 20_000),
          see(lit("At most 5 MB. Reading it changes nothing here.")),
        ]);
        await shoot("bot-copy-import", "dark");
        await steps("bot-copy-share", [
          tap({ id: "import-cancel" }),
          waitGone({ id: "import-choose" }),
          waitFor(row, 20_000),
          ...holdUntilShown(row, "Share…", "Hold Vervain to share"),
          tap("Share…"),
          waitFor("Save to Files", SHARE_SHEET_MS),
        ]);
        await shoot("bot-copy-share-sheet", "dark");
        // Last: on iOS 27 the tap that closes the sheet also reaches Home under it.
        await steps("bot-copy-share-closed", [
          ...tapUntilGone({ point: "75%,11%" }, "Save to Files", "Tap outside the share sheet"),
        ]);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-673: a bot's whole draft can be copied, discarded and brought back on iPhone",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [quill] = await engineBots(url, credential, ["Quill"], ENGINE_DRAFTER);
      const [sorrel] = await engineBots(url, credential, ["Sorrel"]);
      const key = await engineTask(url, credential, quill!, "Draft a reply to Ivy", "Draft card");
      // The person's own marked draft stays text.
      const own = await engineTask(
        url,
        credential,
        sorrel!,
        "Draft post for Bluesky\n\nA draft I typed.\n\nEnd draft",
        "Own draft",
      );
      const draft = splitDrafts(ENGINE_DRAFT_REPLY).find((part) => part.type === "draft")!.draft;
      const body = draft.body;
      const count = draftLengthWords(draftLength(draft)!);
      const copy = { id: "draft-copy" };
      const discard = { id: "draft-discard" };
      const folded = { id: "draft-folded" };
      const card = { id: "draft-content", text: `.*${lit(body)}, ${lit(count)}` };
      /** Each message's emoji as the engine keeps them, by whose message and its words. */
      const reactions = async () =>
        (await engineReactions(url, credential, key)).map(({ role, text, reactions }) => ({
          role,
          draft: text === ENGINE_DRAFT_REPLY,
          reactions,
        }));
      const emoji = async () => (await reactions()).flatMap((message) => message.reactions);

      if (canUnfold) await duoPosture("folded");
      launch({ fresh: true, engine: true });
      await steps("engine-draft-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${quill}` }, 60_000),
        ...openBotTasks(quill!),
        waitFor({ id: `task-${key}` }),
        tap({ id: `task-${key}` }),
        waitFor(card, 120_000),
        waitFor(discard, 120_000),
        see(copy),
      ]);
      await shoot("engine-draft-card");

      setPasteboard("engine-draft-copy", "Before copying the draft");
      await steps("engine-draft-copy", [scrollTo(copy, "DOWN", TRANSCRIPT_SCROLL_MS), tap(copy)]);
      expect(pasteboard()).toBe(body);
      await steps("engine-draft-discard", [
        tap(discard),
        waitFor(folded),
        notSee({ id: "draft-card" }),
        notSee({ id: "reaction" }),
      ]);
      await shootPostures("engine-draft-discarded");
      await until(
        "the discard's reaction on the engine",
        async () => (await emoji()).length > 0 || null,
      );
      // On the bot's reply that holds the draft, and on no other message.
      expect(await reactions()).toEqual([
        { role: "person", draft: false, reactions: [] },
        { role: "bot", draft: true, reactions: [DRAFT_DISCARD_EMOJI] },
      ]);
      await steps("engine-draft-restore", [
        tap(folded),
        waitFor({ id: "draft-card" }),
        see({ text: "Draft, Reply on X, Discarded" }),
        scrollTo({ id: "draft-bring-back" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "draft-bring-back" }),
        waitFor(discard),
        notSee(folded),
      ]);
      await until(
        "the reaction gone from the engine",
        async () => (await emoji()).length === 0 || null,
      );

      await steps("engine-draft-user-stays-text", [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${quill}` }),
        ...backToBots(),
        waitFor({ id: `bot-${sorrel}` }, 60_000),
        ...openBotTasks(sorrel!),
        waitFor({ id: `task-${own}` }),
        tap({ id: `task-${own}` }),
        waitFor({ id: "turn-user", text: "(?s).*A draft I typed\\..*End draft.*" }),
        notSee({ id: "draft-card" }),
      ]);
    },
  );

  it(
    "on the engine: F-067: on iPhone, a reply opens its thread and a swipe down returns to the chat",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Aster"]));
      const [aster] = await engineBots(url, credential, ["Aster"], ENGINE_NOTER);
      const note = "Water the beds";
      const answer = `Noted: ${note}`;
      const reply = "And the pots";
      launch({ fresh: true, engine: true });
      await steps("engine-thread-reply", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${aster}` }, 60_000),
        tap({ id: `bot-${aster}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", note),
        tap({ id: "send" }),
        waitFor(lit(answer), 120_000),
        waitGone({ id: "stop" }, 60_000),
        { longPressOn: { text: lit(answer) } },
        waitFor("Select Text", 10_000),
        tap("Reply"),
        waitFor({ id: "reply-bar" }, 10_000),
        typeInto("composer-field", reply),
        tap({ id: "send" }),
        waitFor(lit(`Noted: ${reply}`), 120_000),
        waitFor({ id: "reply-quote" }, 60_000),
        tap({ id: "reply-quote" }),
        waitFor({ id: "thread-close" }, 10_000),
        see({ text: lit(answer) }),
        waitFor({ id: "thread-reply", text: lit(reply) }, 10_000),
        still,
      ]);
      await shoot("engine-thread");
      await steps("engine-thread-swipe", [
        { swipe: { start: "50%,12%", end: "50%,85%", duration: 400 } },
        waitGone({ id: "thread-close" }, 10_000),
        see({ id: "reply-quote" }),
      ]);
    },
  );

  it(
    "on the engine: F-243 F-260 F-283: on iPhone, holding a message can react, copy or add selected text to the composer, and the engine keeps the reaction and the quote",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const answer = "The disk is 61% full, and the backups ran at noon.";
      // A code block scrolls sideways in its bubble, and its content takes the hold.
      const code = "df -h /";
      const title = "Held message check";
      // Larkspur and its tasks go with the check, however it ends.
      onTestFinished(() => engineRemoveBots(url, credential, ["Larkspur"]));
      const [larkspur] = await engineBots(url, credential, ["Larkspur"], ENGINE_READER);
      await engineFile(url, credential, larkspur!, "memory/answer.md", answer);
      await engineFile(url, credential, larkspur!, "memory/code.md", `\`\`\`\n${code}\n\`\`\``);
      // What it reads back when a message names no note: the quote's turn.
      await engineFile(url, credential, larkspur!, "memory/notes.md", "Noted.");
      /** Resolves once the task's turns are over and it has `count` of the bot's messages. */
      const answered = (count: number) =>
        until(
          `Larkspur's reply ${count}`,
          async () => {
            const tasks = await engineTasks(url, credential, larkspur!, 2);
            if (tasks.find((each) => each.key === key)?.status !== "done") return null;
            const messages = await engineReactions(url, credential, key);
            return messages.filter((each) => each.role === "bot").length >= count || null;
          },
          120_000,
        );
      const key = await engineTask(url, credential, larkspur!, "Read me answer.md", title);
      await answered(1);
      await engineSend(url, credential, key, "Read me code.md");
      await answered(2);
      /** Each message's emoji as the engine keeps them, by whose message and its words. */
      const reactions = async () =>
        (await engineReactions(url, credential, key)).map(({ role, text, reactions }) => ({
          role,
          text,
          reactions,
        }));
      // Touch and hold the bot's message: the system's sheet with what applies.
      const holdAnswer = (name: string, choice: string) =>
        steps(name, [
          // The transcript's start above it: the message itself counts as in view under the header's band.
          scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
          { longPressOn: { text: lit(answer) } },
          waitFor("Select Text", 10_000),
          tap(choice),
        ]);
      launch({ fresh: true, engine: true });
      await steps("engine-held-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${larkspur}` }, 60_000),
        ...openBotTasks(larkspur!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "task-line", text: lit(title) }, 60_000),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ text: lit(answer) }, 60_000),
      ]);
      await steps("engine-held-menu", [
        { longPressOn: { text: lit(answer) } },
        waitFor("Select Text", 10_000),
        see("React"),
        see("Copy"),
        see("Cancel"),
      ]);
      await shoot("engine-held-menu");

      // Copy: the message's text, as it was written. A placeholder, read back first, makes a
      // Copy that did nothing fail the check.
      await steps("engine-held-menu-close", [tap("Cancel"), waitGone("Select Text", 10_000)]);
      await steps("engine-held-code", [
        ...scrollToChat({ text: lit(code) }, "DOWN", TRANSCRIPT_SCROLL_MS),
        { longPressOn: { text: lit(code) } },
        waitFor("Select Text", 10_000),
        tap("Cancel"),
        waitGone("Select Text", 10_000),
      ]);
      setPasteboard("engine-held-copy", "Clawtrate held message check: before Copy");
      await holdAnswer("engine-held-copy", "Copy");
      await steps("engine-held-copied", [
        waitGone("Select Text", 10_000),
        see({ id: "transcript" }),
      ]);
      expect(pasteboard()).toBe(answer);

      // React: a badge under the message with its count, kept by the engine on that message;
      // pressed again, it goes from both.
      const badge = reactionName({ emoji: "👍", count: 1, mine: true }, true);
      await holdAnswer("engine-held-react", "React");
      await steps("engine-held-reacted", [
        tap(".*Thumbs up"),
        waitFor({ id: "reaction", text: lit(badge) }, 30_000),
        notSee({ id: "reaction-refused" }),
      ]);
      await until(
        "the reaction on the answer on the engine",
        async () => (await reactions()).some((each) => each.reactions.length > 0) || null,
      );
      expect((await reactions()).filter((each) => each.reactions.length > 0)).toEqual([
        { role: "bot", text: answer, reactions: ["👍"] },
      ]);
      await shoot("engine-held-reacted");
      await steps("engine-held-unreacted", [
        tap({ id: "reaction", text: lit(badge) }),
        waitGone({ id: "reaction" }, 30_000),
      ]);
      await until(
        "the reaction gone from the engine",
        async () => (await reactions()).every((each) => each.reactions.length === 0) || null,
      );

      // Select Text: the text to select, and Add to Chat puts it in the composer as a quote, sent
      // as a block quote.
      await holdAnswer("engine-held-select", "Select Text");
      await steps("engine-held-selecting", [
        waitFor({ id: "select-text-field" }, 10_000),
        see({ id: "add-to-chat" }),
        see({ id: "select-copy" }),
      ]);
      await shoot("engine-held-select-text");
      await steps("engine-held-quoted", [
        tap({ id: "add-to-chat" }),
        waitGone({ id: "select-text-field" }, 10_000),
        waitFor({ id: "send" }, 10_000),
        tap({ id: "send" }),
        waitFor({ id: "sent-quote" }, 60_000),
      ]);
      const sent = await until("the quote on the engine", async () => {
        const texts = (await engineSent(url, credential, key)).map((each) => each.text);
        return texts.length === 3 ? texts : null;
      });
      expect(sent.map((text) => text.trim())).toEqual([
        "Read me answer.md",
        "Read me code.md",
        `> ${answer}`,
      ]);
      await shoot("engine-held-quote-sent");
      await answered(3);
    },
  );

  it(
    "on the engine: F-063 F-065: on iPhone, a task's chat opens on its title under the header band, puts a stamp before the first message and after a pause, shows your messages and the bot's as bubbles with the bot's markdown and tables that scroll sideways, and opens the run's activity to show its action lines",
    // Ten minutes between its two messages, on a runner four times slower than here.
    { tags: ["engine"], timeout: 60 * 60_000 },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // The links' listener, which the checks on a gateway start before them.
      if (!browser.listening) {
        await new Promise<void>((resolve, reject) => {
          browser.once("error", reject);
          browser.listen(0, "127.0.0.1", resolve);
        });
        const address = browser.address();
        if (!address || typeof address === "string") throw new Error("No browser fixture address");
        browserUrl = `http://127.0.0.1:${address.port}/clawtrate-link-check`;
      }
      const TITLE = "Disk almost full on the media box";
      const ASK =
        "The media box says the disk is 94% full. What is eating the space? Read me disk.md.";
      const LATER = `${LATER_NOTE} Read me links.md.`;
      const [rue] = await engineBots(url, credential, ["Rue"], ENGINE_READER);
      await engineFile(
        url,
        credential,
        rue!,
        "memory/disk.md",
        "Most of it is the **transcode cache**, old copies of films.\n\n- Films: 1.2 TB\n- Backups: 340 GB",
      );
      await engineFile(
        url,
        credential,
        rue!,
        "memory/links.md",
        [
          "Here are the notes.",
          WIDE_TABLE,
          HIDDEN_LINK,
          LOCAL_LINE,
          LOOKALIKE_HOST_LINE,
          MAIL_LINE,
          `[${lookalike().text}](${lookalike().url})`,
          browserUrl,
        ].join("\n\n"),
      );
      /** The stamp of a message sent between two moments: either minute may show. */
      const stampOf = (from: number, to: number) => `(?:${stampPattern(from)}|${stampPattern(to)})`;
      const askedFrom = Date.now();
      const key = await engineTask(url, credential, rue!, ASK, TITLE);
      const askedTo = Date.now();
      /** Resolves once the task's latest reply is the one that starts with `start`. */
      const answered = (start: string) =>
        until(
          `Rue's reply "${start}"`,
          async () => {
            const tasks = await engineTasks(url, credential, rue!, 2);
            const task = tasks.find((each) => each.key === key);
            return (task?.status === "done" && task.preview?.startsWith(start)) || null;
          },
          120_000,
        );
      await answered("Most of it");
      // The app counts a pause from the last message, Rue's reply, which is stored by now.
      const repliedAt = Date.now();
      // Joined through a proxy of the check's own, so the connection can be cut.
      const proxy = new Proxy(Number(new URL(url).port));
      await proxy.start();
      onTestFinished(() => proxy.stop());
      const through = new URL(url);
      through.port = String(proxy.port);
      launch({ fresh: true, engine: "joined" });
      const link = await engineLink(url, credential, through.host);
      await withSetupCode("engine-reading-join", link, () =>
        steps("engine-reading-join", [
          waitFor({ id: "welcome" }, 120_000),
          scrollTo({ id: "paste-setup-code" }, "DOWN"),
          tap({ id: "paste-setup-code" }),
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          waitFor({ id: `bot-${rue}` }, 120_000),
        ]),
      );
      const openTask = [
        ...openBotTasks(rue!),
        waitFor({ id: `bot-tasks-${rue}` }, 20_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "task-line", text: lit(TITLE) }, 60_000),
        // The title shows while the history still loads; the first message shows once it has.
        waitFor({ id: "turn-bot" }, 60_000),
      ];
      const backHome = [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${rue}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ];
      await steps("engine-read-disk", [
        ...openTask,
        // Short enough that, opened at its end, its start is in view too.
        see({ id: "stamp", text: stampOf(askedFrom, askedTo), below: { id: "transcript-start" } }),
        see(lit(ASK)),
        // The markdown is drawn, not shown as marks.
        notSee(".*\\*\\*.*"),
      ]);
      await shoot("engine-transcript");
      // Your bubble on the right in your colour, the bot's on the left in the raised fill.
      const at = await layout();
      const { width, user, bot } = chatBubbles(at);
      const pixel = screen(width);
      expect(near(pixel(user.x1 + 6, (user.y1 + user.y2) / 2), rgb(LIGHT["bubble-user"]))).toBe(
        true,
      );
      expect(near(pixel(bot.x1 + 6, (bot.y1 + bot.y2) / 2), rgb(LIGHT["bg-bubble"]))).toBe(true);

      // The status strip stays above the scroll view with the task's title below it.
      await proxy.cut();
      try {
        await steps("engine-strip-visible", [waitFor({ id: "status-strip" }, 60_000)]);
        const cut = await layout();
        const strips = cut.get("status-strip") ?? [];
        expect(strips).toHaveLength(1);
        expect(strips[0]!.y2).toBeLessThanOrEqual(cut.get("transcript")![0]!.y1);
        expect(cut.get("task-line")![0]!.y1).toBeGreaterThanOrEqual(strips[0]!.y2);
        await shoot("engine-transcript-strip");
      } finally {
        await proxy.restore();
      }
      // The app reconnects on its own; nothing is tapped that reconnecting takes away.
      const activity = { id: "run-line", text: "Worked.* · 2 actions.*" };
      await steps("engine-strip-gone", [
        waitGone({ id: "status-strip" }, 120_000),
        ...scrollToChat(activity, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap(activity),
        // The engine's agent reports its reads as commands: one line for both.
        scrollTo(
          { id: "action-line", text: "Commands · 2 calls, cat, ls.*" },
          "DOWN",
          TRANSCRIPT_SCROLL_MS,
        ),
        ...backHome,
      ]);

      // A pause of ten minutes since Rue's reply, then the table and the links.
      const wait = repliedAt + 10 * 60_000 + 30_000 - Date.now();
      if (wait > 0) await pause(wait);
      const laterFrom = Date.now();
      await engineSend(url, credential, key, LATER);
      const laterTo = Date.now();
      await answered("Here are the notes");
      // What a link shows beside its text is part of the link's own text. The listener is on
      // loopback, so each link to it says "this iPhone" there.
      const hiddenText = `${lit(HIDDEN_LINK_TEXT)}${beside("example\\.com")}`;
      const browserText = `${lit(browserUrl)}${beside("this iPhone")}`;
      await steps("engine-read-own", [
        ...openTask,
        // It opens at its end, the later reply's last link in view.
        waitFor(browserText, 20_000),
        scrollTo({ id: "stamp", text: stampOf(askedFrom, askedTo) }, "UP", TRANSCRIPT_SCROLL_MS),
        // Back up at its start, Jump to latest goes to the end, and goes.
        tap({ id: "jump-to-latest", text: `${lit(CONVERSATION_WORDS.jumpToLatest)}.*` }),
        waitFor(browserText, 20_000),
        waitGone({ id: "jump-to-latest" }, 20_000),
        scrollTo({ text: lit(LATER) }, "UP", TRANSCRIPT_SCROLL_MS),
        see({ id: "stamp", text: stampOf(laterFrom, laterTo) }),
        // The wide table: its far cell is beyond the bubble until the table is swiped.
        {
          scrollUntilVisible: {
            element: { id: "md-table" },
            direction: "DOWN",
            timeout: TRANSCRIPT_SCROLL_MS,
            visibilityPercentage: 90,
          },
        },
        notSee(lit(FAR_CELL)),
        {
          repeat: {
            while: { notVisible: lit(FAR_CELL) },
            // A swipe moves the table about a column; the far cell is in the ninth.
            times: 20,
            commands: [{ swipe: { from: { id: "md-table" }, direction: "LEFT", duration: 600 } }],
          },
        },
        see(lit(FAR_CELL)),
        // A swipe that scrolls the table never opens the message's menu.
        notSee("Select Text"),
      ]);
      await shoot("engine-transcript-table");
      // A link whose text is not its address names the host beside it, as part of the link.
      await steps("engine-read-own-rest", [
        scrollTo({ text: hiddenText }, "DOWN", TRANSCRIPT_SCROLL_MS),
      ]);
      // Touch and hold shows the full address, with Copy, and opens nothing.
      await steps("engine-hidden-link", [
        await transcriptLinkTap(new RegExp(`^${hiddenText}$`), "hold"),
        waitFor(lit(LINK_WORDS.outside), 10_000),
        see(lit("https://example.com/report")),
      ]);
      await shoot("engine-transcript-link-address");
      // A placeholder, read back first, makes a Copy that did nothing fail the check.
      setPasteboard("engine-hidden-link-copy", "Clawtrate link check: before Copy");
      await steps("engine-hidden-link-copy", [
        tap(lit(LINK_WORDS.copy)),
        waitGone(lit(LINK_WORDS.outside), 10_000),
        see({ id: "transcript" }),
      ]);
      expect(pasteboard()).toBe("https://example.com/report");
      await steps("engine-local-links", [
        // A link to the person's own network says so beside its host, and a look-alike host
        // shows in ASCII, even where the address is the text.
        scrollTo(
          { text: `Then sign in at .*${beside(lit(LOOKALIKE_HOST.ascii))}\\.` },
          "DOWN",
          TRANSCRIPT_SCROLL_MS,
        ),
        see({
          text: `Check the router's settings${beside(`${lit(ROUTER)}, your network`)} first\\.`,
        }),
      ]);
      await shoot("engine-transcript-links");
      const lookalikeText = `${lit(lookalike().text)}${beside(`${lit(new URL(browserUrl).host)}, this iPhone`)}`;
      await steps("engine-not-links", [
        // A mailto address is its text: a tap does nothing, and touch and hold shows no address,
        // only the message's own actions, which Cancel puts away.
        ...scrollToChat(
          { text: lit("Write to the team for a copy.") },
          "DOWN",
          TRANSCRIPT_SCROLL_MS,
        ),
        tap({ text: lit("Write to the team for a copy.") }),
        { longPressOn: { text: lit("Write to the team for a copy.") } },
        waitFor("Select Text", 10_000),
        notSee(lit(LINK_WORDS.outside)),
        tap("Cancel"),
        waitGone("Select Text", 10_000),
        see({ id: "transcript" }),
        scrollTo({ text: browserText }, "DOWN", TRANSCRIPT_SCROLL_MS),
        see({ text: lookalikeText }),
      ]);
      // Nothing so far, touch and hold included, has opened a link or reached the listener.
      expect(browserRequests).toBe(0);
      expect(running(SAFARI)).toBe(false);
      // The app's process as it leaves, to tell once it is back whether iOS ended it (#1109).
      const leftForNotes = leaving();
      // A link whose text is another address opens at once in the system browser: the listener
      // gets its GET, and Safari, which was not running before, now runs.
      await opensInSafari(
        { steps: "engine-open-hidden-link", what: "the link whose text is another address" },
        linkOnSimulator(
          new RegExp(`^${lookalikeText}$`),
          () => getsFor("/notes").length > 0,
          annotate,
        ),
      );
      expect(running(SAFARI)).toBe(true);
      expect(getsFor("/notes")).toEqual(withoutCredentials("/notes"));
      const plainNoProcess = activate({ checked: true });
      await backWhereItWas(
        "engine-back-for-plain",
        (name) => steps(name, [waitFor({ id: "transcript" }, 30_000), see(browserText)]),
        { ...leftForNotes, noProcess: plainNoProcess },
      );
      // An address written as itself opens at once the same way.
      const leftForCheck = leaving();
      await opensInSafari(
        { steps: "engine-open-link", what: "the link written as its address" },
        linkOnSimulator(
          new RegExp(`^${browserText}$`),
          () => getsFor("/clawtrate-link-check").length > 0,
          annotate,
        ),
      );
      expect(getsFor("/clawtrate-link-check")).toEqual(withoutCredentials("/clawtrate-link-check"));
      // Back from the browser, the app is where it was: at the end of the task, the link in view.
      const browserNoProcess = activate({ checked: true });
      await backWhereItWas(
        "engine-back-from-browser",
        (name) =>
          steps(name, [waitFor({ id: "transcript" }, 30_000), see(browserText), ...backHome]),
        { ...leftForCheck, noProcess: browserNoProcess },
      );
      // A GET that came after the check moved on, from a tap that took late, carried nothing either.
      expect(getsFor("/notes")).toEqual(withoutCredentials("/notes"));
      expect(getsFor("/clawtrate-link-check")).toEqual(withoutCredentials("/clawtrate-link-check"));
    },
  );

  it(
    "on the engine: on iPhone, long names: a long bot name, a long task title and a long routine name are whole in each row's accessible name, and at the largest text size each takes more than one line, breaking only at a space",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Each long name has one word longer than a line at the largest size: it ends in "…" there.
      const LONG_BOT = "Otto, the caretaker of Mediaboxbackupsandcertificates and more";
      const LONG_TITLE = "Disk almost full on Mediaboxbackupdrivefillinguptoo, and the backups";
      const LONG_ROUTINE = "Morning check of Certificatesbackupsandmediabox and more";
      // Short names in the same places, each one line at any size: the controls.
      const [otto, jo] = await engineBots(url, credential, [LONG_BOT, "Jo"]);
      const disk = await engineTask(
        url,
        credential,
        otto!,
        "What is eating the space?",
        LONG_TITLE,
      );
      const backup = await engineTask(url, credential, otto!, "Did the backup run?", "Log");
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: otto,
        name: LONG_ROUTINE,
        text: "Check the certificates and the backups.",
        schedule: { kind: "once", at: Date.now() + 30 * 24 * 3_600_000 },
        target: "new-task",
      });
      const routine = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId: routine });
      });
      /** Each element's height, and that it holds the whole string. */
      const heightOf = async (id: string, whole: string) => {
        const view = (await layout()).get(id)?.[0];
        expect(view?.text).toBe(whole);
        return view!.y2 - view!.y1;
      };
      launch({ fresh: true, engine: true });
      try {
        await steps("engine-long-home", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${otto}` }, 60_000),
          scrollTo({ id: `bot-${otto}` }, "DOWN"),
        ]);
        // At the usual size the accessible names are whole, whatever the rows show.
        const home = await layout();
        expect(home.get(`bot-${otto}`)?.[0]?.text.startsWith(`${LONG_BOT}, `)).toBe(true);
        await steps("engine-long-tasks", [
          ...openBotTasks(otto!),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          waitFor({ id: `task-${disk}` }),
        ]);
        const tasks = await layout();
        expect(tasks.get(`task-${disk}`)?.[0]?.text.startsWith(LONG_TITLE)).toBe(true);
        await shoot("engine-long-tasks");

        textSize("accessibility-extra-extra-extra-large");
        // At the largest size each long text wraps: taller than two lines of its control.
        await steps("engine-long-tasks-largest", [
          // The time is a line of its own under the title: the title alone in view can leave it
          // below the fold (#1238). The title in view in part is enough to read it.
          scrollTo({ id: `task-time-${disk}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        let reads = 0;
        let seen = "";
        const what = () => `the task rows at the largest size: read ${reads} times, last ${seen}`;
        await until(what, async () => {
          const at = await layout();
          reads += 1;
          seen = whereAre(at, `task-title-${disk}`, `task-time-${disk}`);
          const title = at.get(`task-title-${disk}`)?.[0];
          const time = at.get(`task-time-${disk}`)?.[0];
          return title && time && time.y1 >= title.y2 - 1 ? true : null;
        });
        const title = await heightOf(`task-title-${disk}`, LONG_TITLE);
        await steps("engine-long-control-title", [
          scrollTo({ id: `task-title-${backup}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        expect(title).toBeGreaterThan(1.8 * (await heightOf(`task-title-${backup}`, "Log")));
        await shoot("engine-long-tasks-largest");
        const routineRow = { id: `routine-${routine}` };
        await steps("engine-long-routine-largest", [
          // Routines is in the list's header, above the tasks. Just under the floating header it
          // counts as in view but isn't pressable: the list goes to its very top first.
          scrollTo({ id: "bot-routines" }, "UP", LARGEST_TEXT_SCROLL_MS),
          ...Array.from({ length: 3 }, (): Step => ({
            swipe: { start: "50%,35%", end: "50%,85%", duration: 400 },
          })),
          still,
          ...tapUntilShown({ id: "bot-routines" }, { id: "routines-title" }, "Open Routines"),
          // The header, with the long name, reaches past the middle of the screen, where a scroll
          // would start, so the swipes start under it.
          {
            repeat: {
              times: 12,
              while: { notVisible: routineRow },
              commands: [{ swipe: { start: "50%,90%", end: "50%,62%", duration: 450 } }, still],
            },
          },
        ]);
        const routines = await layout();
        expect(routines.get(`routine-${routine}`)?.[0]?.text.startsWith(LONG_ROUTINE)).toBe(true);
        await shoot("engine-routines-long-largest");
        await steps("engine-long-back-largest", [
          tap({ id: "back" }),
          waitFor({ id: `bot-tasks-${otto}` }),
          tap({ id: "back" }),
          waitFor({ id: "chat-more" }),
          see({ id: "title-pill", text: lit(LONG_BOT) }),
          tap({ id: "back", text: "Back to bots" }),
          waitFor({ id: "home" }, 20_000),
          // The long name may be taller than the screen: in view in part is enough to read it.
          {
            scrollUntilVisible: {
              element: { id: `bot-name-${otto}` },
              direction: "DOWN",
              timeout: LARGEST_TEXT_SCROLL_MS,
              visibilityPercentage: 10,
            },
          },
        ]);
        const name = await heightOf(`bot-name-${otto}`, LONG_BOT);
        await steps("engine-long-control-row", [
          scrollTo({ id: `bot-name-${jo}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        expect(name).toBeGreaterThan(1.8 * (await heightOf(`bot-name-${jo}`, "Jo")));
        await shoot("engine-home-long-largest");
      } finally {
        textSize("large");
      }
    },
  );

  it(
    "on the engine: hidden controls: a task has no Computer row, Settings no Home and chats, Usage only the limits, and the composer no skill to attach; a held message still offers Reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          await steps(`engine-hidden-composer-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${ada}` }, 60_000),
            // At the largest size the row's grey line wraps, and its middle, where a tap lands,
            // falls below the list.
            scrollTo({ id: `bot-${ada}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
            tap({ id: `bot-${ada}` }),
            waitFor({ id: "composer-field" }, 60_000),
            typeInto("composer-field", "/"),
            notSee({ text: ".*Your skill.*" }),
            notSee({ id: "skill-line" }),
            typeInto("composer-field", "Water the beds"),
            notSee({ id: "token-chip" }),
          ]);
          await shoot(`engine-hidden-composer-${tag}`, "dark");
          // Held, the bot's sent reply offers Reply, React and Copy: the engine keeps a reply's
          // reference. Sent once: Ada's second turn holds until it is stopped.
          if (tag === "default")
            await steps("engine-hidden-reply", [
              tap({ id: "send" }),
              waitFor(lit(ENGINE_REPLY), 120_000),
              waitGone({ id: "stop" }, 60_000),
              { longPressOn: { text: lit(ENGINE_REPLY) } },
              waitFor("Select Text", 10_000),
              see("Reply"),
              see("React"),
              see("Copy"),
              tap("Cancel"),
              waitGone("Select Text", 10_000),
            ]);
          await steps(`engine-hidden-task-${tag}`, [
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }, 20_000),
            notSee({ id: "phone-computer-row" }),
          ]);
          await shoot(`engine-hidden-task-${tag}`, "dark");
          launch({ engine: true });
          await steps(`engine-hidden-settings-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            ...openSettings,
            waitFor({ id: "usage-open" }),
            notSee({ id: "conversation-open" }),
            notSee({ text: "Chats" }),
          ]);
          await shoot(`engine-hidden-settings-${tag}`, "dark");
          await steps(`engine-hidden-usage-${tag}`, [
            tap({ id: "usage-open" }),
            waitFor({ id: "usage-screen" }, 20_000),
            waitFor({ text: "Limits" }, 20_000),
            notSee({ id: "usage-period-week" }),
            notSee({ id: "usage-all-total" }),
          ]);
          await shoot(`engine-hidden-usage-${tag}`, "dark");
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: sends a file: a picture and a Markdown file from Files go with a thread-link chip on one message, its card shows both, and the engine's message names the linked task",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const linked = await engineTask(engine.url, engine.credential, ada!, "Plan the roses");
      const key = await engineTask(engine.url, engine.credential, ada!, "Water the beds");
      // A picture and a file in Files' On My iPhone. Photos isn't used: adding to its library on a
      // fresh device didn't answer in five minutes on a hosted runner.
      const groups = simctlOnce([
        "get_app_container",
        env.device,
        "com.apple.DocumentsApp",
        "groups",
      ]);
      const local = groups
        .split("\n")
        .find((line) => line.startsWith("group.com.apple.FileProvider.LocalStorage"))
        ?.split("\t")[1]
        ?.trim();
      if (!local) throw new Error(`No On My iPhone folder in: ${groups}`);
      const notes = "# Roses\n\nPrune the climbers in March.\n";
      mkdirSync(join(local, "File Provider Storage"), { recursive: true });
      writeFileSync(join(local, "File Provider Storage", "roses.md"), notes);
      writeFileSync(
        join(local, "File Provider Storage", "garden.png"),
        encodePng({
          width: 8,
          height: 8,
          data: Uint8Array.from(Array.from({ length: 64 }, () => [...rgb("#2f9e44"), 255]).flat()),
        }),
      );
      // One file from Files' On My iPhone, as a person picks it.
      const fromFiles = (name: string): Step[] => [
        tap({ id: "attach" }),
        tap("Files"),
        // The Files picker is a system sheet that can take most of a minute on a hosted runner.
        waitFor("Browse", SHARE_SHEET_MS),
        tap("Browse"),
        waitFor("On My iPhone", 30_000),
        tap("On My iPhone"),
        waitFor(`${name}.*`, 30_000),
        tap(`${name}.*`),
        tap("Open"),
      ];
      const words = "Here are the plans";
      const task = { id: `task-${lit(key)}` };
      const card = (): Step[] => [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${ada}` }, 60_000),
        ...openBotTasks(ada!),
        waitFor(task, 60_000),
        tap(task),
        waitFor({ id: "composer-field" }, 60_000),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-send-open", card());
        await steps("engine-send-picture", [
          ...fromFiles("garden"),
          // The row's name and size are its child's words.
          waitFor("garden\\.png, .*", 30_000),
        ]);
        await steps("engine-send-file", [...fromFiles("roses"), waitFor("roses\\.md, .*", 30_000)]);
        await steps("engine-send-link", [
          typeInto("composer-field", "@Plan"),
          waitFor({ id: "composer-menu-row", text: "Plan the roses, Task, Ada" }, 30_000),
          tap({ id: "composer-menu-row", text: "Plan the roses, Task, Ada" }),
          waitFor({ id: "composer-task-chip" }),
          typeInto("composer-field", words),
          tap({ id: "send" }),
          waitFor({ id: "sent-picture", text: "Your picture: .*\\.png" }, 120_000),
          see({ id: "sent-file", text: "roses\\.md.*" }),
        ]);
        await shoot("engine-sent-files", "dark");
        // The message as the engine keeps it; which of the scripted replies answers it depends on
        // the turns before it, so none is waited for.
        const last = await until("the engine's stored message", async () => {
          const sent = await engineSent(engine.url, engine.credential, key);
          return sent.at(-1)?.text.includes(words) ? sent.at(-1)! : null;
        });
        expect(last.text).toContain(words);
        expect(last.files).toHaveLength(2);
        expect(last.files).toContain("roses.md");
        expect(last.links).toEqual([linked]);
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-sent-files-ax5", [
          ...card(),
          scrollTo({ id: "sent-picture", text: "Your picture: .*\\.png" }, "DOWN"),
        ]);
        await shoot("engine-sent-files-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: a bot's file and picture: a picture and a Markdown file the bot hands over show in the chat, the picture opens in the viewer and Save offers the file whole",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [fern] = await engineBots(engine.url, engine.credential, ["Fern"]);
      const key = await engineHandedFiles(engine.url, engine.credential, fern!);
      const task = { id: `task-${lit(key)}` };
      // VoiceOver's words for any picture a bot hands over: one here.
      const picture = { id: "bot-picture", text: "A picture the bot handed over" };
      const file = { id: "bot-file-info", text: "notes\\.md.*" };
      const open = (largest = false): Step[] => [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${fern}` }, 60_000),
        ...openBotTasks(fern!),
        waitFor(task, 60_000),
        tap(task),
        // At the largest size the hand-over is below the screen the chat opens on.
        ...(largest
          ? [waitFor({ id: "transcript" }, 60_000), scrollTo(picture, "DOWN")]
          : [
              waitFor(lit(ENGINE_HAND_OVER), 60_000),
              scrollTo(file, "DOWN"),
              waitFor(picture, 60_000),
            ]),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-bot-picture", open());
        await shoot("engine-bot-picture", "dark");
        await steps("engine-bot-picture-open", [
          tap(picture),
          waitFor({ id: "picture-viewer-close" }, 30_000),
        ]);
        await shoot("engine-bot-picture-open", "dark");
        // On iPhone a bot's file opens through Save: the share sheet holds the file the engine
        // gave, named and sized by iOS from the copy the app wrote.
        const save = { id: "bot-file-save", text: lit("Save notes.md") };
        await steps("engine-bot-file-open", [
          tap({ id: "picture-viewer-close" }),
          waitGone({ id: "picture-viewer-close" }, 20_000),
          // The chat's end, so the row is above the composer, not behind it, when it is pressed.
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitGone({ id: "jump-to-latest" }, 20_000),
          see(file),
          tap(save),
          waitFor("Save to Files", SHARE_SHEET_MS),
          waitFor("notes", SHARE_SHEET_MS),
          waitFor(`.* · ${HANDED["notes.md"].length} bytes`, SHARE_SHEET_MS),
        ]);
        await shoot("engine-bot-file-open", "dark");
        await steps("engine-bot-file-closed", [
          ...tapUntilGone({ point: "75%,11%" }, "Save to Files", "Tap outside the share sheet"),
          see(save),
        ]);
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-bot-picture-ax5", open(true));
        await shoot("engine-bot-picture-ax5", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: a bot's picture: Change picture saves a creature to the engine, the profile shows it, and the editor opens on it again after a relaunch",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const change = { id: "profile-change-picture", text: lit("Change Ada's picture") };
      const save = { id: "profile-edit-save" };
      const openProfile: Step[] = [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${ada}` }, 60_000),
        ...openBotTasks(ada!),
        waitFor({ id: `bot-tasks-${ada}` }, 20_000),
        tap({ id: "bot-name", text: "Ada" }),
        waitFor({ id: "bot-profile" }, 20_000),
        waitFor(change, 30_000),
      ];
      // A picker choice is a radio: iOS gives its state only in its words, never as `checked`.
      const chosen = (id: string) => ({ id, text: "radio button, checked" });
      // A row under the editor's header counts as in view before it can be pressed.
      const choose = (id: string): Step[] => [
        scrollTo({ id }, "DOWN"),
        ...tapUntilShown({ id }, chosen(id), id),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const [size, color] of [
          ["large", "pink"],
          ["accessibility-extra-extra-extra-large", "sky"],
        ] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          await steps(`engine-picture-edit-${tag}`, [
            ...openProfile,
            tap(change),
            waitFor(save, 20_000),
            ...choose("creature-lantern"),
            ...choose(`creature-${color}`),
            waitFor({ ...save, enabled: true }),
          ]);
          await shoot(`engine-picture-editor-${tag}`, "dark");
          await steps(`engine-picture-save-${tag}`, [
            scrollTo(save, "UP"),
            tap(save),
            waitGone(save, 60_000),
            see(change),
          ]);
          await until(
            "the engine holds the phone's creature",
            async () => {
              const saved = await enginePicture(engine.url, engine.credential, ada!);
              const choice = saved === null ? null : choiceFromPicture(saved);
              return choice?.family === "lantern" && choice.color === color;
            },
            60_000,
          );
          await shoot(`engine-picture-profile-${tag}`, "dark");
          // Read again from the engine: the editor opens on the saved creature.
          launch({ engine: true });
          await steps(`engine-picture-reopen-${tag}`, [
            ...openProfile,
            tap(change),
            waitFor(save, 20_000),
            scrollTo(chosen("creature-lantern"), "DOWN"),
            scrollTo(chosen(`creature-${color}`), "DOWN"),
            see({ ...save, enabled: false }),
          ]);
          await shoot(`engine-picture-reopened-${tag}`, "dark");
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: New bot's set-up ask: Create and set up makes the bot and its main task opens with the ask to set itself up for its job",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // One bot already, so New bot is the regular one, with its job and account.
      await engineBots(engine.url, engine.credential, ["Ada"]);
      const name = "Bea";
      const job = "Keeps my reading list.";
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        // At the largest size: the job field above the keyboard, and the accounts clear of Create.
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-new-bot-job-ax5", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: "new-bot-open" }, 60_000),
          tap({ id: "new-bot-open" }),
          typeInto("new-bot-name", name),
          // The name's Return goes on to the job field, as a person does.
          { pressKey: "Enter" },
          { inputText: job },
          see({ id: "new-bot-job", text: lit(job) }),
        ]);
        await shoot("engine-new-bot-job-ax5", "dark");
        const typing = await layout();
        const [field] = typing.get("new-bot-job")!;
        const [typingFoot] = typing.get("new-bot-foot")!;
        // Under the header, above the foot that sits on the keyboard, with Next whole in it.
        expect(field!.y1).toBeGreaterThanOrEqual(typing.get("new-bot-close")![0]!.y2);
        expect(field!.y2).toBeLessThanOrEqual(typingFoot!.y1);
        expect(typing.get("new-bot-next")![0]!.y2).toBeLessThanOrEqual(typingFoot!.y2);
        // A job taller than the room the keyboard leaves: as it grows a line at a time, the line
        // being typed stays above the foot.
        for (const [at, more] of [
          ["long", " It sorts new books by topic and reminds me each Sunday."],
          ["longer", " Then"],
          ["longest", " one more."],
        ] as const) {
          // Measured once the reveal's scroll has settled, as a person sees it.
          await steps(`engine-new-bot-job-ax5-${at}`, [{ inputText: more }, still]);
          const grown = await layout();
          const [tall] = grown.get("new-bot-job")!;
          expect(tall!.y2, `the job's last line, ${at}`).toBeLessThanOrEqual(
            grown.get("new-bot-foot")![0]!.y1,
          );
        }
        await shoot("engine-new-bot-job-ax5-long", "dark");
        // Back to the job the rest of the check sends.
        await steps("engine-new-bot-job-ax5-short", [
          { eraseText: 200 },
          { inputText: job },
          see({ id: "new-bot-job", text: lit(job) }),
        ]);
        await steps("engine-new-bot-account-ax5", [
          // The job field's Done puts the keyboard away.
          { pressKey: "Enter" },
          tap({ id: "new-bot-next" }),
          waitFor({ id: "new-bot-back" }, 60_000),
          // The page's own sentence says to choose; the foot's note to choose is left out here.
          notSee(lit("Choose an account.")),
        ]);
        await shoot("engine-new-bot-account-ax5", "dark");
        // The foot keeps to its share of the sheet, and the accounts scroll into reach above it.
        const picking = await layout();
        const [foot] = picking.get("new-bot-foot")!;
        expect(foot!.y2 - foot!.y1).toBeLessThanOrEqual(picking.get("new-bot")![0]!.y2 * 0.36);
        const codex = { id: "new-bot-account", text: ".*Codex.*" };
        await steps("engine-new-bot-account-chosen-ax5", [
          scrollTo(codex, "DOWN", LARGEST_TEXT_SCROLL_MS),
          tap(codex),
        ]);
        await shoot("engine-new-bot-account-chosen-ax5", "dark");
        const chosen = await layout();
        const [row] = chosen.get("new-bot-account")!.filter((box) => /Codex/.test(box.text));
        expect(row!.y2).toBeLessThanOrEqual(chosen.get("new-bot-foot")![0]!.y1);
        await steps("engine-new-bot-ax5-close", [
          tap({ id: "new-bot-back" }),
          tap({ id: "new-bot-close" }),
          waitGone({ id: "new-bot" }, 20_000),
        ]);
        textSize("large");
        await steps("engine-new-bot", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: "new-bot-open" }, 60_000),
          tap({ id: "new-bot-open" }),
          typeInto("new-bot-name", name),
          typeInto("new-bot-job", job),
          "hideKeyboard",
          // Its look is on this page too: the starter creature is kept.
          tap({ id: "new-bot-next" }),
          waitFor({ id: "new-bot-create", text: "Create and set up" }, 60_000),
          // The engine has no gateway to choose an account.
          notSee({ id: "new-bot-gateway-choice" }),
        ]);
        await shoot("engine-new-bot-account-default", "dark");
        await steps("engine-new-bot-create", [
          tap(".*Codex.*"),
          tap({ id: "new-bot-create", text: "Create and set up" }),
          waitGone({ id: "new-bot" }, 120_000),
          waitFor({ id: "transcript" }, 60_000),
          see({ id: "title-pill", text: lit(name) }),
          // On the engine the job is already the bot's own instructions: the ask is only this.
          waitFor({ text: `(?s).*${lit(MADE_SETUP_ASK)}.*` }, 90_000),
          notSee({ text: `(?s).*${lit("What you're for")}.*` }),
          notSee({ id: "ask-to-set-up" }),
          waitFor(lit(ENGINE_REPLY), 120_000),
        ]);
        await shoot("engine-new-bot-setup-ask-default", "dark");
        // The same chat at the largest size.
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-new-bot-ax5", [
          {
            runFlow: {
              when: { visible: { id: "jump-to-latest" } },
              commands: [tap({ id: "jump-to-latest" })],
            },
          },
          scrollTo({ text: `(?s).*${lit(MADE_SETUP_ASK)}.*` }, "UP", 60_000),
          notSee({ text: `(?s).*${lit("What you're for")}.*` }),
        ]);
        await shoot("engine-new-bot-setup-ask-ax5", "dark");
        // The composer's + sits on its one line, not under it.
        const composer = await layout();
        const [plus] = composer.get("attach")!;
        const [line] = composer.get("composer-field")!;
        expect(Math.abs((plus!.y1 + plus!.y2) / 2 - (line!.y1 + line!.y2) / 2)).toBeLessThan(8);
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-035: on iPhone, choosing a creature part or colour moves its ring and changes the large New bot picture",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // One bot already, so New bot is the regular one.
      onTestFinished(() => engineRemoveBots(url, credential, ["Woad"]));
      await engineBots(url, credential, ["Woad"]);
      launch({ fresh: true, engine: true });
      await steps("engine-creature-home", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "new-bot-open" }, 60_000),
      ]);
      await checkCreaturePreview();
    },
  );

  it(
    "on the engine: F-476 F-477: on iPhone, Settings › Providers lists each subscription with its state and the bots on it, renames an added one, and a bot opens",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Valerian"]));
      const [valerian] = await engineBots(url, credential, ["Valerian"]);
      // An added subscription of this check's own, beside the agent's default.
      const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-cold-frame-"));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const {
        made: [frame],
      } = await engineSubscription(url, credential, "Cold frame", home);
      onTestFinished(async () => void (await engineRemoveSubscription(url, credential, frame!)));
      const added = `provider-codex:${frame}`;
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      launch({ fresh: true, engine: true });
      await steps("engine-providers", [
        waitFor({ id: "home" }, 120_000),
        ...openSettings,
        scrollTo({ id: "providers-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "providers-open" }),
        waitFor({ id: "providers" }, 20_000),
        waitFor({ id: "provider-codex:codex", text: "Codex.*" }, 30_000),
        scrollTo({ id: `provider-bot-${valerian}`, text: "Valerian" }, "DOWN"),
        scrollTo({ id: added, text: ".*Cold frame.*" }, "DOWN"),
      ]);
      await shoot("engine-providers", "dark");
      await steps("engine-providers-rename", [
        tap({ id: `provider-rename-codex:${frame}` }),
        waitFor({ id: "provider-rename-field" }, 20_000),
        typeInto("provider-rename-field", "Glasshouse"),
        tap({ id: "provider-rename-done" }),
        waitFor({ id: added, text: ".*Glasshouse.*" }, 30_000),
      ]);
      await shoot("engine-providers-renamed", "dark");
      await steps("engine-providers-bot", [
        scrollTo({ id: `provider-bot-${valerian}` }, "UP"),
        tap({ id: `provider-bot-${valerian}` }),
        waitFor({ id: "composer-field" }, 60_000),
      ]);
      await shoot("engine-providers-bot", "dark");
    },
  );

  it(
    "on the engine: F-034 F-035 F-472 F-520 F-627: on iPhone, New bot asks what it is for, makes the bot with the chosen name, creature, job and account, sends its set-up ask once, and the profile changes the job, keeping a draft across a reconnect",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      const name = "Comfrey";
      const job = "Keeps my reading list and tells me what to read next.";
      onTestFinished(() => engineRemoveBots(url, credential, ["Chicory", name]));
      // One bot already, so New bot is the regular one, with its job and account; and the new
      // bot's name is free.
      await engineBots(url, credential, ["Chicory"]);
      await engineRemoveBots(url, credential, [name]);
      // A subscription of this check's own, beside the default and any an earlier check added:
      // with more than one that can answer, New bot chooses none by itself.
      const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-hedgerow-"));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const {
        made: [hedgerow],
      } = await engineSubscription(url, credential, "Hedgerow", home);
      onTestFinished(async () => void (await engineRemoveSubscription(url, credential, hedgerow!)));
      launchThrough();
      await steps("engine-new-bot-job-required", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "new-bot-open" }, 60_000),
        tap({ id: "new-bot-open" }),
        still,
        typeInto("new-bot-name", name),
        "hideKeyboard",
        tap({ id: "new-bot-next" }),
        see({ id: "new-bot-job-error", text: lit(NEEDS_A_JOB) }),
      ]);
      await shoot("engine-new-bot-job-required");
      await steps("engine-new-bot-job-given", [
        typeInto("new-bot-job", job),
        { pressKey: "Enter" },
        notSee({ id: "new-bot-job-error" }),
      ]);
      // The joined phone has the engine's full access: there is no access to ask for, and no
      // gateway to choose an account.
      await steps("engine-new-bot-look", [
        scrollTo({ id: "new-bot-picture" }, "UP"),
        tap({ id: "new-bot-picture" }),
        scrollTo({ id: "creature-shellfolk" }, "DOWN"),
        tap({ id: "creature-shellfolk" }),
        scrollTo({ id: "creature-black" }, "DOWN"),
        tap({ id: "creature-black" }),
        tap({ id: "new-bot-next" }),
        waitFor({ id: "new-bot-create", text: "Create and set up" }, 60_000),
        notSee({ id: "new-bot-access-ask" }),
        notSee({ id: "new-bot-gateway-choice" }),
      ]);
      await shoot("engine-new-bot-account");
      const account = { id: "new-bot-account", text: ".*Hedgerow.*" };
      // The engine makes the bot with its name, picture and job in one command, so there is no
      // Finish; it sends the set-up ask by itself, on the engine the job is the bot's own already.
      await steps("engine-new-bot-create", [
        scrollTo(account, "DOWN"),
        tap(account),
        tap({ id: "new-bot-create", text: "Create and set up" }),
        waitGone({ id: "new-bot" }, 120_000),
        waitFor({ id: "transcript" }, 60_000),
        see({ id: "title-pill", text: lit(name) }),
        notSee({ id: "new-bot-finish" }),
        waitFor({ text: `(?s).*${lit(MADE_SETUP_ASK)}.*` }, 90_000),
        notSee({ id: "ask-to-set-up" }),
        waitFor({ id: "turn-bot" }, 120_000),
      ]);
      await shoot("engine-new-bot-first-message");
      const made = await engineBotNamed(url, credential, name);
      // The bot runs on the subscription tapped, not the agent's default.
      expect(made.subscription).toBe(hedgerow);
      expect(made.job).toBe(job);
      const main = (await engineTasks(url, credential, made.id)).find((task) => task.isMain)!;
      expect((await engineSent(url, credential, main.key)).map((sent) => sent.text)).toEqual([
        MADE_SETUP_ASK,
      ]);
      const avatar = (await enginePicture(url, credential, made.id)) ?? "";
      expect(choiceFromPicture(avatar)).toEqual(firstChoice("shellfolk", "black"));
      const png = Buffer.from(avatar.split(",")[1] ?? "", "base64");
      // The phone draws the picture at the screen's scale, so its side is a whole number of
      // points near 128 pixels (126 on a 3x screen); the desktop's is exactly 128 (#1430).
      const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      expect(width).toBe(height);
      expect(Math.abs(width - 128)).toBeLessThanOrEqual(3);

      const changed = "Keeps my reading list and notes.";
      const draft = "Keeps my reading list";
      await steps("engine-new-bot-job-settings", [
        tap({ id: "back", text: "Back to bots" }),
        waitFor({ id: `bot-${made.id}` }),
        ...openBotTasks(made.id),
        tap({ id: "bot-name", text: lit(name) }),
        // The job is below the profile header. Scrolling while it loads can carry it offscreen.
        waitFor({ id: "bot-job-value", text: lit(job) }, 30_000),
        tap({ id: "bot-job-change" }),
        typeInto("bot-job-field", draft),
      ]);
      // The connection drops while the draft is open, and the bot gets a label the phone can't
      // hear of then: once the profile shows it, the phone has read the engine again, and the
      // draft is still there, unsaved.
      const label = "Bookshelf";
      await link.cut();
      try {
        await engineCommand(url, credential, "bot.update", { botId: made.id, label });
      } finally {
        await link.restore();
      }
      await steps("engine-new-bot-job-restored", [
        waitFor({ text: lit(label) }, 120_000),
        waitFor({ id: "bot-job-field", text: lit(draft) }, 60_000),
      ]);
      expect((await engineBotNamed(url, credential, name)).job).toBe(job);
      await shoot("engine-new-bot-job-restored");
      await steps("engine-new-bot-job-save", [
        typeInto("bot-job-field", changed),
        { pressKey: "Enter" },
        tap({ id: "bot-job-save" }),
        waitFor({ id: "bot-job-value", text: lit(changed) }, 30_000),
      ]);
      expect((await engineBotNamed(url, credential, name)).job).toBe(changed);
      await shoot("engine-new-bot-job-saved");
    },
  );

  it(
    "on the engine: made and rename lines: a bot's turn makes a bot and renames itself; the chat shows each line with its buttons at both text sizes, Undo puts the old name back, and Open shows the new bot's whole job before its set-up ask",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [hazel] = await engineBots(url, credential, ["Hazel"]);
      await engineMadeLines(url, credential, hazel!);
      const { name: made, job } = ENGINE_MADE;
      const line = (words: string) => ({ id: "bot-line-words", text: lit(words) });
      // The made line names its maker as the bot is called now: after its rename.
      const madeLine = line(`${ENGINE_RENAMED} made ${made}.`);
      const renameLine = line(`Hazel renamed itself to ${ENGINE_RENAMED}.`);
      const undoName = { id: "rename-line-undo", text: lit("Undo: back to Hazel") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-made-lines", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${hazel}` }, 60_000),
          // Its main conversation, where a bot makes a bot.
          tap({ id: `bot-${hazel}` }),
          waitFor({ id: "transcript" }, 60_000),
          {
            runFlow: {
              when: { visible: { id: "jump-to-latest" } },
              commands: [tap({ id: "jump-to-latest" })],
            },
          },
          scrollTo(madeLine, "UP", 60_000),
          see({ id: "made-line-job" }),
          see({ id: "made-line-open", text: "Open" }),
          see({ id: "made-line-undo", text: "Undo" }),
          scrollTo(renameLine, "DOWN"),
          see(undoName),
        ]);
        await shoot("engine-made-lines-default", "dark");
        // The largest size: nothing is cut, and the buttons wrap under each sentence.
        textSize("accessibility-extra-extra-extra-large");
        await steps("engine-made-line-ax5", [
          scrollTo(madeLine, "UP", 60_000),
          scrollTo({ id: "made-line-undo", text: "Undo" }, "DOWN"),
        ]);
        await shoot("engine-made-line-ax5", "dark");
        await steps("engine-rename-line-ax5", [scrollTo(undoName, "DOWN", 60_000)]);
        await shoot("engine-rename-line-ax5", "dark");
        textSize("large");
        // Undo puts the old name back, on every device: the line says so, with no button left.
        await steps("engine-rename-undone", [
          scrollTo(undoName, "DOWN", 60_000),
          tap(undoName),
          waitFor(line("Back to Hazel."), 60_000),
          notSee({ id: "rename-line-undo" }),
          see({ id: "title-pill", text: "Hazel" }),
        ]);
        await shoot("engine-rename-undone", "dark");
        // Open: the new bot's conversation shows its whole job, then asks it to set itself up.
        await steps("engine-made-open", [
          // Its maker is Hazel again now.
          scrollTo(line(`Hazel made ${made}.`), "UP", 60_000),
          tap({ id: "made-line-open" }),
          waitFor({ id: "title-pill", text: lit(made) }, 60_000),
          waitFor({ id: "setup-ask-job" }, 60_000),
          see({ text: lit(JOB_ROW) }),
          see({ text: `(?s).*${lit(job.slice(-40))}` }),
          see({ id: "ask-to-set-up", text: lit(`Ask ${made} to set up`) }),
        ]);
        await shoot("engine-made-open", "dark");
        await steps("engine-made-asked", [
          tap({ id: "ask-to-set-up" }),
          waitFor({ text: `(?s).*${lit(MADE_SETUP_ASK)}.*` }, 90_000),
          notSee({ text: `(?s).*${lit("What you're for")}.*` }),
        ]);
        await shoot("engine-made-asked", "dark");
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: skill lines and marks: a chat shows what the bot's skills left as it was, a line for each and one for the rest; the \"/\" menu marks the bot's own skill with its name and \"'s own\" at both text sizes, and the agent's skill and command not at all, and a chosen skill's chip reads Skill",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // Long enough that the largest text size cuts it in the mark.
      const name = "Wilhelmina Featherstonehaugh";
      const [bot] = await engineBots(engine.url, engine.credential, [name]);
      const key = await engineSkills(engine.url, engine.credential, bot!);
      const task = { id: `task-${lit(key)}` };
      // VoiceOver's words for each row: the bot's own skill marked, the agent's rows not.
      const own = {
        id: "composer-menu-row",
        text: lit(`/${OWN_SKILL}, ${name}'s own, Turn the compost heap.`),
      };
      const agentSkill = { id: "composer-menu-row", text: lit("/weeding, Pull the weeds.") };
      const agentCommand = { id: "composer-menu-row", text: lit("/review, Review the changes") };
      const chip = { id: "token-chip", text: lit(`Skill, /${OWN_SKILL}`) };
      // The last of the five lines a turn says, by its path, and the one that counts the rest.
      const last = SKILLS_IN_THE_WAY[4]!;
      const inTheWay = {
        id: "engine-line",
        text: lit(
          `The skill "${last}" isn't set up: something at .claude/skills/${last} is in the way. It was left as it is.`,
        ),
      };
      const more = { id: "engine-line", text: lit("1 more couldn't be set up.") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          await steps(`engine-skill-lines-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${bot}` }, 60_000),
            ...openBotTasks(bot!),
            waitFor(task, 60_000),
            tap(task),
            waitFor({ id: "composer-field" }, 60_000),
            // At the largest size the chat can open above its newest rows.
            { tapOn: { id: "jump-to-latest", optional: true } },
            waitGone({ id: "jump-to-latest" }, 20_000),
            waitFor(more, 60_000),
            see(inTheWay),
          ]);
          await shoot(`engine-skill-lines-${tag}`, "dark");
          if (size !== "large") {
            // At this size one line fills the screen and its start is under the header: it is
            // brought down to just below the header, slowly, so the chat doesn't glide on.
            const boxes = await layout();
            const header =
              boxes.get("chat-header-overlay")?.[0] ?? boxes.get("chat-header-compact")?.[0];
            const line = boxes
              .get("engine-line")
              ?.find(({ text }) => typeof text === "string" && text.includes(`skills/${last} `));
            if (!header || !line)
              throw new Error("The header or the last skill line isn't on screen.");
            const x = Math.round((line.x1 + line.x2) / 2);
            const from = Math.round(header.y2 + 40);
            const to = Math.round(from + Math.max(0, header.y2 + 12 - line.y1));
            await steps("engine-skill-lines-ax5-scroll", [
              { swipe: { start: `${x},${from}`, end: `${x},${to}`, duration: 1500 } },
              still,
              see(inTheWay),
            ]);
            await shoot("engine-skill-lines-ax5-start", "dark");
          }
          await steps(`engine-skill-marks-${tag}`, [
            typeInto("composer-field", "/"),
            waitFor(own, 60_000),
            // At the largest size the list shows only its first row; the agent's are below it.
            ...(size === "large" ? [see(agentSkill), see(agentCommand)] : []),
            notSee({ id: "composer-menu-row", text: `/weeding, .*${lit("'s own")}.*` }),
            notSee({ id: "composer-menu-row", text: `/review, .*${lit("'s own")}.*` }),
          ]);
          if (size !== "large") {
            // The heading fills the list at this size: the row is brought up to the list's top,
            // within the list, so its mark shows.
            const boxes = await layout();
            const list = boxes.get("composer-menu-list")?.[0];
            const row = boxes
              .get("composer-menu-row")
              ?.find(({ text }) => typeof text === "string" && text.startsWith(`/${OWN_SKILL},`));
            if (!list || !row) throw new Error("The menu or its own skill's row isn't on screen.");
            const x = Math.round((list.x1 + list.x2) / 2);
            const from = Math.round(list.y2 - 8);
            const to = Math.round(Math.max(list.y1 + 8, from - (row.y1 - list.y1)));
            await steps("engine-skill-marks-ax5-scroll", [
              { swipe: { start: `${x},${from}`, end: `${x},${to}`, duration: 900 } },
              still,
              see(own),
            ]);
          }
          await shoot(`engine-skill-marks-${tag}`, "dark");
          if (size !== "large") continue;
          await steps("engine-skill-chip", [
            ...tapUntilShown(own, chip, "Choose the bot's own skill"),
            notSee({ id: "composer-menu" }),
          ]);
          await shoot("engine-skill-chip", "dark");
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: not available yet: Usage shows each subscription's limits and Task details its files, neither with Try again; a main conversation's name shows once; the Model row lists the engine's models, saves a choice and shows fast mode; a long address wraps and a refused scanned code offers Scan a setup code",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const ada = (await engineBots(engine.url, engine.credential, ["Ada"]))[0]!;
      const work = mkdtempSync(join(tmpdir(), "clawtrate-ios-work-"));
      const retries = [notSee("Try again"), notSee({ id: "task-files-error" })];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        // A second subscription of Ada's agent, with no limits; Ada's own says them on its reply.
        await engineSubscription(engine.url, engine.credential, "Work", work);
        const task = await engineTask(engine.url, engine.credential, ada, "Water the beds");
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          await steps(`engine-not-yet-main-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${ada}` }, 60_000),
            tap({ id: `bot-${ada}` }),
            waitFor({ id: "composer-field" }, 60_000),
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }, 20_000),
            scrollTo({ text: "No files yet" }, "DOWN"),
            ...retries,
            notSee({ id: "task-files-not-yet" }),
          ]);
          await shoot(`engine-not-yet-main-${tag}`, "dark");
          // The bot's own model runs fast; the other one can't, so its switch goes.
          await steps(`engine-not-yet-model-${tag}`, [
            scrollTo({ id: "task-model-row" }, "UP"),
            tap({ id: "task-model-row" }),
            waitFor({ id: "task-model-page" }, 20_000),
            see({ id: "task-model-choice", text: "Garden Small" }),
            scrollTo({ id: "task-fast-mode" }, "DOWN"),
          ]);
          await shoot(`engine-not-yet-model-${tag}`, "dark");
          if (tag === "default") {
            await steps("engine-not-yet-model-saved", [
              scrollTo({ id: "task-model-choice", text: "Garden Small" }, "UP"),
              tap({ id: "task-model-choice", text: "Garden Small" }),
              waitFor({ id: "task-model-row", text: ".*Garden Small.*" }, 30_000),
              tap({ id: "task-model-row" }),
              waitFor({ id: "task-model-page" }, 20_000),
              notSee({ id: "task-fast-mode" }),
              tap({ id: "task-model-choice", text: "Garden Large" }),
              waitFor({ id: "task-model-row", text: ".*Garden Large.*" }, 30_000),
            ]);
            await shoot("engine-not-yet-model-saved", "dark");
          }
          launch({ engine: true });
          await steps(`engine-not-yet-task-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            ...openBotTasks(ada),
            waitFor({ id: `task-${task}` }, 60_000),
            tap({ id: `task-${task}` }),
            waitFor(lit(ENGINE_REPLY), 120_000),
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }, 20_000),
            see({ text: "Ada" }),
            scrollTo({ id: "task-folder-row", text: ".*Ada.s workspace.*" }, "DOWN"),
            ...retries,
            notSee({ id: "task-files-not-yet" }),
          ]);
          await shoot(`engine-not-yet-task-${tag}`, "dark");
          launch({ engine: true });
          await steps(`engine-not-yet-usage-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            ...openSettings,
            waitFor({ id: "usage-open" }),
            tap({ id: "usage-open" }),
            waitFor({ id: "usage-screen" }, 20_000),
            waitFor({ text: "Limits" }, 20_000),
            waitFor({ text: "Codex.s .*limit: 42% used.*" }, 20_000),
            scrollTo({ text: "Codex.s .*limit: 18% used.*" }, "DOWN"),
            // Another check's silent subscription may be listed with it, in the same line.
            scrollTo({ text: "No limits reported for .*Work.*" }, "DOWN"),
            notSee({ id: "usage-limits-retry" }),
            notSee({ id: "usage-limits-not-yet" }),
          ]);
          await shoot(`engine-not-yet-usage-${tag}`, "dark");
        }
        // The joining screens at the largest size: an address as long as a tailnet name wraps
        // whole, and a scanned code the engine refuses offers another scan.
        const host = "garden-mac.home.example.net";
        const enter = (link: string): Step[] => [
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          waitFor({ id: "review-setup-code", enabled: true }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
        ];
        const fromScan: Step[] = [
          waitFor({ id: "welcome" }, 120_000),
          scrollTo({ id: "scan-setup-code" }, "DOWN"),
          tap({ id: "scan-setup-code" }),
          // A Simulator with a camera asks for it first; either way the code is typed.
          {
            runFlow: {
              when: { visible: { text: "Don.t Allow" } },
              commands: [tap({ text: "Don.t Allow" })],
            },
          },
          {
            runFlow: {
              when: { visible: { id: "scan-setup-code-paste" } },
              commands: [tap({ id: "scan-setup-code-paste" })],
            },
          },
          waitFor({ id: "setup-code-paste" }, 20_000),
          scrollTo({ id: "setup-code-field" }, "DOWN"),
        ];
        launch({ fresh: true, engine: "joined" });
        await steps("engine-not-yet-long-host", [
          ...fromScan,
          ...enter(`clawtrate://pair?host=${host}&code=ABCDEFGHIJKLMNOPQRST`),
          scrollTo({ id: "setup-code-back" }, "UP"),
          see(lit(SETUP_CODE_WORDS.connectTo(host))),
        ]);
        await shoot("engine-not-yet-long-host-ax5", "dark");
        await steps("engine-not-yet-refused", [
          tap({ id: "setup-code-back" }),
          waitFor({ id: "setup-code-paste" }, 20_000),
          scrollTo({ id: "setup-code-field" }, "DOWN"),
          ...enter(refusedLink(engine.url)),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          {
            scrollUntilVisible: {
              element: { id: "setup-code-problem" },
              direction: "DOWN",
              visibilityPercentage: 10,
              timeout: 60_000,
            },
          },
          scrollTo({ text: lit(SETUP_CODE_WORDS.scan) }, "DOWN"),
          notSee("Try again"),
        ]);
        await shoot("engine-not-yet-refused-ax5", "dark");
        await steps("engine-not-yet-scan-again", [
          tap({ text: lit(SETUP_CODE_WORDS.scan) }),
          {
            runFlow: {
              when: { visible: { text: "Don.t Allow" } },
              commands: [tap({ text: "Don.t Allow" })],
            },
          },
          // The scanner opens again; with no camera it falls back at once, and says why.
          {
            runFlow: {
              when: { visible: { id: "scan-setup-code-paste" } },
              commands: [tap({ id: "scan-setup-code-paste" })],
            },
          },
          waitFor({ id: "setup-code-paste" }, 20_000),
          notSee({ id: "setup-code-problem" }),
        ]);
      } finally {
        rmSync(work, { recursive: true, force: true });
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: the bot profile: fast mode saves with no failure, the instruction and skills show, a skill's card has its text or says it is the agent's, Usage says the silent limits in one line, Task details names the models, Routines opens on the engine's list, and a long reply is whole with no Show all",
    // Two whole passes, standard and largest: on a hosted runner that is past the usual 45 minutes,
    // as the gateway's bot profile check is.
    { tags: ["engine"], timeout: 60 * 60_000 },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // A bot whose agent replies at length and says its skills once its first turn starts.
      const ada = (await engineBots(url, credential, ["Ada"], ENGINE_TALKER))[0]!;
      await engineInstruction(url, credential, ada, "AGENTS.md", "Water the beds at dawn.");
      // Of its two skills, "prune" is in its own folder, and "seed" is its agent's.
      await engineSkill(url, credential, ada, "prune", "Cut each stem back to the second bud.");
      const task = await engineTask(url, credential, ada, "Water every bed");
      const spare = mkdtempSync(join(tmpdir(), "clawtrate-ios-spare-"));
      await engineSubscription(url, credential, "Spare", spare);
      const fast = { id: "bot-fast-mode" };
      // The profile's very top. Scrolling up stops once the name counts as in view, which it can
      // do under the header; two more swipes down take it to the top, where they only bounce.
      const pullDown: Step = { swipe: { start: "50%,35%", end: "50%,85%", duration: 400 } };
      const profileTop: Step[] = [
        scrollTo({ id: "profile-name" }, "UP", SETTINGS_SCROLL_MS),
        pullDown,
        pullDown,
        still,
      ];
      const openTask: Step[] = [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${ada}` }, 60_000),
        ...openBotTasks(ada),
        waitFor({ id: `task-${task}` }, 60_000),
        tap({ id: `task-${task}` }),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          // The long reply is whole: its last words show, Show all doesn't, and Select text has
          // every word.
          await steps(`engine-profile-long-${tag}`, [
            ...openTask,
            // At the largest size the chat opens above the reply: to its end first.
            waitFor({ id: "transcript" }, 60_000),
            {
              runFlow: {
                when: { visible: { id: "jump-to-latest" } },
                commands: [tap({ id: "jump-to-latest" })],
              },
            },
            scrollTo({ text: lit(ENGINE_LONG_END) }, "DOWN", TRANSCRIPT_SCROLL_MS),
            notSee({ id: "reply-show-all" }),
            notSee({ id: "reply-ellipsis" }),
            { longPressOn: { text: lit(ENGINE_LONG_END) } },
            waitFor("Select Text", 10_000),
            tap("Select Text"),
            waitFor({ id: "select-text-field" }, 20_000),
          ]);
          await shoot(`engine-profile-long-${tag}`, "dark");
          setPasteboard(`engine-profile-select-${tag}`, "Before Select text");
          await steps(`engine-profile-select-${tag}`, [
            tap({ id: "select-copy" }),
            tap({ id: "select-text-done" }),
          ]);
          await until("Select text has the whole reply", async () =>
            pasteboard() === ENGINE_LONG_REPLY ? true : null,
          );
          // Task details: the model by its name, its picker with the agent's default first.
          await steps(`engine-profile-model-row-${tag}`, [
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }, 20_000),
            waitFor({ id: "task-model-row", text: lit("Model, Codex's default") }, 30_000),
          ]);
          await shoot(`engine-profile-model-row-${tag}`, "dark");
          await steps(`engine-profile-picker-${tag}`, [
            tap({ id: "task-model-row" }),
            waitFor({ id: "task-model-page" }, 20_000),
            see({ id: "task-model-choice", text: lit("Codex's default, Garden Large today") }),
            see({ id: "task-model-choice", text: "Garden Large" }),
            see({ id: "task-model-choice", text: "Garden Small" }),
            notSee({ text: ".*garden-.*" }),
            scrollTo({ id: "task-model-inherit" }, "DOWN"),
            see({ id: "task-model-inherit", text: lit("Use Ada's own") }),
          ]);
          await shoot(`engine-profile-picker-${tag}`, "dark");
          // The bot's profile: fast mode on, once, and on again after a fresh launch.
          launch({ fresh: true, engine: true });
          await steps(`engine-profile-open-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${ada}` }, 60_000),
            ...openBotTasks(ada),
            waitFor({ id: `bot-tasks-${ada}` }, 20_000),
            tap({ id: "bot-name", text: "Ada" }),
            waitFor({ id: "bot-profile" }, 20_000),
            // Below "What it's for" at the largest text size, so the row is scrolled to first; its
            // value reads "Not reported" until the bot's settings arrive, so it is waited for there.
            scrollTo({ id: "profile-model-value" }, "DOWN", SETTINGS_SCROLL_MS),
            waitFor({ id: "profile-model-value", text: lit("Codex's default") }, 30_000),
            scrollTo(fast, "DOWN", SETTINGS_SCROLL_MS),
            still,
            waitFor({ ...fast, enabled: true }, 30_000),
          ]);
          if (tag === "default")
            await steps("engine-profile-fast-on", [
              see({ ...fast, checked: false }),
              await tapFastSwitch(fast.id),
            ]);
          await steps(`engine-profile-fast-${tag}`, [
            waitFor({ ...fast, checked: true, enabled: true }, 30_000),
            see({ id: "bot-fast-mode-line", text: lit(FAST_MODE_COST) }),
            notSee({ text: "Couldn.t change fast mode.*" }),
          ]);
          await shoot(`engine-profile-fast-${tag}`, "dark");
          await steps(`engine-profile-skills-${tag}`, [
            scrollTo({ id: "profile-AGENTS.md" }, "DOWN", SETTINGS_SCROLL_MS),
            see({ id: "profile-SOUL.md" }),
            scrollTo({ text: lit("seed, Sows the next row.") }, "DOWN", SETTINGS_SCROLL_MS),
            see({ text: lit("prune, Cuts back what has overgrown.") }),
            notSee({ text: ".*review.*" }),
            notSee({ text: "Status unavailable.*" }),
            notSee("Try again"),
          ]);
          await shoot(`engine-profile-skills-${tag}`, "dark");
          // The bot's own skill shows its text; the agent's, one line and no text.
          await steps(`engine-profile-skill-own-${tag}`, [
            tap({ text: lit("prune, Cuts back what has overgrown.") }),
            waitFor({ id: "profile-detail" }, 20_000),
            see("Use when…"),
            waitFor(
              { id: "profile-document", text: lit("Cut each stem back to the second bud.") },
              30_000,
            ),
            notSee("Try again"),
          ]);
          await shoot(`engine-profile-skill-own-${tag}`, "dark");
          await steps(`engine-profile-skill-agent-${tag}`, [
            tap({ id: "back", text: "Back to profile" }),
            waitFor({ id: "bot-profile" }, 20_000),
            scrollTo({ text: lit("seed, Sows the next row.") }, "DOWN", SETTINGS_SCROLL_MS),
            tap({ text: lit("seed, Sows the next row.") }),
            waitFor({ id: "profile-detail" }, 20_000),
            see("Sows the next row."),
            see({
              id: "profile-skill-agent",
              text: lit("One of Codex's own skills. Its text stays with Codex."),
            }),
            notSee({ id: "profile-document" }),
            notSee("Try again"),
          ]);
          await shoot(`engine-profile-skill-agent-${tag}`, "dark");
          await steps(`engine-profile-skill-back-${tag}`, [
            tap({ id: "back", text: "Back to profile" }),
            waitFor({ id: "bot-profile" }, 20_000),
          ]);
          await steps(`engine-profile-instruction-${tag}`, [
            // From the profile's top down to it, so the row comes in from below, clear of the
            // header: scrolled up to, it can stop under the header and Back.
            ...profileTop,
            scrollTo({ id: "profile-AGENTS.md" }, "DOWN", SETTINGS_SCROLL_MS),
            still,
            ...tapUntilShown(
              { id: "profile-AGENTS.md" },
              { id: "profile-document" },
              "Open AGENTS.md",
            ),
            waitFor({ id: "profile-document", text: lit("Water the beds at dawn.") }, 20_000),
            tap({ id: "back", text: "Back to profile" }),
            waitFor({ id: "bot-profile" }, 20_000),
          ]);
          await shoot(`engine-profile-instruction-${tag}`, "dark");
          await steps(`engine-profile-routines-${tag}`, [
            // To the profile's top: a row just under the header counts as in view but isn't pressable.
            ...profileTop,
            // At the largest text size "What it's for" pushes the row below the screen.
            scrollTo({ id: "profile-routines" }, "DOWN", SETTINGS_SCROLL_MS),
            // A tap while the long scroll still settles only stops it: tapped again, as a person would.
            ...tapUntilShown(
              { id: "profile-routines" },
              { id: "routines-screen" },
              "Open Routines",
            ),
            // The engine lists routines now: this bot has none yet.
            waitFor({ id: "routines-empty" }, 30_000),
            notSee({ id: "routines-not-yet" }),
            notSee("Try again"),
            notSee({ text: "Loading routines.*" }),
          ]);
          await shoot(`engine-profile-routines-${tag}`, "dark");
          launch({ engine: true });
          await steps(`engine-profile-usage-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            ...openSettings,
            waitFor({ id: "usage-open" }),
            tap({ id: "usage-open" }),
            waitFor({ id: "usage-screen" }, 20_000),
            // Spare was never read, so no time is said of it (#2211).
            scrollTo({ text: "No limits reported for (.* and )?Spare\\." }, "DOWN"),
            notSee({ text: ".*: no limits reported\\." }),
            notSee({ id: "usage-limits-retry" }),
          ]);
          await shoot(`engine-profile-usage-${tag}`, "dark");
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        rmSync(spare, { recursive: true, force: true });
      }
    },
  );

  it(
    "on the engine: F-043: fast mode on a model the agent no longer lists is refused, the line in the switch's place says where a model is chosen, and another change of model ends it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const fern = (await engineBots(url, credential, ["Fern"]))[0]!;
      const fast = { id: "bot-fast-mode" };
      const refused = { id: "bot-fast-mode-refused" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          // The phone knows nothing of the model, so it offers the switch; the engine runs fast only
          // on a model its agent lists as fast.
          await engineModel(url, credential, fern, "garden-retired");
          textSize(size);
          launch({ fresh: true, engine: true });
          await steps(`engine-fast-refused-open-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${fern}` }, 60_000),
            ...openBotTasks(fern),
            waitFor({ id: `bot-tasks-${fern}` }, 20_000),
            tap({ id: "bot-name", text: "Fern" }),
            waitFor({ id: "bot-profile" }, 20_000),
            scrollTo(fast, "DOWN", SETTINGS_SCROLL_MS),
            still,
            waitFor({ ...fast, enabled: true }, 30_000),
          ]);
          await steps(`engine-fast-refused-${tag}`, [
            await tapFastSwitch(fast.id),
            waitFor(refused, 30_000),
            notSee(fast),
            still,
          ]);
          await shoot(`engine-fast-refused-${tag}`, "dark");
          await steps(`engine-fast-refused-words-${tag}`, [
            see({
              ...refused,
              text: lit(noFastModeWords("This model", "In Clawtrate on your computer")),
            }),
          ]);
          // The line was for the model refused; Garden Small offers no fast mode, so nothing is
          // left in the switch's place (#2293).
          await engineModel(url, credential, fern, "garden-small");
          await steps(`engine-fast-refused-ended-${tag}`, [
            scrollTo({ id: "profile-model-value", text: "Garden Small" }, "UP", SETTINGS_SCROLL_MS),
            scrollTo({ text: "Instructions" }, "DOWN", SETTINGS_SCROLL_MS),
            still,
          ]);
          await shoot(`engine-fast-refused-ended-${tag}`, "dark");
          await steps(`engine-fast-refused-gone-${tag}`, [notSee(refused), notSee(fast)]);
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-043: on iPhone, a bot's effort and fast mode change from its profile, the engine keeps each choice, and the profile reads them back after a relaunch",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const thyme = (await engineBots(url, credential, ["Thyme"]))[0]!;
      // The agent's model that lists efforts and runs fast, named as the bot's own.
      await engineModel(url, credential, thyme, "garden-large");
      const kept = () => engineBotSettings(url, credential, thyme);
      expect(await kept()).toEqual({ model: "garden-large", effort: null, fast: false });
      const fast = { id: "bot-fast-mode" };
      const cost = { id: "bot-fast-mode-line", text: lit(FAST_MODE_COST) };
      const value = (text: string) => ({ id: "profile-effort-value", text });
      const change = { id: "profile-effort" };
      const high = { id: "profile-effort-choice", text: "High" };
      const openProfile: Step[] = [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${thyme}` }, 60_000),
        ...openBotTasks(thyme),
        waitFor({ id: `bot-tasks-${thyme}` }, 20_000),
        tap({ id: "bot-name", text: "Thyme" }),
        waitFor({ id: "bot-profile" }, 20_000),
        waitFor({ id: "profile-model-value", text: "Garden Large" }, 30_000),
      ];
      const toFast: Step[] = [scrollTo(fast, "DOWN", SETTINGS_SCROLL_MS), still];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        // No effort of its own: the model's, Medium.
        await steps("engine-effort-open", [
          ...openProfile,
          scrollTo(value("Medium"), "DOWN", SETTINGS_SCROLL_MS),
          waitFor(change, 30_000),
          tap(change),
          { scrollUntilVisible: { element: high, direction: "DOWN", centerElement: true } },
          still,
        ]);
        await shoot("engine-effort-choices", "dark");
        await steps("engine-effort-high", [
          tap(high),
          scrollTo(value("High"), "UP", 60_000),
          notSee({ id: "profile-effort-error" }),
        ]);
        await until("the engine keeps High effort", async () => (await kept()).effort === "high");
        await shoot("engine-effort-high", "dark");
        await steps("engine-fast-open", [...toFast, see({ ...fast, checked: false }), see(cost)]);
        await steps("engine-fast-on", [
          await tapFastSwitch(fast.id),
          waitFor({ ...fast, checked: true, enabled: true }, 30_000),
          notSee({ text: "Couldn.t change fast mode.*" }),
        ]);
        await until("the engine keeps fast mode on", async () => (await kept()).fast);
        await shoot("engine-fast-on", "dark");
        // Each change left the bot's other settings as they were.
        expect(await kept()).toEqual({ model: "garden-large", effort: "high", fast: true });
        const reread = async (tag: string, on: boolean) => {
          launch({ engine: true });
          await steps(`engine-effort-reread-${tag}`, [
            ...openProfile,
            scrollTo(value("High"), "DOWN", SETTINGS_SCROLL_MS),
            ...toFast,
            see({ ...fast, checked: on }),
          ]);
          await shoot(`engine-effort-reread-${tag}`, "dark");
        };
        // Read again from the engine after a relaunch while fast mode is on, which a new bot never shows.
        textSize("large");
        await reread("default", true);
        await steps("engine-fast-off", [
          await tapFastSwitch(fast.id),
          waitFor({ ...fast, checked: false, enabled: true }, 30_000),
          see(cost),
        ]);
        await until("the engine keeps fast mode off", async () => !(await kept()).fast);
        expect(await kept()).toEqual({ model: "garden-large", effort: "high", fast: false });
        // And at the largest text size.
        textSize("accessibility-extra-extra-extra-large");
        await reread("ax5", false);
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-022 F-056 F-277 F-278: on iPhone, touching and holding a task offers Rename, Mark as unread, Archive and Delete; the engine keeps the new name and the unread mark, Archive moves it into the bot's Archived group and Restore brings it back, and Delete asks first and removes it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const burdock = (await engineBots(url, credential, ["Burdock"]))[0]!;
      const title = "Stake the runner beans";
      const renamed = "Beans staked";
      const key = await engineTask(url, credential, burdock, title, title);
      const place = () => engineTaskPlace(url, credential, burdock, key);
      // A task left behind is deleted, archived or not.
      onTestFinished(async () => {
        if ((await place()).place !== "gone")
          await engineCommand(url, credential, "task.delete", { taskId: key });
      });
      // Its first reply has ended, and it is read, so the sheet offers Mark as unread.
      await until("the task's first reply", async () => (await place()).status === "done", 120_000);
      await engineCommand(url, credential, "task.mark", { taskId: key, unread: false });
      await until("the task read", async () => (await place()).unread === false);
      const row = { id: `task-${key}` };
      const holdTask = (name: string, choice: string) =>
        steps(name, [{ longPressOn: row }, waitFor("Mark as (un)?read", 10_000), tap(choice)]);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-task-actions-menu", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${burdock}` }, 60_000),
          ...openBotTasks(burdock),
          waitFor({ id: `bot-tasks-${burdock}` }, 20_000),
          waitFor(row, 60_000),
          { longPressOn: row },
          waitFor("Mark as unread", 10_000),
          see("Rename"),
          see("Archive"),
          see(lit("Delete…")),
          see("Cancel"),
        ]);
        await shoot("engine-task-actions-menu", "dark");
        await steps("engine-task-actions-menu-close", [
          tap("Cancel"),
          waitGone("Mark as unread", 10_000),
        ]);

        // Rename: saved, the list and the engine have the new name.
        await holdTask("engine-task-actions-rename", "Rename");
        await steps("engine-task-actions-renaming", [
          waitFor({ id: "rename-field" }, 10_000),
          typeInto("rename-field", renamed),
          tap({ id: "rename-save" }),
          waitGone({ id: "rename-field" }, 10_000),
          waitFor({ id: `task-title-${key}`, text: lit(renamed) }, 30_000),
        ]);
        await until("the new name on the engine", async () => (await place()).title === renamed);

        // Mark as unread: the engine has it unread, and the sheet then offers Mark as read.
        await holdTask("engine-task-actions-unread", "Mark as unread");
        await until("the task unread on the engine", async () => (await place()).unread === true);
        await steps("engine-task-actions-read-offered", [
          { longPressOn: row },
          waitFor("Mark as read", 10_000),
          tap("Cancel"),
          waitGone("Mark as read", 10_000),
        ]);

        // Archive: the task leaves the list for the bot's Archived group; Restore brings it back.
        await holdTask("engine-task-actions-archive", "Archive");
        await steps("engine-task-actions-archived", [
          waitGone(row, 30_000),
          scrollTo({ id: "archived-toggle" }, "DOWN"),
          still,
          tap({ id: "archived-toggle" }),
          waitFor({ id: `archived-task-${key}` }, 30_000),
        ]);
        await until("the task archived on the engine", async () => {
          const now = await place();
          return now.place === "archived" && now.title === renamed;
        });
        await shoot("engine-task-actions-archived", "dark");
        await steps("engine-task-actions-restore", [
          tap({ id: `archived-task-${key}` }),
          waitFor("Restore", 10_000),
          tap("Restore"),
          waitGone({ id: `archived-task-${key}` }, 30_000),
          scrollTo(row, "UP"),
        ]);
        await until("the task restored on the engine", async () => {
          const now = await place();
          return now.place === "listed" && now.title === renamed;
        });

        // Delete: asked first, in the desktop's words; Cancel keeps it, Delete removes it.
        await holdTask("engine-task-actions-delete", lit("Delete…"));
        await steps("engine-task-actions-delete-asked", [
          waitFor(lit(`Delete “${renamed}”?`), 10_000),
          see(".*It can't be undone.*"),
        ]);
        await shoot("engine-task-actions-delete", "dark");
        await steps("engine-task-actions-delete-cancel", [tap("Cancel"), see(row)]);
        expect((await place()).place).toBe("listed");
        await holdTask("engine-task-actions-delete-again", lit("Delete…"));
        await steps("engine-task-actions-deleted", [
          waitFor(lit(`Delete “${renamed}”?`), 10_000),
          tap("Delete"),
          waitGone(row, 30_000),
        ]);
        await until("the task gone from the engine", async () => (await place()).place === "gone");
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-045: on iPhone, a task's fast mode and model change in Task details, the engine keeps each on the task alone, and the chat shows one line for each",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const mallow = (await engineBots(url, credential, ["Mallow"]))[0]!;
      const key = await engineTask(url, credential, mallow, "Sort the seed packets");
      const kept = () => engineTaskSettings(url, credential, mallow, key);
      const bot = await engineBotSettings(url, credential, mallow);
      // The task runs on its bot's: the agent's default, which runs fast.
      expect(await kept()).toEqual({ model: null, effort: null, fast: null });
      const toggle = { id: "task-fast-mode" };
      const line = { id: "task-fast-mode-line", text: lit(`Set for this task. ${FAST_MODE_COST}`) };
      const small = { id: "task-model-choice", text: "Garden Small" };
      const toPicker: Step[] = [
        ...chatAction("Task details"),
        waitFor({ id: "task-info" }, 20_000),
        waitFor({ id: "task-model-row" }, 30_000),
        tap({ id: "task-model-row" }),
        waitFor({ id: "task-model-page" }, 20_000),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-task-fast-open", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${mallow}` }, 60_000),
          ...openBotTasks(mallow),
          waitFor({ id: `task-${key}` }, 60_000),
          tap({ id: `task-${key}` }),
          waitFor(lit(ENGINE_REPLY), 120_000),
          ...toPicker,
          scrollTo(toggle, "DOWN", SETTINGS_SCROLL_MS),
          still,
          see({ ...toggle, checked: false }),
        ]);
        await shoot("engine-task-fast-off", "dark");
        await steps("engine-task-fast-on", [
          waitFor({ ...toggle, enabled: true }),
          await tapFastSwitch(toggle.id),
          waitFor({ ...toggle, checked: true }, 30_000),
        ]);
        await until("the engine keeps the task's fast mode on", async () => (await kept()).fast);
        await steps("engine-task-fast-on-confirmed", [
          scrollTo(line, "DOWN", SETTINGS_SCROLL_MS),
          see({ ...toggle, checked: true }),
        ]);
        await shoot("engine-task-fast-on", "dark");
        await steps("engine-task-fast-off", [
          waitFor({ ...toggle, enabled: true }),
          await tapFastSwitch(toggle.id),
          waitFor({ ...toggle, checked: false, enabled: true }, 30_000),
        ]);
        // Off is the task's own choice now, not its bot's.
        await until(
          "the engine keeps the task's fast mode off",
          async () => (await kept()).fast === false,
        );
        await steps("engine-task-fast-lines", [
          tap({ id: "back", text: "Back to task info" }),
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "task-model-change", text: "Fast mode off · from the next turn" }, 30_000),
          see({ id: "task-model-change", text: "Fast mode on · from the next turn" }),
        ]);
        await shoot("engine-task-fast-lines", "dark");
        // The model: the agent's other one, by its name, for this task alone.
        await steps("engine-task-model", [
          ...toPicker,
          scrollTo(small, "DOWN"),
          still,
          tap(small),
          waitFor({ id: "task-model-row", text: ".*Garden Small.*" }, 30_000),
        ]);
        await until(
          "the engine keeps the task's model",
          async () => (await kept()).model === "codex/garden-small",
        );
        await steps("engine-task-model-line", [
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "task-model-change", text: "Model changed to Garden Small.*" }, 30_000),
        ]);
        await shoot("engine-task-model-line", "dark");
        expect(
          (await layout())
            .get("task-model-change")
            ?.filter((box) => box.text.startsWith("Model changed")),
        ).toHaveLength(1);
        expect(await kept()).toEqual({ model: "codex/garden-small", effort: null, fast: false });
        // The bot's own settings are as they were.
        expect(await engineBotSettings(url, credential, mallow)).toEqual(bot);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-070 F-071: on iPhone, @ in an empty chat's composer lists the engine's bots and puts the chosen name where it was typed, and / at its start lists the agent's commands with no Jump to latest, the chosen one a chip that stays with the draft",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Woodruff"]));
      const [woodruff] = await engineBots(url, credential, ["Woodruff"]);
      // The agent offers its skills and a command in "/" once a task of the bot's has run; the
      // bot's main chat, still empty, lists them too.
      await engineSkills(url, credential, woodruff!);
      const main = { id: `bot-${woodruff}` };
      const mention = { id: "composer-menu-row", text: lit("@Woodruff, Bot") };
      const command = { id: "composer-menu-row", text: lit("/review, Review the changes") };
      const chip = { id: "token-chip", text: lit("Command, /review") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-menus-open", [
          waitFor({ id: "home" }, 120_000),
          waitFor(main, 60_000),
          tap(main),
          waitFor({ id: "composer-field" }, 60_000),
        ]);
        // "@": the bot by name, put where it was typed.
        await steps("engine-menus-mention", [
          typeInto("composer-field", "Ask @Woo"),
          waitFor(mention, 30_000),
        ]);
        await shoot("engine-menus-mention", "dark");
        await steps("engine-menus-choose-mention", [
          await composerMenuTap(/^@Woodruff, Bot$/, mention),
          waitGone({ id: "composer-menu" }, 10_000),
          see({ id: "composer-field", text: "Ask @Woodruff ?" }),
        ]);
        // "/": the agent's command, the chosen one a chip, kept with the draft.
        await steps("engine-menus-slash", [
          typeInto("composer-field", "/rev"),
          waitFor(command, 30_000),
          notSee({ id: "jump-to-latest" }),
        ]);
        await shoot("engine-menus-slash", "dark");
        await steps("engine-menus-chip", [
          await composerMenuTap(/^\/review, Review the changes$/, command),
          waitFor(chip, 10_000),
          notSee({ id: "composer-menu" }),
          tap({ id: "back", text: "Back to bots" }),
          waitFor(main, 20_000),
          tap(main),
          waitFor(chip, 20_000),
        ]);
        await shoot("engine-menus-chip", "dark");
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-649: task picker: on iPhone, a task chosen with @ is a chip that Remove takes off; chosen again, it goes with the words and the engine keeps the message's link to it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Its turns are stopped as it goes: the message sent starts one that waits until then.
      onTestFinished(() => engineRemoveBots(url, credential, ["Feverfew"]));
      const [feverfew] = await engineBots(url, credential, ["Feverfew"]);
      const linked = await engineTask(url, credential, feverfew!, "Dig the cedar bed", "Cedar bed");
      const key = await engineTask(url, credential, feverfew!, "Order the bulbs", "Bulb order");
      const field = { id: "composer-field" };
      const row = { id: "composer-menu-row", text: lit("Cedar bed, Task, Feverfew") };
      const remove = { id: "composer-task-remove", text: lit("Remove task, Cedar bed") };
      // In the message sent: the draft's chip is gone by then. Maestro's childOf takes only the
      // first of the task's messages, so the chip is found by its id and name alone.
      const sent = { id: "thread-link-open", text: lit("Cedar bed") };
      const words = "Use this task";
      const choose: Step[] = [
        typeInto(field.id, `${words} @Cedar`),
        waitFor(row, 60_000),
        tap(row),
        waitFor(remove),
        see({ ...field, text: `${lit(words)} ?` }),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-task-picker-open", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${feverfew}` }, 60_000),
          ...openBotTasks(feverfew!),
          waitFor({ id: `task-${key}` }, 60_000),
          tap({ id: `task-${key}` }),
          waitFor(field, 60_000),
        ]);
        await steps("engine-task-picker-remove-and-add", [
          ...choose,
          tap(remove),
          waitGone(remove),
          ...choose,
        ]);
        await shoot("engine-task-picker-draft", "dark");
        await steps("engine-task-picker-send", [
          tap({ id: "send" }),
          waitGone(remove),
          waitGone({ id: "outgoing" }, 90_000),
          waitFor(sent, 90_000),
        ]);
        await shoot("engine-task-picker-sent", "dark");
        // The message as the engine keeps it: the words, and the chosen task as its one link.
        const last = await until("the engine's stored message", async () => {
          const messages = await engineSent(url, credential, key);
          return messages.at(-1)?.text.includes(words) ? messages.at(-1)! : null;
        });
        expect(last.links).toEqual([linked]);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-038: on iPhone, Edit renames a bot from its profile, the engine keeps the new name, and the profile shows it with what the bot is for",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Removed at the end, as Marjoram by then: a name no other check gives a bot.
      const made: string[] = [];
      onTestFinished(async () => {
        for (const botId of made) await engineCommand(url, credential, "bot.remove", { botId });
      });
      const angelica = (await engineBots(url, credential, ["Angelica"]))[0]!;
      made.push(angelica);
      const job = { id: "bot-job-value", text: lit("Angelica looks after the garden.") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-rename-profile", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${angelica}` }, 60_000),
          ...openBotTasks(angelica),
          waitFor({ id: `bot-tasks-${angelica}` }, 20_000),
          tap({ id: "bot-name", text: "Angelica" }),
          waitFor({ id: "profile-name", text: "Angelica" }, 20_000),
          waitFor(job, 30_000),
        ]);
        await shoot("engine-rename-profile", "dark");
        await steps("engine-rename-saved", [
          tap({ id: "profile-edit" }),
          typeInto("profile-name-field", "Marjoram"),
          tap({ id: "profile-edit-save" }),
          waitGone({ id: "profile-edit-save" }, 60_000),
          waitFor({ id: "profile-name", text: "Marjoram" }, 30_000),
          see(job),
        ]);
        // The profile shows a name the engine has committed: it keeps it already.
        expect(await engineBotName(url, credential, angelica)).toBe("Marjoram");
        await shoot("engine-rename-saved", "dark");
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-670 F-671: on iPhone, a copied task link appears in chat and opens the task, and a link to a task that is gone or on another engine says so",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Lungwort", "Borage"]));
      const [lungwort] = await engineBots(url, credential, ["Lungwort"]);
      // The chat the link goes to notes each message down and ends its turn: nothing waits.
      const [borage] = await engineBots(url, credential, ["Borage"], ENGINE_NOTER);
      const destination = "Backup schedule";
      const key = await engineTask(url, credential, lungwort!, "Plan the backups", destination);
      // Sent in Borage's empty main chat, the pasted link is its first message: the one a chip's
      // `childOf: turn-user` finds, apart from the noter's reply, which says the link back.
      const borageMain = (await engineTasks(url, credential, borage!)).find((task) => task.isMain)!;
      const conversation = borageMain.key;
      const engineId = await engineIdOf(url, credential);
      const removed = await engineTask(url, credential, lungwort!, "Reset it", "Old router setup");
      await engineCommand(url, credential, "task.delete", { taskId: removed });
      const main = (await engineTasks(url, credential, lungwort!)).find((task) => task.isMain)!;
      const row = { id: `task-${key}` };
      const field = { id: "composer-field" };
      const openChip = { id: "thread-link-open", text: lit(destination) };
      const sentChip = { ...openChip, childOf: { id: "turn-user" } };
      const goneChip = {
        id: "thread-link-gone",
        text: lit(`Old router setup, ${THREAD_LINK_WORDS.gone}`),
      };
      // Its words are left out: on the engine the phone still says the gateway's.
      const otherChip = { id: "thread-link-elsewhere", text: `${lit("Trip plan")}, .*` };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        // The bot's main chat, from Home.
        setPasteboard("before copying the main task link", "Empty clipboard check");
        await steps("engine-link-main-copy", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${lungwort}` }, 60_000),
          { longPressOn: { id: `bot-${lungwort}` } },
          waitFor("Copy link", 10_000),
          tap("Copy link"),
          waitGone("Copy link", 10_000),
        ]);
        const mainLink = await until("the main task's link on the pasteboard", async () =>
          parseThreadLinkMarkdown(pasteboard()),
        );
        expect(mainLink.link).toEqual({ gateway: engineId, key: main.key });
        // A task's, from its row.
        await steps("engine-link-copy-menu", [
          ...openBotTasks(lungwort!),
          waitFor(row, 60_000),
          { longPressOn: row },
          waitFor("Copy link", 10_000),
        ]);
        await shoot("engine-link-task-sheet", "dark");
        setPasteboard("before copying the task link", "Empty clipboard check");
        await steps("engine-link-copy", [tap("Copy link"), waitGone("Copy link", 10_000)]);
        const expected = threadLinkMarkdown({ gateway: engineId, key }, destination)!;
        await until("the task's link on the pasteboard", async () => pasteboard() === expected);
        await steps("engine-link-send", [
          ...backToBots(),
          waitFor({ id: `bot-${borage}` }, 60_000),
          tap({ id: `bot-${borage}` }),
          waitFor(field, 60_000),
          tap(field),
          still,
          {
            repeat: {
              times: 4,
              while: { notVisible: "Paste" },
              commands: [{ longPressOn: field }, still],
            },
          },
          waitFor("Paste", 15_000),
          tap("Paste"),
          waitFor({ ...field, text: `.*${lit(THREAD_LINK_PREFIX)}.*` }, 15_000),
          tap({ id: "send" }),
          waitFor(sentChip, 90_000),
          waitGone({ id: "outgoing" }, 90_000),
        ]);
        // The engine keeps the link as the message's words.
        await until("the copied link saved as the message", async () =>
          (await engineSent(url, credential, conversation)).some(
            (message) => message.text === expected,
          ),
        );
        await shoot("engine-link-sent", "dark");
        // The pasted chip opens the task, while it is the chat's one link a person sent.
        await steps("engine-link-open", [
          tap(sentChip),
          waitFor({ id: "task-line", text: lit(destination) }, 30_000),
        ]);
        // Links sent from the owner's other device: one to the task deleted, one on another engine,
        // and the destination's under an older title, last, so the noter's reply says it back too.
        const gone = threadLinkMarkdown({ gateway: engineId, key: removed }, "Old router setup")!;
        const elsewhere = threadLinkMarkdown({ gateway: "f".repeat(64), key }, "Trip plan")!;
        const older = threadLinkMarkdown({ gateway: engineId, key }, "Backups")!;
        await engineSend(url, credential, conversation, `${gone}\n\n${elsewhere}\n\n${older}`);
        launch({ engine: true });
        await steps("engine-link-others", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${borage}` }, 60_000),
          tap({ id: `bot-${borage}` }),
          waitFor(field, 60_000),
          {
            runFlow: {
              when: { visible: { id: "jump-to-latest" } },
              commands: [tap({ id: "jump-to-latest" })],
            },
          },
          waitFor(goneChip, 60_000),
          see(otherChip),
          tap(goneChip),
          tap(otherChip),
          // Neither opens anything: once the screen settles, the chat is still Borage's.
          still,
          see(goneChip),
          notSee({ id: "task-line", text: lit(destination) }),
        ]);
        // The link written "Backups" shows the task's current title, in the message and the reply.
        await until("the older link under the current title, twice", async () =>
          ((await layout()).get("thread-link-open") ?? []).filter(
            ({ text }) => text === destination,
          ).length >= 2
            ? true
            : null,
        );
        await steps("engine-link-current-title", [notSee({ text: ".*Backups.*" })]);
        await shoot("engine-link-others", "dark");
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-040 F-043 #2433: a bot's profile says an unset job in one grey line, its Effort row opens the choices, and its instructions and memory go by plain names",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto", "Pip"]));
      const [otto, pip] = await engineBots(url, credential, ["Otto", "Pip"]);
      // On the engine a bot's job is its SOUL.md: an empty one is a job not set.
      await engineInstruction(url, credential, otto!, "SOUL.md", "");
      await engineInstruction(url, credential, pip!, "AGENTS.md", "Water the beds at dawn.");
      // The agent's model that lists efforts.
      await engineModel(url, credential, pip!, "garden-large");
      const openProfile = (id: string, name: string): Step[] => [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${id}` }, 60_000),
        ...openBotTasks(id),
        waitFor({ id: `bot-tasks-${id}` }, 20_000),
        tap({ id: "bot-name", text: name }),
        waitFor({ id: "bot-profile" }, 20_000),
      ];
      const effort = { id: "profile-effort" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("profile-tidy-no-job", [
          ...openProfile(otto!, "Otto"),
          waitFor({ id: "bot-job-value", text: lit(NOT_SET_YET) }, 30_000),
          see(JOB_ROW),
          see({ id: "profile-routines" }),
          still,
        ]);
        await shoot("profile-tidy-no-job", "dark");
        await steps("profile-tidy-no-job-lower", [
          scrollTo({ id: "profile-SOUL.md" }, "DOWN", SETTINGS_SCROLL_MS),
          see({ id: "profile-AGENTS.md", text: "How it works" }),
          see({ id: "profile-SOUL.md", text: "Personality" }),
          notSee({ text: ".*(AGENTS|SOUL|MEMORY|USER)\\.md.*" }),
          still,
        ]);
        await shoot("profile-tidy-no-job-lower", "dark");
        launch({ engine: true });
        await steps("profile-tidy-job", [
          ...openProfile(pip!, "Pip"),
          waitFor({ id: "bot-job-value", text: lit("Pip looks after the garden.") }, 30_000),
          waitFor({ id: "profile-model-value", text: "Garden Large" }, 30_000),
          still,
        ]);
        await shoot("profile-tidy-job", "dark");
        await steps("profile-tidy-effort", [
          scrollTo(effort, "DOWN", SETTINGS_SCROLL_MS),
          notSee({ text: "Change effort" }),
          tap(effort),
          waitFor({ id: "profile-effort-choice", text: "High" }, 30_000),
          still,
        ]);
        await shoot("profile-tidy-effort", "dark");
        await steps("profile-tidy-instruction", [
          tap(effort),
          notSee({ id: "profile-effort-choice" }),
          scrollTo({ id: "profile-AGENTS.md" }, "DOWN", SETTINGS_SCROLL_MS),
          still,
          ...tapUntilShown(
            { id: "profile-AGENTS.md" },
            { id: "profile-document" },
            "Open How it works",
          ),
          waitFor({
            id: "profile-file-name",
            text: lit("Kept in the bot's workspace as AGENTS.md."),
          }),
          see({ id: "profile-document", text: lit("Water the beds at dawn.") }),
        ]);
        await shoot("profile-tidy-instruction", "dark");
        // A memory file goes by what it holds; its page names the file one level down.
        await steps("profile-tidy-memory", [
          tap({ id: "back", text: "Back to profile" }),
          waitFor({ id: "bot-profile" }, 20_000),
          scrollTo({ id: "profile-MEMORY.md" }, "DOWN", SETTINGS_SCROLL_MS),
          see({ id: "profile-MEMORY.md", text: "What Pip remembers.*" }),
          notSee("No notes yet"),
          still,
        ]);
        await shoot("profile-tidy-memory", "dark");
        await steps("profile-tidy-memory-page", [
          ...tapUntilShown(
            { id: "profile-MEMORY.md" },
            { id: "profile-file-name" },
            "Open What Pip remembers",
          ),
          see({ id: "profile-file-name", text: lit("Kept in the bot's workspace as MEMORY.md.") }),
          see("What Pip remembers"),
        ]);
        await shoot("profile-tidy-memory-page", "dark");
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-694: a task past its first page keeps the reader in place as earlier messages and a reply arrive",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      const [yarrow] = await engineBots(url, credential, ["Yarrow"], ENGINE_NOTER);
      const main = (await engineTasks(url, credential, yarrow!)).find((task) => task.isMain)!;
      // 110 messages: the first page is the newest 100, from "Note 6" on.
      await engineNotes(url, credential, main.key, 55);
      const missing = lit(CONVERSATION_WORDS.earlier);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launchThrough();
        await steps("engine-earlier-open", [
          waitFor({ id: "home" }, 120_000),
          tap({ id: `bot-${yarrow}` }),
          waitFor({ text: "Noted: Note 55" }, 60_000),
        ]);
        const page = Promise.withResolvers<void>();
        link.holdHistory = page.promise;
        await steps("engine-earlier-loading", [
          scrollTo({ id: "earlier-loading" }, "UP", 2 * TRANSCRIPT_SCROLL_MS),
          still,
          see({ text: "Note 6" }),
        ]);
        const noteTop = async () => (await layout("Note 6")).get("Note 6")![0]!.y1;
        const before = await noteTop();
        await shoot("engine-earlier-loading", "dark");
        await engineSend(url, credential, main.key, "Note 56");
        await until("the reply behind the earlier page", async () =>
          (await engineMessages(url, credential, main.key)).some(
            (m) => m.text === "Noted: Note 56",
          ),
        );
        page.resolve();
        await steps("engine-earlier-kept", [
          waitGone({ id: "earlier-loading" }),
          still,
          see({ text: "Note 6" }),
        ]);
        expect(await noteTop()).toBe(before);
        await shoot("engine-earlier-kept", "dark");
        await steps("engine-earlier-top", [
          scrollTo({ text: `Note 1|${missing}` }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
        ]);
        await shoot("engine-earlier-top", "dark");
        await steps("engine-earlier-read", [see({ text: "Note 1" }), notSee({ text: missing })]);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-694: on iPhone, a task from a bot's Tasks list opens at its latest message, its name in view",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // A task that isn't the bot's main conversation, whose reply is several screens long, and
      // whose name takes two lines.
      const title = "Garden round: water every bed and pull the weeds along its edge";
      const [quince] = await engineBots(url, credential, ["Quince"], ENGINE_TALKER);
      const task = await engineTask(url, credential, quince!, "Water every bed", title);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-task-latest", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `bot-${quince}` }, 60_000),
          ...openBotTasks(quince!),
          waitFor({ id: `task-${task}` }, 60_000),
          tap({ id: `task-${task}` }),
          // The reply has come in: its last words at the end, or its first at the top.
          waitFor({ text: `${lit(ENGINE_LONG_END)}|Bed 1: .*` }, 60_000),
          still,
        ]);
        await shoot("engine-task-latest", "dark");
        await steps("engine-task-latest-end", [
          see({ text: lit(ENGINE_LONG_END) }),
          see({ id: "task-line", text: lit(title) }),
          notSee({ text: lit("Water every bed") }),
          notSee({ id: "jump-to-latest" }),
        ]);
        await steps("engine-task-recent", [
          scrollTo({ text: lit("Water every bed") }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
          tap({ id: "back" }),
          ...backToBots(),
          waitFor({ id: `recent-${task}` }),
          tap({ id: `recent-${task}` }),
          waitFor({ text: lit("Water every bed") }),
          still,
          notSee({ text: lit(ENGINE_LONG_END) }),
        ]);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: joins by a setup code: a pasted link joins with no owner secret, stays joined after a relaunch, names its computer in Settings, shows the ended session once removed there and never dials with the old token again, refuses the used code, and Forget this computer leaves it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const host = new URL(engine.url).host;
      const computer = ENGINE_COMPUTER;
      // The link goes in from the pasteboard. At the largest text size the keyboard covers the
      // field and its edit menu, so it is typed there instead, checked to its last character.
      const enter = (tag: string, link: string): Step[] => [
        ...(tag === "default"
          ? [{ longPressOn: { id: "setup-code-field" } }, waitFor("Paste"), tap("Paste")]
          : [typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" })]),
        waitFor({ id: "review-setup-code", enabled: true }),
        // The keyboard's Go: at the largest size the keyboard covers Review code.
        { pressKey: "Enter" },
        waitFor({ id: "setup-code-review" }),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          // No owner credential and no development gateway: only the code lets it in.
          launch({ fresh: true, engine: "joined" });
          await steps(`engine-join-welcome-${tag}`, [
            waitFor({ id: "welcome" }, 120_000),
            see(lit(SETUP_CODE_WORDS.title)),
            // At the largest size the hint is about seven lines, so one swipe can pass the place
            // where all of it shows: found in part, it is brought to the middle and seen there.
            {
              scrollUntilVisible: {
                element: { text: lit(SETUP_CODE_WORDS.hint) },
                direction: "DOWN",
                timeout: 30_000,
                visibilityPercentage: 50,
                centerElement: true,
              },
            },
            still,
            see(lit(SETUP_CODE_WORDS.hint)),
          ]);
          await shoot(`engine-join-welcome-${tag}`, "dark");
          // Made just before it is pasted: a code lasts five minutes, and a first launch is slow.
          const link = await engineLink(engine.url, engine.credential);
          await withSetupCode(`engine-join-review-${tag}`, link, () =>
            steps(`engine-join-review-${tag}`, [
              scrollTo({ id: "paste-setup-code" }, "UP"),
              tap({ id: "paste-setup-code" }),
              ...enter(tag, link),
              see(lit(SETUP_CODE_WORDS.connectTo(host))),
              // At the largest text size the lines are under the fold.
              scrollTo(
                { id: "setup-code-address", text: lit(SETUP_CODE_WORDS.addressHere(host)) },
                "DOWN",
              ),
              notSee({ id: "setup-code-expiry" }),
            ]),
          );
          await shoot(`engine-join-review-${tag}`, "dark");
          // The picture can take minutes on a hosted runner and a code lasts five from when it is
          // made: back to the paste page, and join with a code made just now. Connect is tapped in
          // the same flow that types it, since starting a flow can take minutes too (#2261).
          const joined = await engineLink(engine.url, engine.credential);
          await withSetupCode(`engine-join-fresh-${tag}`, joined, () =>
            steps(`engine-join-fresh-${tag}`, [
              // At the largest text size the review has scrolled Back out of view.
              scrollTo({ id: "setup-code-back" }, "UP"),
              tap({ id: "setup-code-back" }),
              waitFor({ id: "setup-code-field" }),
              ...enter(tag, joined),
              scrollTo({ id: "connect-setup-code" }, "DOWN"),
              tap({ id: "connect-setup-code" }),
            ]),
          );
          await steps(`engine-join-home-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${ada}` }, 60_000),
          ]);
          launch({ engine: "joined" });
          await steps(`engine-join-relaunch-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: `bot-${ada}` }, 60_000),
          ]);
          await steps(`engine-join-settings-${tag}`, [
            ...openSettings,
            see({ id: "settings-machine-line", text: lit(MACHINE_WORDS.line(computer, true)) }),
            notSee({ id: "disconnect" }),
            notSee({ id: "forget" }),
          ]);
          if (tag === "default") await shoot("engine-settings-computer", "dark");
          // Machines, then the machine's own page, named for it.
          await steps(`engine-join-settings-page-${tag}`, [
            tap({ id: "gateway-details-open" }),
            waitFor({ id: "machine-open", text: `.*${lit(computer)}.*` }, 20_000),
            tap({ id: "machine-open" }),
            waitFor({ id: "gateway-details" }, 20_000),
            see({ id: "gateway-details-heading", text: lit(computer) }),
            notSee({ id: "gateways-open" }),
          ]);
          await shoot(`engine-settings-computer-page-${tag}`, "dark");
          await steps(`engine-join-settings-facts-${tag}`, [
            scrollTo({ id: "gateway-address", text: lit(host) }, "DOWN"),
            scrollTo({ id: "gateway-version-label", text: lit(SETTINGS_WORDS.version) }, "DOWN"),
            scrollTo({ id: "gateway-device", text: "iPhone 17" }, "DOWN"),
            scrollTo({ id: "engine-access", text: "Everything" }, "DOWN"),
            scrollTo({ id: "forget-computer", text: lit(MACHINE_WORDS.forget(computer)) }, "DOWN"),
            notSee({ id: "granted-scopes" }),
          ]);
          // Removed on the computer: the phone says so and dials no more.
          expect(await revokeDevices(engine.url, engine.credential)).toBe(1);
          await steps(`engine-join-ended-${tag}`, [
            waitFor({ id: "engine-session-ended" }, 60_000),
            scrollTo({ id: "engine-ended", text: lit(ENGINE_CODE_WORDS.ended(computer)) }, "DOWN"),
            // At the largest size on a hosted runner this is several slow swipes away.
            scrollTo(
              { id: "engine-ended-why", text: lit(ENGINE_CODE_WORDS.endedWhy) },
              "DOWN",
              SETTINGS_SCROLL_MS,
            ),
            scrollTo({ id: "engine-ended-scan", text: lit(SETUP_CODE_WORDS.scan) }, "DOWN"),
            scrollTo({ id: "forget-computer" }, "DOWN"),
          ]);
          await shoot(`engine-join-ended-${tag}`, "dark");
          // The code it joined with works only once.
          await withSetupCode(`engine-join-used-${tag}`, joined, () =>
            steps(`engine-join-used-${tag}`, [
              scrollTo({ id: "engine-ended-scan" }, "UP"),
              tap({ id: "engine-ended-scan" }),
              // A Simulator with a camera asks for it first; either way the code is pasted.
              {
                runFlow: {
                  when: { visible: { text: "Don.t Allow" } },
                  commands: [tap({ text: "Don.t Allow" })],
                },
              },
              {
                runFlow: {
                  when: { visible: { id: "scan-setup-code-paste" } },
                  commands: [tap({ id: "scan-setup-code-paste" })],
                },
              },
              waitFor({ id: "setup-code-paste" }, 20_000),
              scrollTo({ id: "setup-code-field" }, "DOWN"),
              ...enter(tag, joined),
              scrollTo({ id: "connect-setup-code" }, "DOWN"),
              tap({ id: "connect-setup-code" }),
              // At the largest size the line is taller than the screen: seen in part, not whole.
              {
                scrollUntilVisible: {
                  element: {
                    id: "setup-code-problem",
                    text: lit(ENGINE_CODE_WORDS["code-refused"]),
                  },
                  direction: "DOWN",
                  visibilityPercentage: 10,
                  timeout: 60_000,
                },
              },
            ]),
          );
          await shoot(`engine-join-refused-${tag}`, "dark");
          await steps(`engine-join-forget-${tag}`, [
            scrollTo({ id: "setup-code-back" }, "UP"),
            // At the largest size a hosted runner's tap here once took nothing, after the screen
            // had settled: a tap that didn't take is made again.
            ...tapUntilShown(
              { id: "setup-code-back" },
              { id: "engine-session-ended" },
              "Back to the ended session",
              { tries: 2, ms: 10_000 },
            ),
            scrollTo({ id: "forget-computer" }, "DOWN"),
            tap({ id: "forget-computer" }),
            waitFor(lit(ENGINE_CODE_WORDS.forgetMessage), 20_000),
            see(lit(ENGINE_CODE_WORDS.forgetTitle(computer))),
          ]);
          await shoot(`engine-join-forget-${tag}`, "dark");
          if (tag === "default") {
            await steps("engine-join-forgotten", [
              tap(lit(ENGINE_CODE_WORDS.forgetChoice)),
              waitFor({ id: "welcome" }, 30_000),
            ]);
          } else {
            // Not forgotten here: the session went when the engine ended it. A relaunch that
            // dialled with the old token would be refused and show the ended session again.
            await steps("engine-join-ended-relaunch", [
              tap("Cancel"),
              see({ id: "forget-computer" }),
            ]);
          }
          launch({ engine: "joined" });
          await steps(`engine-join-relaunch-after-${tag}`, [
            waitFor({ id: "welcome" }, 120_000),
            notSee({ id: "engine-session-ended" }),
            notSee({ id: "home" }),
          ]);
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: connecting, can't reach and Machines: the phone names its machine while it connects and while it can't reach it, Use another machine opens a code's screen and keeps it, Try now reconnects, and Settings › Machines lists it with Forget's confirm",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const computer = ENGINE_COMPUTER;
      // Joined through a proxy of the check's own: cut, the machine can't be reached.
      const proxy = new Proxy(Number(new URL(engine.url).port));
      await proxy.start();
      onTestFinished(() => proxy.stop());
      const through = new URL(engine.url);
      through.port = String(proxy.port);
      // Named as its last hello named it, kept from the join. `silent` never answers: connecting.
      const named = computer;
      const silent = createServer();
      onTestFinished(() => void silent.close());
      const release = () => {
        silent.closeAllConnections();
        return new Promise((resolve) => silent.close(resolve));
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: "joined" });
          const link = await engineLink(engine.url, engine.credential, through.host);
          await withSetupCode(`engine-machines-join-${tag}`, link, () =>
            steps(`engine-machines-join-${tag}`, [
              waitFor({ id: "welcome" }, 120_000),
              scrollTo({ id: "paste-setup-code" }, "DOWN"),
              tap({ id: "paste-setup-code" }),
              typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
              { pressKey: "Enter" },
              waitFor({ id: "setup-code-review" }),
              scrollTo({ id: "connect-setup-code" }, "DOWN"),
              tap({ id: "connect-setup-code" }),
              waitFor({ id: `bot-${ada}` }, 120_000),
            ]),
          );
          await proxy.cut();
          await new Promise<void>((resolve) => silent.listen(proxy.port, "127.0.0.1", resolve));
          launch({ engine: "joined" });
          await steps(`engine-machines-connecting-${tag}`, [
            waitFor(lit(ENGINE_CONNECT_WORDS.connecting(named)), 120_000),
            scrollTo(
              { id: "use-another-machine", text: lit(ENGINE_CONNECT_WORDS.useAnother) },
              "DOWN",
            ),
          ]);
          await shoot(`engine-machines-connecting-${tag}`, "dark");
          // The app's name is one line at every size, never broken inside the word: shorter than
          // two lines of the title at its largest (3 times its 1.4 line).
          const [brand] = (await layout()).get("brand-title")!;
          expect(brand!.y2 - brand!.y1).toBeLessThan(SIZE_TOKENS["text-title"] * 1.4 * 3 * 1.5);
          await release();
          // Nothing answers there now; each of the phone's dials is counted.
          const counted = await countAttempts(proxy.port);
          await steps(`engine-machines-cant-reach-${tag}`, [
            waitFor(
              { id: "cant-reach-title", text: lit(ENGINE_CONNECT_WORDS.cantReach(named)) },
              120_000,
            ),
            scrollTo(
              { id: "cant-reach-check", text: lit(ENGINE_CONNECT_WORDS.check(named, false)) },
              "DOWN",
            ),
            scrollTo({ id: "use-another-machine" }, "DOWN"),
          ]);
          await shoot(`engine-machines-cant-reach-${tag}`, "dark");
          // Another machine's code: its screen, and Back to this one, which nothing forgot.
          await steps(`engine-machines-another-${tag}`, [
            tap({ id: "use-another-machine" }),
            waitFor({ id: "add-gateway-choices" }, 20_000),
            see(lit(ENGINE_CONNECT_WORDS.anotherTitle)),
            scrollTo({ text: lit(SETUP_CODE_WORDS.hint) }, "DOWN"),
          ]);
          await shoot(`engine-machines-another-${tag}`, "dark");
          await steps(`engine-machines-back-${tag}`, [
            scrollTo({ id: "add-gateway-back" }, "UP"),
            tap({ id: "add-gateway-back" }),
            scrollTo({ id: "try-now" }, "DOWN"),
          ]);
          // Try now dials at once: once the phone redials 30 s apart, a dial sooner than that is
          // Try now's, however long the tap took to arrive.
          await until(
            "the phone's redials 30 s apart",
            async () => {
              const [before, last] = counted.attempts.slice(-2);
              return before !== undefined && last! - before >= 25_000;
            },
            180_000,
          );
          const from = counted.attempts.length;
          await steps(`engine-machines-try-now-${tag}`, [tap({ id: "try-now" })]);
          await until("Try now's own dial", async () =>
            counted.attempts
              .slice(from)
              .some((at, i) => at - counted.attempts[from + i - 1]! < 29_000),
          );
          // The machine is back, and Try now reconnects, unless the phone's own redial was first.
          await counted.close();
          await proxy.restore();
          await steps(`engine-machines-reconnect-${tag}`, [
            {
              runFlow: { when: { visible: { id: "try-now" } }, commands: [tap({ id: "try-now" })] },
            },
            waitFor({ id: `bot-${ada}` }, 60_000),
          ]);
          await steps(`engine-machines-settings-${tag}`, [
            ...openSettings,
            see({ id: "settings-machine-line", text: lit(MACHINE_WORDS.line(computer, true)) }),
          ]);
          await shoot(`engine-machines-settings-${tag}`, "dark");
          await steps(`engine-machines-list-${tag}`, [
            tap({ id: "gateway-details-open" }),
            waitFor({ id: "machine-open", text: `.*${lit(computer)}.*On your Wi-Fi.*` }, 20_000),
            notSee({ id: "add-gateway" }),
          ]);
          await shoot(`engine-machines-list-${tag}`, "dark");
          await steps(`engine-machines-machine-${tag}`, [
            tap({ id: "machine-open" }),
            waitFor({ id: "gateway-details-heading", text: lit(computer) }, 20_000),
            // Close stays beside the title at every size.
            see({ id: "settings-close" }),
            scrollTo({ id: "forget-computer", text: lit(MACHINE_WORDS.forget(computer)) }, "DOWN"),
          ]);
          await shoot(`engine-machines-machine-${tag}`, "dark");
          if (tag === "ax5") {
            // The name takes two lines here: Back and Close sit level with its first, not between.
            const page = await layout();
            const [title] = page.get("gateway-details-heading")!;
            for (const id of ["settings-close", "gateway-details-back"]) {
              const [button] = page.get(id)!;
              expect(button!.y1, id).toBeGreaterThanOrEqual(title!.y1);
              expect((button!.y1 + button!.y2) / 2, id).toBeLessThan((title!.y1 + title!.y2) / 2);
            }
          }
          await steps(`engine-machines-forget-${tag}`, [
            tap({ id: "forget-computer" }),
            waitFor(lit(MACHINE_WORDS.forgetMessage(computer)), 20_000),
            see(lit(MACHINE_WORDS.forgetTitle(computer))),
          ]);
          await shoot(`engine-machines-forget-${tag}`, "dark");
          await steps(`engine-machines-kept-${tag}`, [
            tap("Cancel"),
            see({ id: "forget-computer" }),
          ]);
        }
      } finally {
        textSize("large");
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );

  it(
    "on the engine: F-090 F-102: on iPhone, a turn that fails ends in its card, the triangle, the bot couldn't finish it and the engine's reason beside the run's closed activity line; Dismiss folds the card to its line, which opens it again",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Its agent reads, then won't run on the bot's model: the turn fails.
      const [bramble] = await engineBots(url, credential, ["Bramble"], ENGINE_REFUSER);
      const key = await engineTask(url, credential, bramble!, "Plan the beds", "Endings check");
      launch({ fresh: true, engine: true });
      await steps("engine-endings-card", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bramble}` }, 60_000),
        ...openBotTasks(bramble!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        scrollTo({ id: "run-line" }, "DOWN", 120_000),
        still,
        see({ id: "turn-error-title", text: "Bramble couldn't finish (this|an earlier) turn" }),
        see({ id: "turn-error-reason", text: lit(MODEL_REFUSED_LINE) }),
        // The engine keeps the turn's sentence alone: no Details and no Raw.
        notSee({ id: "turn-error-raw-toggle" }),
        notSee({ id: "turn-error-details" }),
        see({ id: "run-line", text: "Failed.* · 1 action.*" }),
        notSee({ id: "action-line" }),
      ]);
      await shootPostures("engine-turn-error");
      await steps("engine-endings-dismiss", [
        tap({ id: "turn-error-dismiss" }),
        waitFor({ id: "turn-error-line" }, 10_000),
        notSee({ id: "turn-error" }),
        tap({ id: "turn-error-line" }),
        waitFor({ id: "turn-error" }, 10_000),
      ]);
    },
  );

  /** The engine the check runs on, which `pnpm mobile:check` starts for checks tagged `engine`. */
  const ownEngine = () => {
    if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    return env.engine;
  };

  it(
    "on the engine: F-707 F-708 F-706 F-238 F-622 F-721: iPhone Home opens waiting work, starts tasks, keeps drafts and switches chats",
    { tags: ["engine"], timeout: 40 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      const names = ["Pip", "Otto", "Ada", "Fern"];
      const [pip] = await engineBots(url, credential, ["Pip"], ENGINE_WORK_ASKER);
      const [otto] = await engineBots(url, credential, ["Otto"], ENGINE_APPROVER);
      const [ada] = await engineBots(url, credential, ["Ada"], ENGINE_NOTER);
      onTestFinished(async () => {
        // Stopping a turn leaves its question open, so Pip would still be waiting.
        await engineLeave(url, credential, pip!);
        await engineRemoveBots(url, credential, names);
      });
      const [fern] = await engineBots(url, credential, ["Fern"]);
      const working = await engineWorking(url, credential, fern!);
      const question = await engineTask(
        url,
        credential,
        pip!,
        "Water the garden",
        "Watering schedule",
      );
      await until("the first question", async () =>
        (await engineRequests(url, credential, question)).find((row) => row.status === "open"),
      );
      const approval = await engineTask(url, credential, otto!, "Tidy the shed", "Garden tools");
      const recent = await engineTask(url, credential, ada!, "Two packets of beans", "Seed order");
      const back = { id: "back" };
      const home = { id: "home" };
      const field = { id: "composer-field" };
      const start = { id: "home-new-task" };
      const words = "Plan a Saturday walk";
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await steps("home-work", [
        waitFor(home, 120_000),
        waitFor({ id: `need-${question}`, text: ".*Question.*" }, 60_000),
        waitFor({ id: `need-${approval}`, text: ".*Approval.*" }, 60_000),
        see({ id: `need-preview-${approval}`, text: "Run a command" }),
        see({ id: `need-call-${approval}`, text: lit(ENGINE_TO_APPROVE) }),
        waitFor({ id: `recent-${recent}` }),
        waitFor({ id: `recent-${working}`, text: ".*Working.*" }),
        see(start),
        see({ id: "settings-button" }),
        see({ id: "search-button" }),
        see({ id: "home-needs", text: "Needs you" }),
        see({ id: "home-recent", text: "Recent" }),
        see({ id: "home-bots", text: "Bots" }),
        see({ id: "new-bot-open" }),
      ]);
      const boxes = await layout();
      const box = (id: string) => {
        expect(boxes.get(id), id).toHaveLength(1);
        return boxes.get(id)![0]!;
      };
      const list = box("home");
      const bottom = list.y2;
      const needs = box("home-needs");
      const recentHeading = box("home-recent");
      const bots = box("home-bots");
      expect(needs.y2).toBeLessThanOrEqual(recentHeading.y1);
      expect(recentHeading.y2).toBeLessThanOrEqual(bots.y1);
      const besideBots = (id: string) => {
        const item = box(id);
        expect(item.x1).toBeGreaterThanOrEqual(bots.x2);
        expect(Math.abs(item.y1 + item.y2 - bots.y1 - bots.y2)).toBeLessThanOrEqual(4);
      };
      besideBots("new-bot-open");
      // F-624 also checks that Sort is absent when the engine offers no arrangement.
      if (boxes.has("home-sort")) besideBots("home-sort");
      const controls = ["settings-button", "search-button", start.id];
      if (isDuo) {
        const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        expect(["left", "right"]).toContain(shape.bar);
        for (const id of controls) {
          const item = box(id);
          const x = (item.x1 + item.x2) / 2;
          if (shape.bar === "left") expect(x, id).toBeLessThan(shape.safe.left);
          else expect(x, id).toBeGreaterThan(shape.width - shape.safe.right);
        }
      } else {
        for (const id of controls) expect(box(id).y2, id).toBeLessThanOrEqual(list.y1 + 1);
        expect(box(start.id).x1).toBeGreaterThanOrEqual(box("search-button").x2);
      }
      const keyboard = () =>
        until("the composer above the keyboard", async () => {
          const composer = (await layout()).get("composer")?.[0];
          return composer && composer.y2 < bottom * 0.8 ? true : null;
        });
      await shoot("home-work", "dark");
      await steps("home-question", [
        tap({ id: `need-${question}` }),
        waitFor({ id: "question-card" }, 60_000),
        see({ id: "question-title", text: lit(ENGINE_BED) }),
      ]);
      await shoot("home-question", "dark");
      await steps("home-approval", [
        tap(back),
        waitFor({ id: `need-${approval}` }),
        tap({ id: `need-${approval}` }),
        waitFor({ id: "approval-card" }, 60_000),
        see({ id: "approval-title", text: "Run a command" }),
        see({ id: "approval-call", text: lit(ENGINE_TO_APPROVE) }),
      ]);
      await shoot("home-approval", "dark");
      await steps("home-recent", [
        tap(back),
        waitFor({ id: `recent-${recent}` }),
        tap({ id: `recent-${recent}` }),
        waitFor(lit("Noted: Two packets of beans"), 60_000),
        typeInto("composer-field", "Add another packet"),
        tap(back),
        waitFor({ id: `recent-${recent}`, text: ".*Draft.*Add another packet.*" }),
      ]);
      await shoot("home-draft", "dark");
      await steps("home-all", [
        scrollTo({ id: "home-all" }, "DOWN"),
        tap({ id: "home-all" }),
        waitFor({ id: `all-${recent}` }),
      ]);
      await shoot("home-all", "dark");
      await steps("home-resume", [
        tap({ id: `all-${recent}` }),
        waitFor({ id: "composer-field", text: ".*Add another packet.*" }),
        tap(back),
        waitFor({ id: "all-tasks" }),
        tap(back),
        waitFor(start),
        tap(start),
        waitFor({ id: "new-task" }),
        waitFor(field),
      ]);
      await keyboard();
      await shoot("home-new", "dark");
      await steps("home-choose", [
        typeInto("composer-field", words),
        tap({ id: "new-task-bot" }),
        waitFor({ id: `choose-${ada}` }),
      ]);
      await shoot("home-bots", "dark");
      await steps("home-unsent", [
        tap({ id: `choose-${pip}` }),
        waitFor({ id: "new-task-bot", text: ".*Pip.*" }),
        tap({ id: "new-task-bot" }),
        waitFor({ id: `choose-${ada}` }),
        tap({ id: `choose-${ada}` }),
        waitFor({ id: "new-task-bot", text: ".*Ada.*" }),
        see({ id: "composer-field", text: `.*${words}.*` }),
      ]);
      await keyboard();
      await steps("home-save", [
        tap(back),
        waitFor({ id: `recent-new:${ada}`, text: `.*Draft.*${words}.*` }),
      ]);
      expect(await engineTasks(url, credential, ada!)).toHaveLength(2);
      await shoot("home-unsent", "dark");
      await steps("home-send", [
        tap({ id: `recent-new:${ada}` }),
        waitFor({ id: "composer-field", text: `.*${words}.*` }),
        tap({ id: "send" }),
        waitFor(lit(`Noted: ${words}`), 90_000),
        { longPressOn: back },
        waitFor("Home"),
        see(".*Seed order.*"),
      ]);
      await shoot("home-back-menu", "dark");
      await steps("home-switch", [
        tap(".*Seed order.*"),
        waitFor({ id: "composer-field", text: ".*Add another packet.*" }),
        { longPressOn: back },
        tap("Home"),
        waitFor(start),
        tap(start),
        waitFor({ id: "new-task-bot", text: ".*Ada.*" }),
        tap(back),
        waitFor(home),
        notSee({ id: `recent-new:${ada}` }),
        scrollTo({ id: `bot-${ada}` }, "DOWN"),
      ]);
      await shoot("home-roster", "dark");
      await steps("home-held", [
        ...holdUntilShown({ id: `bot-${ada}` }, "Profile", "Hold Ada"),
        see("Copy link"),
      ]);
      await shoot("home-held", "dark");
      await steps("home-close-menu", [tap({ point: "5%,10%" }), waitGone("Profile")]);
      if (shots) {
        textSize("accessibility-extra-extra-extra-large");
        try {
          await steps("home-large", [
            scrollTo({ id: `need-${question}` }, "UP", LARGEST_TEXT_SCROLL_MS),
            still,
          ]);
          await shoot("home-large", "dark");
        } finally {
          textSize("large");
        }
      }
      expect(await engineTasks(url, credential, ada!, 3)).toHaveLength(3);
    },
  );

  it(
    "on the engine: F-720: iPhone Home's bot rows say what each bot is doing",
    { tags: ["engine"], timeout: 20 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      const names = ["Pip", "Fern", "Ada", "Otto"];
      const [pip] = await engineBots(url, credential, ["Pip"], ENGINE_WORK_ASKER);
      const [ada] = await engineBots(url, credential, ["Ada"], ENGINE_NOTER);
      onTestFinished(async () => {
        await engineLeave(url, credential, pip!);
        await engineRemoveBots(url, credential, names);
      });
      const [fern, otto] = await engineBots(url, credential, ["Fern", "Otto"]);
      const working = await engineWorking(url, credential, fern!);
      const question = await engineTask(url, credential, pip!, "Water the garden", "Watering");
      await until("the question", async () =>
        (await engineRequests(url, credential, question)).find((row) => row.status === "open"),
      );
      await engineTask(url, credential, ada!, "Two packets of beans", "Seed order");
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await steps("bot-rows", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `need-${question}` }, 60_000),
        waitFor({ id: `recent-${working}`, text: ".*Working.*" }, 60_000),
        waitFor({ id: "home-bots" }),
        still,
      ]);
      await shoot("home-bot-rows", "dark");
      // From the screen's hierarchy, so a row below the folded Duo's fold is read too.
      const boxes = await until("Ada's line", async () => {
        const at = await layout();
        return at.get(`bot-preview-${ada}`)?.[0]?.text === "Noted: Two packets of beans"
          ? at
          : null;
      });
      const text = (id: string) => boxes.get(id)?.[0]?.text;
      expect(text(`bot-time-${fern}`)).toBe("Working");
      expect(text(`bot-preview-${pip}`)).toBe("Waiting for you: a question");
      const list = boxes.get("home")![0]!;
      for (const id of [pip, fern, ada, otto]) {
        const row = boxes.get(`bot-${id}`)?.[0];
        expect(row, id).toBeDefined();
        // Still one bot row tall, so four bots fit under Needs you and Recent.
        expect(row!.y2 - row!.y1, id).toBeLessThanOrEqual(69);
        if (!isDuo) expect(row!.y2, id).toBeLessThanOrEqual(list.y2 + 1);
      }
    },
  );

  it(
    "on the engine: F-704 F-705 F-073 F-112 F-113 F-292 F-302 F-303 F-663: iPhone answers in the composer, keeps the question and draft through a relaunch, and approves with activity closed",
    { tags: ["engine"], timeout: 75 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      const [sage] = await engineBots(url, credential, ["Sage"], ENGINE_ASKER);
      // Its first message starts the turn that asks the route.
      const key = await engineTask(
        url,
        credential,
        sage!,
        "Plan Saturday's walk",
        "Question check",
      );
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      /** The card's title, brought into view with the keyboard put away. */
      const toTitle: Step[] = [
        waitFor({ id: "question-card" }, 300_000),
        // The folded Duo's right edge is outside the transcript.
        dismissKeyboard,
        still,
        scrollTo({ id: "question-title" }, "UP"),
        still,
      ];
      /** Sage is asked again: the next turn's question comes. */
      const ask = (text: string): Step[] => [
        typeInto("composer-field", text),
        // The cover's keyboard can move Send after Maestro reads its position.
        dismissKeyboard,
        still,
        tap({ id: "send" }),
        waitGone({ id: "send" }),
        ...toTitle,
      ];
      const open: Step[] = [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `need-${key}` }, 120_000),
        tap({ id: `need-${key}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ];
      // Only a paired phone keeps drafts across launches.
      onTestFinished(async () => void (await revokeDevices(url, credential)));
      launch({ fresh: true, engine: "joined" });
      const link = await engineLink(url, credential);
      await withSetupCode("engine-questions-join", link, () =>
        steps("engine-questions-join", [
          waitFor({ id: "welcome" }, 120_000),
          scrollTo({ id: "paste-setup-code" }, "DOWN"),
          tap({ id: "paste-setup-code" }),
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
        ]),
      );
      await steps("engine-questions-open", open);
      const resting = await waitForLayout("composer at rest", (at) => at.get("composer")?.[0]);

      // One question: shown in full, and the chat waits for you.
      await steps("engine-questions-ask", [
        ...toTitle,
        see({ id: "answer-bar", text: lit(`Answering Sage: ${ENGINE_ROUTE}`) }),
        see({ id: "question-title", text: lit(ENGINE_ROUTE) }),
        see({ id: "question-dismiss", text: "Dismiss Sage's question" }),
        scrollTo({ id: "question-option-A", text: lit("A, Lake loop") }, "DOWN"),
        scrollTo({ id: "question-option-B", text: lit("B, Ridge trail") }, "DOWN"),
        scrollTo({ id: "question-option-C", text: lit("C, Town walk") }, "DOWN"),
        scrollTo({ id: "question-own" }, "DOWN"),
        scrollTo({ id: "running-text", text: "Waiting for you" }, "DOWN"),
      ]);
      if (await shoot()) {
        await steps("engine-questions-pending-picture", [see({ id: "question-dismiss" }), still]);
        await shootPostures("engine-question-pending");
      }

      // A tap answers it: the card folds to the letter and the answer, and the turn goes on.
      const route = `${lit(ENGINE_ROUTE)} Answered A, Lake loop\\.`;
      await steps("engine-questions-answer", [
        ...scrollToChat({ id: "question-option-A" }, "UP"),
        tap({ id: "question-option-A" }),
        waitFor({ id: "question-folded", text: route }, 60_000),
        notSee({ id: "question-card" }),
        waitGone({ id: "running" }, 180_000),
        scrollTo({ id: "question-folded", text: route }, "UP"),
      ]);
      await shoot("engine-question-answered");

      const bar = { id: "answer-bar", text: lit(`Answering Sage: ${ENGINE_TRIP_NAME}`) };
      const draft = { id: "composer-field", text: "Coast weekend" };
      await steps("engine-questions-typed-ask", [
        ...ask("And a name for it?"),
        ...scrollToChat({ id: "question-own" }, "DOWN"),
      ]);
      await waitForLayout(
        "the keyboard to close",
        (at) => at.get("composer")?.[0]?.y2 === resting.y2,
      );
      await steps("engine-questions-own-answer", [
        tap({ id: "question-own" }),
        see(bar),
        notSee({ id: "question-own-row" }),
      ]);
      // Check focus before typeInto taps the field itself.
      const raised = resting.y2 * 0.8;
      await waitForLayout("Own answer raises the composer", (at) => {
        const composer = at.get("composer")?.[0];
        return composer && composer.y2 < raised;
      });
      await steps("engine-questions-type", [
        typeInto("composer-field", "Coast weekend"),
        notSee({ id: "mode-word" }),
      ]);
      await waitForLayout("the question and Send above the keyboard", (at) => {
        const question = at.get("answer-bar")?.[0];
        const send = at.get("send")?.[0];
        const composer = at.get("composer")?.[0];
        return question &&
          send &&
          composer &&
          composer.y2 < raised &&
          question.y2 <= composer.y1 + 1 &&
          send.y2 <= composer.y2 + 1
          ? true
          : null;
      });
      await shoot("engine-question-typing");
      await steps("engine-questions-separate", [
        tap({ id: "answer-clear" }),
        waitFor({ id: "answer-resume" }),
        notSee({ id: "answer-bar" }),
        see(draft),
        still,
      ]);
      await shoot("engine-question-separate");
      await steps("engine-questions-resume", [
        tap({ id: "answer-resume" }),
        waitFor(bar),
        see(draft),
        still,
      ]);
      launch({ engine: "joined" });
      await steps("engine-questions-relaunch", [
        ...open,
        waitFor(bar, 120_000),
        waitFor(draft),
        still,
      ]);
      await shootPostures("engine-question-restored");
      await steps("engine-questions-typed-send", [
        tap({ id: "send" }),
        waitFor(
          { id: "question-folded", text: `${lit(ENGINE_TRIP_NAME)} Answered Coast weekend\\.` },
          60_000,
        ),
        waitGone({ id: "running" }, 180_000),
      ]);

      // Dismissed: no answer is sent, the card folds to Dismissed, and the turn goes on.
      await steps("engine-questions-dismiss", [
        ...ask("Plan it once more"),
        // Centering the card's × can scroll it behind the answer bar's × on the cover.
        { tapOn: { id: "jump-to-latest", optional: true } },
        waitGone({ id: "jump-to-latest" }, 20_000),
        still,
        tap({ id: "question-dismiss" }),
        waitFor({ id: "question-folded", text: `${lit(ENGINE_ROUTE)} Dismissed\\.` }, 60_000),
        waitGone({ id: "running" }, 180_000),
      ]);
      await shoot("engine-question-dismissed");

      // The engine took each answer as given.
      expect(
        (await engineRequests(url, credential, key)).map(({ status, answer }) => ({
          status,
          answer,
        })),
      ).toEqual([
        { status: "answered", answer: { optionId: "route-1" } },
        { status: "answered", answer: { text: "Coast weekend" } },
        { status: "skipped", answer: null },
      ]);

      const [bracken] = await engineBots(url, credential, ["Bracken"], ENGINE_APPROVER);
      // Its stop closes the approval with the turn.
      onTestFinished(() => engineLeave(url, credential, bracken!));
      const approvalTask = await engineTask(
        url,
        credential,
        bracken!,
        "Tidy the shed",
        "Pending approval check",
      );
      launch({ engine: "joined" });
      await steps("engine-approval-chat", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `need-${approvalTask}` }, 120_000),
        tap({ id: `need-${approvalTask}` }),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ id: "approval-card" }, 180_000),
        see({ id: "approval-title", text: "Run a command" }),
        see({ id: "approval-call", text: lit(ENGINE_TO_APPROVE) }),
        see({ id: "approval-approve", text: "Approve" }),
        see({ id: "approval-deny", text: "Deny" }),
        notSee({ id: "pending-approval" }),
        notSee({ id: "action-line" }),
        still,
      ]);
      await shootPostures("engine-approval");
      await steps("engine-approve", [
        tap({ id: "approval-approve" }),
        waitFor(
          {
            id: "approval-folded",
            text: lit(`Allowed once. Run a command. ${ENGINE_TO_APPROVE}`),
          },
          60_000,
        ),
        notSee({ id: "approval-approve" }),
        notSee({ id: "approval-deny" }),
        waitGone({ id: "running" }, 120_000),
      ]);
      await shoot("engine-approved");
      expect(await engineRequests(url, credential, approvalTask)).toMatchObject([
        { kind: "approval", status: "answered", answer: { optionId: "accept" } },
      ]);
    },
  );

  it(
    "on the engine: F-668: at the largest text size a pending question stays reachable above the keyboard",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      const [flint] = await engineBots(url, credential, ["Flint"], ENGINE_LONG_ASKER);
      // Its first turn writes a long itinerary; the next asks the trip's name and waits.
      const key = await engineTask(url, credential, flint!, "Plan the trip", "Trip questions");
      // Queued after the itinerary's turn, never steered into it.
      await engineSend(url, credential, key, "And what should we call it?", "queue");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      launch({ fresh: true, engine: true });
      await steps("engine-ax5-open-question-task", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${flint}` }, 60_000),
        ...openBotTasks(flint!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "composer-field" }),
        waitFor({ id: "question-card" }, 180_000),
      ]);
      const jump = { id: "jump-to-latest" };
      textSize("accessibility-extra-extra-extra-large");
      try {
        await steps("engine-ax5-read-back", [
          {
            repeat: {
              times: 4,
              while: { notVisible: jump },
              // A drag in the transcript dismisses the multiline composer's keyboard.
              commands: [{ swipe: { from: { id: "transcript" }, direction: "DOWN" } }, still],
            },
          },
          see(jump),
        ]);
        const resting = (await layout()).get("composer")?.[0];
        expect(resting).toBeDefined();
        await steps("engine-ax5-jump-to-question", [
          typeInto("composer-field", "Friday\nSaturday\nSunday"),
          see({ id: "answer-bar", text: lit(`Answering Flint: ${ENGINE_TRIP_NAME}`) }),
          see(jump),
          tap(jump),
          waitGone(jump),
        ]);
        await steps("engine-ax5-focus-answer", [
          see({ id: "answer-bar", text: lit(`Answering Flint: ${ENGINE_TRIP_NAME}`) }),
          typeInto("composer-field", "Weekend by the coast"),
        ]);
        await until("the question and composer above the keyboard", async () => {
          const boxes = await layout();
          const transcript = boxes.get("transcript")?.[0];
          const field = boxes.get("answer-bar")?.[0];
          const send = boxes.get("send")?.[0];
          const composer = boxes.get("composer")?.[0];
          const header = boxes.get("chat-header-overlay")?.[0];
          const top = header ? header.y2 + CHAT_HEADER_FADE : transcript?.y1;
          return (
            top !== undefined &&
            resting &&
            field &&
            send &&
            composer &&
            composer.y2 < resting.y2 - resting.y2 * 0.15 &&
            field.y1 >= top - 1 &&
            field.y2 <= composer.y1 + 1 &&
            send.y2 <= composer.y2 + 1
          );
        });
        await shoot("engine-chat-ax5-typed-answer");
        if (canUnfold) {
          try {
            await duoPosture("wide");
            await shoot("engine-chat-ax5-open-wide-keyboard");
          } finally {
            await duoPosture("folded");
          }
        }
      } finally {
        textSize("large");
      }
    },
  );

  it(
    "on the engine: F-662: iPhone chat keeps one closed activity line per run and shows a waiting question",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [briar] = await engineBots(url, credential, ["Briar"], ENGINE_WORKER);
      const [thistle] = await engineBots(url, credential, ["Thistle"], ENGINE_WORK_ASKER);
      onTestFinished(() => engineLeave(url, credential, thistle!));
      const done = await engineTask(url, credential, briar!, "Show your work", "Show your work");
      const asking = await engineTask(url, credential, thistle!, "Water the beds", "Bed question");
      const completedTask = { id: `task-${done}` };
      const line = { id: "run-line", text: "Worked.* · 2 actions.*" };
      const reply = { text: lit(ENGINE_WORKED) };
      launch({ fresh: true, engine: true });
      await steps("engine-activity-closed", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${briar}` }, 60_000),
        ...openBotTasks(briar!),
        waitFor(completedTask, 60_000),
        tap(completedTask),
        waitFor(reply, 120_000),
        scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS),
        still,
        see(reply),
        notSee({ id: "reply-ellipsis" }),
        notSee({ id: "running" }),
        notSee({ id: "action-line" }),
        notSee({ id: "thought-line" }),
      ]);
      const closed = await layout();
      expect(closed.get("run-line")).toHaveLength(1);
      expect(closed.get("turn-user")![0]!.y2).toBeLessThanOrEqual(closed.get("run-line")![0]!.y1);
      expect(closed.get("run-line")![0]!.y2).toBeLessThanOrEqual(closed.get("turn-bot")![0]!.y1);
      await shoot("engine-activity");
      await steps("engine-activity-open", [tap(line), waitFor({ id: "action-line" })]);
      await shoot("engine-activity-open");
      await steps("engine-activity-reclose", [
        tap(line),
        waitGone({ id: "action-line" }),
        see(line),
      ]);

      // The other bot's run waits on its question: the card shows, its activity closed.
      const bed = { id: "question-title", text: lit(ENGINE_BED) };
      await steps("engine-activity-question", [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${briar}` }, 60_000),
        ...backToBots(),
        waitFor({ id: "home" }, 120_000),
        ...openBotTasks(thistle!),
        waitFor({ id: `task-${asking}` }, 60_000),
        tap({ id: `task-${asking}` }),
        waitFor({ id: "question-card" }, 120_000),
        scrollTo(bed, "DOWN"),
        notSee({ id: "action-line" }),
      ]);
      await shoot("engine-activity-question");
      // Answered, so its turn ends and leaves nothing open.
      await steps("engine-activity-question-answered", [
        ...scrollToChat({ id: "question-option-A" }, "DOWN"),
        tap({ id: "question-option-A" }),
        waitFor({ id: "question-folded" }, 60_000),
        waitGone({ id: "running" }, 120_000),
      ]);
    },
  );

  it(
    "on the engine: F-091 F-093 F-293 F-429 F-430 F-431: on iPhone, an action is a card the column's width that opens where it was tapped to its readable view, with Raw a tab further, stays open after leaving the task and coming back, and touch and hold copies exactly the result it shows",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [yarrow] = await engineBots(url, credential, ["Yarrow"], ENGINE_LOOKER);
      const key = await engineTask(
        url,
        credential,
        yarrow!,
        "Read your instructions",
        "Instructions",
      );
      // F-090: the engine reports no model, so the task's effort is what the run's record names.
      await engineTaskEffort(url, credential, key, "high");
      // The agent's read of the bot's instructions, as a command, as the card's line starts.
      const read = ".*cat AGENTS\\.md.*";
      const readLine = async () =>
        (await layout()).get("action-line")?.find((box) => /cat AGENTS\.md/.test(box.text));
      // Arguments and Result share an id. On the folded Duo the result can be below the composer.
      const rawResult = { id: "action-raw-block-text", text: lit(ENGINE_INSTRUCTIONS) };
      const showRawResult: Step[] = [
        {
          scrollUntilVisible: {
            element: rawResult,
            direction: "DOWN",
            timeout: TRANSCRIPT_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
        see(rawResult),
      ];
      launch({ fresh: true, engine: true });
      await steps("engine-action-card", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${yarrow}` }, 60_000),
        ...openBotTasks(yarrow!),
        waitFor({ id: `bot-tasks-${yarrow}` }, 20_000),
        tap({ id: `task-${key}` }),
        waitFor({ text: lit(ENGINE_LOOKED) }, 120_000),
        // From the top, so that the line comes up from below, clear of the header's band.
        scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
        ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "run-line", text: ".*actions?.*" }),
        scrollTo({ id: "action-line", text: read }, "DOWN", TRANSCRIPT_SCROLL_MS),
        still,
        notSee({ id: "action-readable" }),
        see({ id: "run-record", text: "requested effort high" }),
      ]);
      await shoot("engine-action-closed");
      const view = (await layout()).get("transcript")![0]!;
      const closed = (await readLine())!;
      // F-430: a card the column's width, never less than a touch target tall.
      expect(closed.y2 - closed.y1).toBeGreaterThanOrEqual(TOUCH.taskRow);
      expect(closed.x1).toBeLessThan(view.x1 + 24);
      expect(closed.x2).toBeGreaterThan(view.x2 - 24);

      // F-431: touch and hold offers Copy result, which copies exactly the result. A placeholder,
      // read back first, makes a Copy that did nothing fail the check.
      setPasteboard("engine-action-copied", "Clawtrate action check: before Copy result");
      await steps("engine-action-hold", [
        { longPressOn: { id: "action-line", text: read } },
        waitFor("Copy result", 10_000),
        // Readable doesn't repeat the command the line shows; the sheet copies it (#2428).
        see("Copy command"),
      ]);
      await shoot("engine-action-hold");
      await steps("engine-action-copied", [
        tap("Copy result"),
        waitGone("Copy result", 10_000),
        see({ id: "transcript" }),
      ]);
      expect(pasteboard()).toBe(ENGINE_INSTRUCTIONS);

      // F-293: a tap opens it in place, and the line stays where it was tapped.
      await steps("engine-action-open", [tap({ id: "action-line", text: read })]);
      const open = (await readLine())!;
      expect(Math.abs(open.y1 - closed.y1)).toBeLessThanOrEqual(1);
      await steps("engine-action-readable", [
        scrollTo({ id: "action-result" }, "DOWN"),
        see({ id: "action-readable" }),
      ]);
      await shoot("engine-action-open");

      // F-093: Raw, the call and its result as the engine keeps them.
      await steps("engine-action-raw", [
        scrollTo({ id: "transcript-start" }, "UP"),
        still,
        see({ id: "action-tab-readable", selected: true }),
        tap({ id: "action-tab-raw", below: { id: "transcript-start" } }),
        see({ id: "action-tab-raw", selected: true }),
        // #2420: the call as the agent gave it, with the folder it ran in.
        waitFor(
          { id: "action-raw-block-text", text: `(?s).*"cwd": "${lit(ENGINE_FOLDER)}".*` },
          30_000,
        ),
        ...showRawResult,
      ]);
      await shoot("engine-action-raw");

      // F-429: leaving the task and coming back, it is still open, on Raw.
      await steps("engine-action-kept", [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${yarrow}` }, 20_000),
        tap({ id: `task-${key}` }),
        // It opens at its end: the open card's line is above, with its Raw under it.
        waitFor({ id: "transcript" }, 60_000),
        scrollTo({ id: "action-line", text: read }, "UP", TRANSCRIPT_SCROLL_MS),
        see({ id: "action-tab-raw", selected: true }),
        ...showRawResult,
      ]);

      // F-090: the run's id is off its record; touch and hold on the run line copies it.
      setPasteboard("engine-run-copied", "Clawtrate action check: before Copy run id");
      await steps("engine-run-hold", [
        ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "UP", TRANSCRIPT_SCROLL_MS),
        { longPressOn: { id: "run-line", text: ".*actions?.*" } },
        waitFor("Copy run id", 10_000),
      ]);
      await shoot("engine-run-hold");
      await steps("engine-run-copied", [
        tap("Copy run id"),
        waitGone("Copy run id", 10_000),
        see({ id: "transcript" }),
      ]);
      expect(pasteboard()).not.toBe("Clawtrate action check: before Copy run id");
    },
  );

  it(
    "on the engine: F-423 F-090 F-429: an exposed thought opens above its iPhone reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [fennel] = await engineBots(url, credential, ["Fennel"], ENGINE_THINKER);
      const key = await engineTask(
        url,
        credential,
        fennel!,
        "When do they go in?",
        "Reasoning check",
      );
      const other = await engineTask(url, credential, fennel!, "Is the shed locked?", "Shed check");
      const line = { id: "thought-line", text: "Thought.*" };
      const body = { id: "thought-text", text: lit(ENGINE_THOUGHT) };
      const task = { id: `task-${key}` };
      launch({ fresh: true, engine: true });
      await steps("engine-thought-reply", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${fennel}` }, 60_000),
        ...openBotTasks(fennel!),
        waitFor(task, 60_000),
        tap(task),
        waitFor({ text: lit(ENGINE_THOUGHT_REPLY) }, 120_000),
        scrollTo(line, "UP"),
        still,
        notSee({ id: "thought-text" }),
        notSee({ id: "thought-raw-toggle" }),
      ]);
      // A run that only thought has one line: its thought's own.
      const closed = await layout();
      expect(closed.get("thought-line")).toHaveLength(1);
      expect(closed.get("turn-bot")).toHaveLength(1);
      expect(closed.get("thought-line")![0]!.y2).toBeLessThanOrEqual(
        closed.get("turn-bot")![0]!.y1 + 1,
      );
      for (const id of ["action-line", "run-line"]) expect(closed.has(id), id).toBe(false);
      await shoot("engine-thought-closed");
      await steps("engine-thought-open", [
        tap(line),
        waitFor(body),
        see({ id: "thought-raw-toggle" }),
        still,
      ]);
      // The thought opens above its reply.
      const open = await layout();
      expect(open.get("thought-text")![0]!.y2).toBeLessThanOrEqual(
        open.get("turn-bot")![0]!.y1 + 1,
      );
      await shoot("engine-thought-open");
      await steps("engine-thought-raw", [
        tap({ id: "thought-raw-toggle" }),
        ...scrollToChat({ id: "action-raw" }, "DOWN"),
      ]);
      await shoot("engine-thought-raw");
      // Another task, then this one again: the thought is still open.
      await steps("engine-thought-return", [
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${fennel}` }, 20_000),
        tap({ id: `task-${other}` }),
        waitFor({ id: "turn-bot" }, 60_000),
        notSee(body),
        tap({ id: "back" }),
        waitFor(task),
        tap(task),
        ...scrollToChat(body, "UP", TRANSCRIPT_SCROLL_MS),
      ]);
    },
  );

  /** A bot of `name` on the check's engine whose turns hold their replies, and a way to let them go on. */
  const holdingBot = async (name: string, job = ENGINE_HOLDER) => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const { url, credential } = engine;
    const [bot] = await engineBots(url, credential, [name], job);
    /** The task's status as the engine says it. */
    const status = async (key: string) =>
      (await engineTasks(url, credential, bot!, 2)).find((each) => each.key === key)?.status;
    /** Whether the engine says the bot works on the task. */
    const working = async (key: string) => (await status(key)) === "running";
    /** A check that fails leaves no held turn of the task behind on the engine the checks share. */
    const held = (key: string) => {
      // A turn that ends meanwhile has nothing left to stop.
      onTestFinished(async () => {
        if (await working(key)) await engineStop(url, credential, key).catch(() => {});
      });
      return key;
    };
    const task = async (text: string, title: string) =>
      held(await engineTask(url, credential, bot!, text, title));
    /** A task with no message yet. */
    const newTask = async (label: string) =>
      held(await engineNewTask(url, credential, bot!, label));
    /** Each of the task's held replies goes on `times` stages, once the engine holds the reply. */
    const goOn = async (key: string, times = 1) => {
      await engineHeld(url, credential, key);
      for (let i = 0; i < times; i += 1) await engineGoOn(url, credential, bot!);
    };
    /** The engine says the task's turn finished: it runs no more, and it was not stopped or failed. */
    const finished = async (key: string) => expect(await status(key)).toBe("done");
    return { engine, bot: bot!, task, newTask, held, goOn, status, working, finished };
  };

  it(
    "on the engine: F-020 F-323: on iPhone, a run started on the gateway shows its bot working on Home, its avatar moving, and in its open chat what it writes; quit while a run goes on, the app opened again shows it running, then how it ended",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const { engine, bot, task, goOn, working, finished } = await holdingBot("Rook");
      const title = "Anything new";
      const asked = "Anything new today?";
      const again = "And what else?";
      const key = await task(asked, title);
      const row = { id: `bot-${bot}` };
      const taskRow = `task-${lit(key)}`;
      launch({ fresh: true, engine: true });
      await steps("working", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ ...row, text: "Rook, working, .*" }, 90_000),
        see({ id: "state-working", childOf: row }),
        see({ id: "avatar-working", childOf: row }),
        see({ id: `bot-time-${bot}`, text: "now" }),
      ]);
      // The working avatar moves: frames of its place on screen differ.
      const home = await layout();
      await expectMoving(
        bot,
        workingAvatar(home, bot)!,
        home.get("home")![0]!.x2,
        (line) => void annotate(line),
      );
      // The reply goes on to several screens, still being written.
      await goOn(key);
      const opened = await steps("open-run", [
        ...openBotTasks(bot),
        waitFor({ id: taskRow, text: `${lit(title)}, working, now` }, 30_000),
        see({ id: "state-working", childOf: { id: taskRow } }),
        tap({ id: taskRow }),
        ...loadOrTryAgain(`${lit(HELD_FIRST)}.*`),
        // Text streams with no tool call: the bot is writing, not thinking. The task opens at its
        // end and follows it.
        waitFor({ id: "running-text", text: "Writing" }, 60_000),
        see({ id: "running-avatar-live" }),
      ]);
      const retried = triedAgain(opened);
      if (retried) await annotate(retried.message, retried.type);
      await shoot("running");

      // The engine's machine page has no Disconnect: F-665 covers the chat's connection notices.
      await goOn(key);
      await steps("run-finished", [
        waitGone({ id: "running" }, 240_000),
        // The reply's last words: the turn wrote it whole.
        waitFor(lit(heldDone(asked)), 60_000),
        {
          scrollUntilVisible: {
            element: { text: `${lit(HELD_FIRST)}.*` },
            direction: "UP",
            timeout: 60_000,
          },
        },
      ]);

      await finished(key);

      // Quit while the next run goes on.
      await engineSend(engine.url, engine.credential, key, again);
      await until("the check's second run on the engine", () => working(key));
      quit();
      // Closing the app stopped nothing: the engine still runs it.
      expect(await working(key)).toBe(true);
      launch({ engine: true });
      await steps("reopened", [
        waitFor({ ...row, text: "Rook, working, .*" }, 90_000),
        ...openBotTasks(bot),
        waitFor({ id: taskRow, text: `${lit(title)}, working, now` }, 30_000),
        tap({ id: taskRow }),
        waitFor({ id: "turn-bot" }, 90_000),
        scrollTo({ id: "running" }, "DOWN", 180_000),
      ]);
      await goOn(key, 2);
      await steps("reopened-run-finished", [
        waitGone({ id: "running" }, 300_000),
        waitFor(lit(heldDone(again)), 60_000),
        tap({ id: "back" }),
        waitFor({ id: taskRow }),
        notSee({ id: taskRow, text: `${lit(title)}, working, now` }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
      await finished(key);
    },
  );

  it(
    "on the engine: F-081 F-084 F-089: on iPhone, while a bot works the chat ends in the status line, the bot's avatar moving beside the phrase, and the line goes only as the run ends",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const { bot, task, goOn, finished } = await holdingBot("Nell");
      const asked = "Write it all down";
      const key = await task(asked, "Status line check");
      // Several screens of it, still being written.
      await goOn(key);
      const taskRow = { id: `task-${lit(key)}` };
      const reply = `${lit(HELD_FIRST)}.*`;
      launch({ fresh: true, engine: true });
      await steps("status-line", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}`, text: "Nell, working, .*" }, 90_000),
        ...openBotTasks(bot),
        waitFor(taskRow, 30_000),
        tap(taskRow),
        waitFor(reply, 90_000),
        scrollTo({ id: "running" }, "DOWN", 180_000),
        // The bot's avatar beside the phrase, one element by the desktop's name.
        waitFor({ id: "running", text: "Nell, thinking: Writing\\." }, 30_000),
        see({ id: "running-text", text: "Writing" }),
        see({ id: "running-avatar-live" }),
      ]);
      await shoot("status-line");
      // The avatar moves: frames of its own place differ, whatever the light across the phrase does.
      const shown = await layout();
      const avatar = shown.get("running-avatar-live")?.[0];
      if (!avatar) throw new Error("The status line shows no working avatar.");
      const look = await moves(avatar, shown.get("transcript")![0]!.x2);
      void annotate(`The status line's avatar: ${lookWords(look)}`);
      if (look.answer === "still")
        throw new Error(stillWords(look, (await layout()).has("running-avatar-live")));
      await goOn(key);
      await steps("status-line-ended", [
        waitGone({ id: "running" }, 240_000),
        // The reply's last words, below the screen once the chat shows the reply from its start:
        // the turn wrote it whole.
        scrollTo({ text: lit(heldDone(asked)) }, "DOWN", 180_000),
        { scrollUntilVisible: { element: { text: reply }, direction: "UP", timeout: 60_000 } },
        tap({ id: "back" }),
        waitFor(taskRow, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
      await finished(key);
    },
  );

  it(
    "on the engine: F-674: iPhone keeps a question open after its turn stops waiting and sends a late answer",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      const [teal] = await engineBots(url, credential, ["Teal"], ENGINE_LATE_ASKER);
      const key = await engineTask(url, credential, teal!, "Plan Saturday", "Route question");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      // The engine's question tool stopped waiting and the turn ended: the question stays open.
      await engineQuestionOpen(url, credential, key);
      const task = { id: `task-${key}` };
      const card = { id: "question-card" };
      const title = { id: "question-title", text: lit(ENGINE_ROUTE) };
      const option = { id: "question-option-A", text: lit("A, Lake loop") };
      const latest = { id: "jump-to-latest" };
      const toEnd: Step = {
        runFlow: { when: { visible: latest }, commands: [tap(latest), waitGone(latest)] },
      };
      launch({ fresh: true, engine: true });
      await steps("engine-late-question-task-list", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${teal}` }, 60_000),
        ...openBotTasks(teal!),
        waitFor({ ...task, text: lit("Route question, needs you") + ROW_TIME }, 120_000),
      ]);
      await shoot("engine-late-question-waiting-task");
      await steps("engine-late-question-stays-open", [
        tap(task),
        waitFor(card, 120_000),
        ...scrollToChat(title, "UP", TRANSCRIPT_SCROLL_MS),
        see(option),
        see({ id: "question-own" }),
        notSee({ id: "question-folded" }),
      ]);
      await shootPostures("engine-late-question-open");

      // The answer goes as a message of its own, which the bot's next turn answers.
      const folded = {
        id: "question-folded",
        text: `${lit(ENGINE_ROUTE)} Answered A, Lake loop\\.`,
      };
      await steps("engine-late-question-answer", [
        toEnd,
        ...scrollToChat(option, "UP", TRANSCRIPT_SCROLL_MS),
        tap(option),
        waitFor(folded, 120_000),
        notSee(card),
        toEnd,
        waitFor({ text: lit(engineLateReply("Lake loop")) }, 120_000),
      ]);
      expect((await engineSent(url, credential, key)).map((sent) => sent.text)).toEqual([
        "Plan Saturday",
        `Answer to "${ENGINE_ROUTE}": Lake loop`,
      ]);
      await steps("engine-late-question-folded-in-view", [
        ...scrollToChat(folded, "UP", TRANSCRIPT_SCROLL_MS),
      ]);
      await shoot("engine-late-question-answered");
      await steps("engine-late-question-answered-task", [
        tap({ id: "back", text: "Back to Teal's tasks" }),
        waitFor(task, 60_000),
        notSee({ ...task, text: lit("Route question, needs you") + ROW_TIME }),
      ]);
    },
  );
  it(
    "on the engine: F-058: on iPhone, two tasks of the same bot run together and each receives its own reply",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const { engine, bot, newTask, goOn, working } = await holdingBot("Chervil", ENGINE_BRIEF);
      const { url, credential } = engine;
      const makeTask = async (label: string, message: string) => {
        const key = await newTask(label);
        return {
          key,
          title: label,
          row: { id: `task-${lit(key)}` },
          message,
          reply: heldDone(message),
        };
      };
      const trail = await makeTask("Trail notes", "Please reply in plain text about the trail.");
      const picnic = await makeTask("Picnic plan", "Reply with a note on the picnic plan.");
      const tasks = [trail, picnic];
      const both = async () =>
        (await Promise.all(tasks.map(({ key }) => working(key)))).every(Boolean);
      const send = (message: string): Step[] => [
        typeInto("composer-field", message),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Chervil" }),
      ];
      launch({ fresh: true, engine: true });
      await steps("parallel-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}` }, 60_000),
        ...openBotTasks(bot),
        waitFor(trail.row),
        tap(trail.row),
        waitFor({ id: "composer-field" }),
      ]);
      // Each reply waits part-written until the check lets it go on.
      await steps("parallel-send-trail", send(trail.message));
      await until("the first run before sending in the other task", () => working(trail.key));
      await steps("parallel-send-picnic", [
        tap({ id: "back", text: "Back to Chervil's tasks" }),
        waitFor(picnic.row),
        tap(picnic.row),
        waitFor({ id: "composer-field" }),
        ...send(picnic.message),
      ]);
      await until("both tasks to run on the engine", both);
      const since = Date.now();
      await steps("parallel-working", [
        tap({ id: "back", text: "Back to Chervil's tasks" }),
        ...tasks.map(({ row, title }) => waitFor({ ...row, text: lit(`${title}, working, now`) })),
      ]);
      await shoot("parallel-tasks-working");
      expect(await both()).toBe(true);
      await annotate(
        `The engine ran ${trail.key} and ${picnic.key} together before and after ${new Date(since).toISOString()}, while the list showed both working (${Date.now() - since} ms).`,
      );
      // Both replies hold; each goes on to its end.
      await goOn(picnic.key, 2);
      for (const task of tasks) {
        const other = task === trail ? picnic : trail;
        await steps(`parallel-reply-${task === trail ? "trail" : "picnic"}`, [
          waitFor(task.row),
          tap(task.row),
          waitFor({ text: lit(task.reply) }, 180_000),
          waitGone({ id: "stop" }),
          see({ text: lit(task.message) }),
          notSee({ text: lit(other.message) }),
          notSee({ text: lit(other.reply) }),
        ]);
        await shoot(task === trail ? "parallel-trail-reply" : "parallel-picnic-reply");
        // The engine holds the task's one message, as the phone sent it.
        expect(await engineSent(url, credential, task.key)).toEqual([
          { text: task.message, files: [], links: [] },
        ]);
        await steps("parallel-back", [
          tap({ id: "back", text: "Back to Chervil's tasks" }),
          waitFor(task.row),
        ]);
      }
    },
  );

  it(
    "on the engine: F-061 F-096 F-281 F-282: on iPhone, paired with write, during a run whose turn takes no message the mode word reads Queue; the message waits as Queued with Edit and Cancel and no Send now, Cancel takes it away, and Start as new task from the mode word's sheet starts one under the same bot while this chat stays open",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const { engine, bot, newTask, held, goOn, working } = await holdingBot("Clove", ENGINE_BRIEF);
      const { url, credential } = engine;
      const title = "Send modes check";
      const key = await newTask(title);
      const asked = "Write it all down";
      const queued = "Queued from the iPhone";
      const started = "Reply with a note on the picnic plan.";
      /** Open the mode word's sheet and choose in it. */
      const menu = (choice: string): Step[] => [
        tap({ id: "mode-word" }),
        waitFor(lit(choice), 10_000),
        tap(lit(choice)),
      ];
      launch({ fresh: true, engine: true });
      await steps("modes-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}` }, 60_000),
        ...openBotTasks(bot),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ]);
      // The reply waits part-written while choosing Queue, cancelling it and starting the new task.
      await steps("modes-queue", [
        typeInto("composer-field", asked),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Clove" }, 120_000),
        typeInto("composer-field", queued),
        // This engine's turns take no message, so the engine queues it.
        waitFor({ id: "mode-word", text: "How to send: Queue" }, 10_000),
        tap({ id: "send" }),
        // The row reads as one element, its state after its words.
        waitFor({ id: "outgoing-waiting", text: `${lit(queued)}, Queued` }, 30_000),
        see({ id: "outgoing-takeBackMessage", text: "Edit" }),
        see({ id: "outgoing-cancelQueued", text: "Cancel" }),
        // The engine refuses Send now next to a turn that takes no message.
        notSee({ id: "outgoing-sendQueuedNow" }),
      ]);
      await shoot("modes-queued");
      // Cancel takes it away, and the run goes on.
      await steps("modes-cancel", [
        tap({ id: "outgoing-cancelQueued" }),
        waitGone({ text: `${lit(queued)}.*` }, 30_000),
        see({ id: "stop", text: "Stop Clove" }),
      ]);
      // Start as new task: this chat stays, its draft clears, and the task is the bot's.
      await steps("modes-new-task", [
        typeInto("composer-field", started),
        ...menu("Start as new task"),
        waitGone({ id: "send" }, 30_000),
        see({ id: "transcript" }),
        see({ id: "stop", text: "Stop Clove" }),
        notSee({ text: `${lit(started)}.*` }),
      ]);
      const newKey = await until("the task Start as new task made", async () => {
        const made = (await engineTasks(url, credential, bot, 3)).find(
          (each) => each.key !== key && !each.isMain,
        );
        return made?.key;
      });
      held(newKey);
      // Both replies hold, the new task's last; each goes on to its end.
      await goOn(newKey, 2);
      // The phone holds a queued message and sends it once it sees the run end: this chat shows the
      // run finished before the engine is read, so a cancelled message still queued would be sent.
      await steps("modes-original-ended", [
        scrollTo({ text: lit(heldDone(asked)) }, "DOWN", 120_000),
        waitGone({ id: "stop" }, 60_000),
        waitGone({ id: "running" }, 60_000),
        notSee({ text: `${lit(queued)}.*` }),
      ]);
      await until("both runs' end", async () => !(await working(key)) && !(await working(newKey)));
      // A while longer, the cancelled message has still gone nowhere.
      for (const at of [0, 2_000, 4_000]) {
        if (at > 0) await new Promise((wait) => setTimeout(wait, 2_000));
        expect(await working(key)).toBe(false);
        expect(await engineSent(url, credential, key)).toEqual([
          { text: asked, files: [], links: [] },
        ]);
      }
      expect(await engineSent(url, credential, newKey)).toEqual([
        { text: started, files: [], links: [] },
      ]);
      await annotate(
        "The new Clove task held the picnic request and its reply. The original held only the first message.",
      );

      const heading = { id: "task-line", text: lit(title) };
      await steps("modes-original-chat", [
        scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
        { swipe: { start: "50%,35%", end: "50%,70%", duration: 450 } },
        still,
        see(heading),
        see({ text: lit(asked) }),
        notSee({ text: `${lit(queued)}.*` }),
        notSee({ text: lit(heldDone(started)) }),
      ]);
      await shoot("modes-original-chat");
      const newRow = { id: `task-${lit(newKey)}` };
      await steps("modes-open-new-task", [
        tap({ id: "back", text: "Back to Clove's tasks" }),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        waitFor(newRow, 60_000),
        tap(newRow),
        waitFor({ text: lit(heldDone(started)) }, 60_000),
        see({ text: lit(started) }),
        notSee({ text: lit(asked) }),
      ]);
      await shoot("modes-new-task-reply");
    },
  );

  it(
    "on the engine: F-647: on iPhone, Try again shows the message once while its reply is on the way and once in history",
    { tags: ["engine"] },
    async () => {
      // The bot's agent's program doesn't start for its first message, so that message never ran.
      const { engine, bot, task, goOn } = await holdingBot("Tamsin", ENGINE_LATE);
      const message = "Water the far bed";
      const key = await task(message, "Resend check");
      launch({ fresh: true, engine: true });
      // This task has just one prompt. Count both kinds of bubble in the same screen snapshot.
      const oneBubble = async () => {
        const screen = await layout();
        const bubbles = ["turn-user", "outgoing-accepted", "outgoing-waiting"].flatMap(
          (id) => screen.get(id) ?? [],
        );
        expect(bubbles).toHaveLength(1);
      };
      const prompt = { text: `${lit(message)}(?:, .*)?` };
      const failed = { id: "turn-error-title", text: lit("This message didn't run") };
      await steps("resend-failed", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}` }, 60_000),
        ...openBotTasks(bot),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor(failed, 120_000),
        waitFor({ id: "turn-error-retry" }),
        see(prompt),
      ]);
      await oneBubble();
      await shoot("resend-before");
      // Sent again, the program starts, and the reply waits part-written.
      await steps("resend-going", [
        tap({ id: "turn-error-retry" }),
        waitGone(failed, 60_000),
        waitFor({ id: "stop" }, 120_000),
        see(prompt),
      ]);
      await oneBubble();
      await goOn(key, 2);
      await steps("resend-replied", [
        waitFor({ text: lit(heldDone(message)) }, 120_000),
        waitGone({ id: "running" }, 60_000),
        waitGone({ id: "outgoing" }, 60_000),
        see({ id: "turn-user" }),
        see(prompt),
        notSee({ id: "turn-error" }),
      ]);
      await oneBubble();
      await shoot("resend-after");
      // The engine holds the message once: Try again sent it again and removed the copy that never
      // ran (`retryNotRun`).
      expect(await engineSent(engine.url, engine.credential, key)).toEqual([
        { text: message, files: [], links: [] },
      ]);
    },
  );
  it(
    "on the engine: F-068 F-073 F-097 F-106: on iPhone, a message typed in a task's chat is sent, shows once and gets the bot's reply, a draft stays with its task, and Stop stops a run going on and says that it stopped",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // Rowan and its tasks go with the check, however it ends.
      onTestFinished(() => engineRemoveBots(url, credential, ["Rowan"]));
      const { bot, newTask, goOn, status, working } = await holdingBot("Rowan", ENGINE_BRIEF);
      const hello = "Hello from the iPhone check";
      const draft = "A draft kept for later";
      const again = "Keep going with the beds";
      const key = await newTask("Composer check");
      const taskRow = { id: `task-${lit(key)}` };
      // Another of Rowan's tasks, which the draft must not follow.
      const other = await newTask("Seedling order");
      const otherRow = { id: `task-${lit(other)}` };
      /** The person's messages in the task, as the engine keeps them. */
      const sent = async () => (await engineSent(url, credential, key)).map((each) => each.text);
      launch({ fresh: true, engine: true });
      await steps("engine-composer-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}` }, 60_000),
        ...openBotTasks(bot),
        waitFor(taskRow, 60_000),
        tap(taskRow),
        waitFor({ id: "task-line", text: "Composer check" }, 60_000),
        waitFor({ id: "composer-field" }, 60_000),
        notSee({ id: "send" }),
      ]);
      await shoot("engine-composer-empty");

      // Sent: it shows at once, then once as the engine holds it, and the bot answers.
      await steps("engine-composer-send", [
        typeInto("composer-field", hello),
        waitFor({ id: "send" }, 10_000),
        tap({ id: "send" }),
        waitFor({ text: lit(hello) }, 30_000),
        waitFor({ id: "stop" }, 120_000),
      ]);
      await goOn(key, 2);
      await steps("engine-composer-replied", [
        waitFor({ text: lit(heldDone(hello)) }, 120_000),
        waitGone({ id: "running" }, 60_000),
        waitGone({ id: "outgoing" }, 60_000),
        notSee({ id: "send" }),
      ]);
      const shown = await layout();
      expect(
        ["turn-user", "outgoing-accepted", "outgoing-waiting"].flatMap((id) => shown.get(id) ?? []),
      ).toHaveLength(1);
      expect(await sent()).toEqual([hello]);
      const replies = (await engineReactions(url, credential, key)).filter(
        (message) => message.role === "bot",
      );
      expect(replies.map((message) => message.text)).toEqual([
        `${HELD_GROWN}\n\n${heldDone(hello)}`,
      ]);
      await shoot("engine-composer-replied");

      // A draft stays with its task: typed here, another task of the bot's opens without it, and
      // back here the field has it again. Nothing was sent: the engine holds only the first message.
      await steps("engine-composer-draft", [
        typeInto("composer-field", draft),
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        waitFor(otherRow, 60_000),
        tap(otherRow),
        waitFor({ id: "task-line", text: "Seedling order" }, 60_000),
        waitFor({ id: "composer-field" }, 60_000),
        notSee({ id: "composer-field", text: lit(draft) }),
        tap({ id: "back" }),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        tap(taskRow),
        waitFor({ id: "task-line", text: "Composer check" }, 60_000),
        waitFor({ id: "composer-field", text: lit(draft) }, 20_000),
      ]);
      expect(await sent()).toEqual([hello]);

      // Stop: beside Send while the run goes on; pressed, the engine stops the turn and the chat
      // says so.
      await steps("engine-composer-run", [
        typeInto("composer-field", again),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Rowan" }, 120_000),
        waitFor({ id: "running" }, 60_000),
      ]);
      await until("the second turn on the engine", async () => (await working(key)) || null);
      await shoot("engine-composer-running");
      await steps("engine-composer-stop", [
        tap({ id: "stop" }),
        waitFor({ text: "Stopped.*Completed actions are not undone\\." }, 120_000),
        waitFor({ id: "stop-note" }),
        notSee({ id: "stop" }),
        notSee({ id: "stopping" }),
      ]);
      await until(
        "the engine to stop the turn",
        async () => (await status(key)) === "stopped" || null,
      );
      expect(await sent()).toEqual([hello, again]);
      await shoot("engine-composer-stopped");
    },
  );

  it(
    "on the engine: F-095 F-433: on iPhone, the reply grows in its marked bubble, clears the marker when complete, and keeps stopped text under its stop's note alone",
    { tags: ["engine"] },
    async () => {
      const { engine, bot, task, goOn } = await holdingBot("Hyssop", ENGINE_BRIEF);
      const asked = "Write it all down";
      const key = await task(asked, "Streaming reply");
      launch({ fresh: true, engine: true });
      await steps("stream-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${bot}` }, 60_000),
        ...openBotTasks(bot),
        waitFor({ id: `task-${lit(key)}` }),
        tap({ id: `task-${lit(key)}` }),
      ]);
      const marker = { id: "streaming-reply" };
      const expectInsideReply = async (text: string) => {
        const shown = await layout(text);
        const bubbles = shown.get("turn-bot") ?? [];
        expect(bubbles).toHaveLength(1);
        const words = shown.get("streaming-reply")?.[0] ?? shown.get(text)?.[0];
        expect(words).toBeDefined();
        expect(words!.x1).toBeGreaterThanOrEqual(bubbles[0]!.x1);
        expect(words!.y1).toBeGreaterThanOrEqual(bubbles[0]!.y1);
        expect(words!.x2).toBeLessThanOrEqual(bubbles[0]!.x2);
        expect(words!.y2).toBeLessThanOrEqual(bubbles[0]!.y2);
      };
      await steps("stream-first", [
        waitFor({ ...marker, text: `${lit(HELD_FIRST)}.*` }, 90_000),
        notSee({ text: ".*Still writing.*" }),
        see({ id: "running" }),
      ]);
      await expectInsideReply(HELD_FIRST);
      await goOn(key);
      await steps("stream-grown", [
        waitFor({ ...marker, text: `${lit(HELD_GROWN)}.*` }),
        see({ id: "running" }),
      ]);
      await expectInsideReply(HELD_GROWN);
      await shoot("streaming-reply");
      await goOn(key);
      await steps("stream-complete", [
        waitGone(marker, 60_000),
        waitFor({ text: lit(heldDone(asked)) }),
        notSee({ id: "incomplete" }),
        waitGone({ id: "running" }),
      ]);
      // Stopped while it writes, the reply keeps what it wrote, and the stop's note alone says it
      // was cut off (#2430).
      await engineSend(engine.url, engine.credential, key, "Write the rest down");
      await steps("stream-before-stop", [waitFor({ ...marker, text: lit(HELD_FIRST) }, 90_000)]);
      await steps("stream-interrupted", [
        tap({ id: "stop" }),
        waitFor({ id: "stop-note" }, 60_000),
        see({ text: lit(HELD_FIRST) }),
        notSee({ id: "incomplete" }),
        notSee(marker),
      ]);
    },
  );

  it(
    "on the engine: F-715: on iPhone, touching and holding a task pins and unpins it, pinned tasks come first with a pin, and a pin from another device shows live",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      const [burdock] = await engineBots(url, credential, ["Burdock"]);
      const olderTitle = "Prune the roses";
      const newerTitle = "Water the beds";
      const place = (key: string) => engineTaskPlace(url, credential, burdock!, key);
      const created: string[] = [];
      onTestFinished(async () => {
        for (const key of created) {
          if ((await place(key)).place !== "gone")
            await engineCommand(url, credential, "task.delete", { taskId: key });
        }
      });
      const older = await engineTask(url, credential, burdock!, olderTitle, olderTitle);
      created.push(older);
      await until(
        "the older task's reply",
        async () => (await place(older)).status === "done",
        120_000,
      );
      await engineCommand(url, credential, "task.mark", { taskId: older, unread: false });
      const newer = await engineTask(url, credential, burdock!, newerTitle, newerTitle);
      created.push(newer);
      await until(
        "the newer task's reply",
        async () => (await place(newer)).status === "done",
        120_000,
      );
      await engineCommand(url, credential, "task.mark", { taskId: newer, unread: false });
      await until(
        "both tasks read",
        async () => (await place(older)).unread === false && (await place(newer)).unread === false,
      );
      const olderRow = { id: `task-${lit(older)}` };
      const newerRow = { id: `task-${lit(newer)}` };
      const olderPin = { id: `task-pin-${lit(older)}` };
      const newerPin = { id: `task-pin-${lit(newer)}` };
      const expectOrder = async (firstId: string, secondId: string) => {
        const boxes = await layout();
        const first = boxes.get(firstId)?.[0];
        const second = boxes.get(secondId)?.[0];
        expect(first, firstId).toBeDefined();
        expect(second, secondId).toBeDefined();
        expect(first!.y2).toBeLessThanOrEqual(second!.y1 + 2);
        return boxes;
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-task-pin-open", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: "home-bots" }, 60_000),
          scrollTo({ id: `bot-${burdock}` }, "DOWN"),
          still,
          ...openBotTasks(burdock!),
          waitFor({ id: `bot-tasks-${burdock}` }, 20_000),
          waitFor(olderRow, 60_000),
          waitFor(newerRow, 60_000),
          notSee(olderPin),
          notSee(newerPin),
        ]);
        await expectOrder(`task-${newer}`, `task-${older}`);

        // Hold the older task: the sheet offers Pin; tapping it moves the task first with a pin.
        await steps("engine-task-pin-menu", [
          { longPressOn: olderRow },
          waitFor("Pin", 10_000),
          see("Rename"),
          see("Cancel"),
        ]);
        await shoot("engine-task-pin-menu", "dark");
        await steps("engine-task-pin-pinned", [
          tap("Pin"),
          waitFor({ ...olderRow, text: `${lit(olderTitle)}, pinned${ROW_TIME}` }, 30_000),
          see({ ...olderPin, childOf: olderRow }),
          notSee(newerPin),
        ]);
        await expectOrder(`task-${older}`, `task-${newer}`);
        await until("the task pinned on the engine", async () => {
          const now = await place(older);
          return now.place === "listed" && now.pinned;
        });
        await shoot("engine-task-pinned", "dark");

        // Hold the pinned task: the sheet offers Unpin; tapping it restores recency order.
        await steps("engine-task-pin-unpin", [
          { longPressOn: olderRow },
          waitFor("Unpin", 10_000),
          tap("Unpin"),
          waitGone(olderPin, 30_000),
        ]);
        const afterUnpin = await expectOrder(`task-${newer}`, `task-${older}`);
        expect(afterUnpin.get(`task-${older}`)?.[0]?.text).not.toContain(", pinned");
        await until("the task unpinned on the engine", async () => {
          const now = await place(older);
          return now.place === "listed" && !now.pinned;
        });

        // A pin made through the engine from outside (as another device would) shows live.
        await engineCommand(url, credential, "task.pin", { taskId: older, pinned: true });
        await steps("engine-task-pin-external", [
          waitFor({ ...olderRow, text: `${lit(olderTitle)}, pinned${ROW_TIME}` }, 30_000),
          see({ ...olderPin, childOf: olderRow }),
        ]);
        await expectOrder(`task-${older}`, `task-${newer}`);
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    },
  );
});

/** A gateway frame, as far as the echoing relay reads and changes it. */
type EchoFrame = {
  ok?: boolean;
  payload?: {
    auth?: { deviceToken?: string };
    server?: { version: string };
    agents?: Array<{ id: string; identity?: { name?: string; theme?: string } }>;
    sessions?: Array<{ key: string; label?: string }>;
    list?: { sessions?: Array<{ key: string; label?: string }> };
  };
};

/**
 * Pair the app read-only through the check's proxy and open Home, where the pairing check leaves
 * it, for a run that leaves that check out. The gateway's owner approves with the dev tool.
 */
async function pairedSession(): Promise<void> {
  launch({
    fresh: true,
    devGateway: gateway,
  });
  await steps("session-connect", [
    waitFor({ id: "welcome" }),
    tap({ id: "connect-a-gateway" }),
    ...typeAddress(gateway, env.token),
    waitFor({ id: "pairing" }, 90_000),
  ]);
  const request = await until("the app's pairing request", async () =>
    (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
  );
  expect(request.scopes).toEqual(["operator.read"]);
  devGateway("approve");
  await steps("session-home", [
    waitFor({ id: "home" }, 120_000),
    waitFor({ id: "bot-pip" }, 60_000),
  ]);
  deviceId = request.deviceId!;
}

/**
 * Type a gateway's address and token, each confirmed in its field, and connect
 * with the keyboard's Go key. iOS offers to save what a secure field held; the
 * app gives it nothing to offer, so no sheet comes, and the check would fail
 * rather than dismiss one.
 */
function typeAddress(url: string, token: string): Step[] {
  return [
    waitFor({ id: "address-field" }, 30_000),
    typeInto("address-field", url),
    typeInto("token-field", token, { secret: true, from: "address-field" }),
    { pressKey: "Enter" },
    { extendedWaitUntil: { visible: "Save Password\\?", timeout: 5_000, optional: true } },
    notSee("Save Password\\?"),
    notSee("(Not Now|Save Password)"),
  ];
}
