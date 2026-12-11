// The iOS app in the Simulator, driven by Maestro against a development gateway
// instance of the run's own (`pnpm mobile:check`). One session with the app,
// in order: the first launch and its failures, pairing (expired, rejected,
// approved), Home, a bot's tasks, reading, a live run, a dropped connection,
// the largest text size, and Settings with the app switcher and a reinstall.
// Each title starts with the parity rows it proves on iOS.

import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADMIN_SCOPES,
  AVATAR_BALL,
  AVATAR_COLORS,
  contentText,
  choiceFromPicture,
  FAST_MODE_COST,
  noFastModeWords,
  MAX_STEP_BODY_CHARS,
  SHELLFOLK_CREAM,
  avatarScene,
  avatarVariation,
  botMainConversationKey,
  defaultAvatar,
  firstChoice,
  figureOf,
  rangeFor,
  rangeParams,
  readModelConfig,
  INBOUND_MEDIA_ROUTE,
  INTERACTIVE_SCOPES,
  pictureWithChoice,
  plainPreview,
  neverRan,
  RawTable,
  runsFromHistory,
  READ_AGAIN_TRIES,
  DISCOVERY_NOT_READY,
  LIVE_UPDATES_NOT_STARTED,
  NEEDS_A_JOB,
  DRAFT_DISCARD_EMOJI,
  draftLength,
  draftLengthWords,
  jobOf,
  MAX_TEXT_BLOCK_CHARS,
  splitDrafts,
  parseSidebar,
  SIDEBAR_PREF_KEY,
  setupMessage,
  connectT3Code,
  loadT3Code,
  openClawAtLeast,
  T3_SERVER,
  taskLinkMarkdown,
  threadLinkHref,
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
  type TestContext,
} from "vitest";
import {
  CLEARTEXT_WORDS,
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
import { SENT_PICTURE_LINES, sentPictureAlt } from "../src/presentation/sent-files.ts";
import { BOT_FILE_WORDS } from "../src/presentation/bot-files.ts";
import { ATTACH_TEXT, reviewsDraftPdf } from "../../../tools/dev-gateway/src/scripted-files.ts";
import { T3_STATE_WORDS } from "../../../packages/ui/src/bots/t3-code-words.ts";
import { JOB_ROW, MADE_SETUP_ASK } from "../../../packages/ui/src/bots/setup-ask.ts";
import { DESKTOP_WORDS, desktopAccountLabel } from "../../../packages/ui/src/work/desktop-words.ts";
import { devT3CodeAddress } from "../../desktop/src/host/runtime.ts";
import { T3_APPROVE_LABEL, type T3HttpLog } from "../../../tools/dev-gateway/src/t3-code-http.ts";
import { rowTime } from "../../../packages/ui/src/format.ts";
import { costValue, deviceTimeZone, full } from "../../../packages/ui/src/usage/words.ts";
import { reactionName } from "../../../packages/ui/src/message-words.ts";
import { DETAIL_SHOWN_CHARS, detailText } from "../../../packages/ui/src/strip-detail.ts";
import { addressWords, MACHINE_WORDS, SETTINGS_WORDS } from "../src/presentation/gateway-state.ts";
import { WebSocket, WebSocketServer } from "ws";
import { decodePng, encodePng } from "../../../tools/brand/src/png.ts";
import { checkPicture, pictureInHistory } from "./bot-pictures.ts";
import { checkNewBotIdentity } from "./new-bot-identity.ts";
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
import { accountProviders, credentialFor } from "../../../tools/dev-gateway/src/accounts.ts";
import {
  instanceForm,
  instancePorts,
  mustApprove,
  openInstance,
} from "../../../tools/dev-gateway/src/cli.ts";
import { DESKTOP_PORT_OFFSET } from "../../../tools/dev-gateway/src/instance.ts";
import {
  DESKTOP_ACCOUNT,
  type DesktopInput,
} from "../../../tools/dev-gateway/src/scripted-desktop.ts";
import {
  IMAGE_PROMPT,
  SEND_PICTURE_TEXT,
  SEND_PICTURE_AFTER,
} from "../../../tools/dev-gateway/src/scenarios.ts";
import { scriptedPicture } from "../../../tools/dev-gateway/src/scripted-images.ts";
import { trailMap } from "../../../tools/dev-gateway/src/seed-files.ts";
import { LOOKED_AT_TEXT } from "../../../tools/dev-gateway/src/scenarios.ts";
import { scriptedRoutine } from "../../../tools/dev-gateway/src/routines.ts";
import { MAIN_BOT } from "../../../tools/dev-gateway/src/seed-data.ts";
import { HOLD_PATH } from "../../../tools/dev-gateway/src/fake-provider.ts";
import type { RequestRecord } from "../../../tools/dev-gateway/src/scripted-accounts.ts";
import { NO_REPLY_WRITTEN } from "../../../tools/dev-gateway/src/scripts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { TASKS_FAILED } from "../src/lists.ts";
import { SAMPLE_REPLY } from "../src/sample-bots.ts";
import { SAMPLE_ROW_PROOF_ARG } from "../src/sample-bot-data.ts";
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
  CONNECT_FAILED_WARNING,
  connectionLines,
  containerHits,
  countAttempts,
  deadPort,
  devGateway,
  devices,
  displays,
  echoingGateway,
  env,
  expectNoLogTokens,
  expectWarning,
  farPictureSteps,
  farReadProblems,
  gatewayCall,
  gatewayLines,
  gatewayLog,
  holdStreamCompletion,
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
  pictureFailure,
  pictureReasons,
  setPasteboard,
  simctlOnce,
  protectedFront,
  protocolFiveGateway,
  Proxy,
  quit,
  readPictureFar,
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
  triedPictureAgain,
  typeInto,
  until,
  viewerFailure,
  waitFor,
  waitForLayout,
  waitGone,
  whereAre,
  withSetupCode,
  workspaceFor,
  type Device,
  type FrontRequest,
  type RelayFrame,
  type ReportLine,
  type Selector,
  type Step,
} from "./harness.ts";
import { f020Runs, loadOrTryAgain, startHeld, triedAgain, type HeldRun } from "./held-runs.ts";
import { PAIRING, startsOnItsOwn } from "./jobs.ts";
import { serveScriptedDesktop } from "./desktop-fixture.ts";
import { EngineProxy } from "./engine-proxy.ts";
import {
  ENGINE_COMPUTER,
  ENGINE_DRAFTER,
  ENGINE_DRAFT_REPLY,
  ENGINE_NOTER,
  ENGINE_READER,
  ENGINE_LONG_END,
  ENGINE_LONG_REPLY,
  ENGINE_REPLY,
  ENGINE_TALKER,
  ENGINE_WORKING,
  ENGINE_HAND_OVER,
  engineBots,
  engineCommand,
  engineFile,
  engineHandedFiles,
  engineInstruction,
  engineLink,
  engineMadeLines,
  ENGINE_MADE,
  ENGINE_RENAMED,
  enginePicture,
  engineReactions,
  engineSend,
  engineSent,
  engineSkill,
  engineSkills,
  engineSubscription,
  engineGoOn,
  engineHeld,
  engineTask,
  engineTasks,
  ENGINE_HOLDER,
  HELD_FIRST,
  heldDone,
  engineModel,
  engineSetPicture,
  engineStop,
  engineWorking,
  HANDED,
  OWN_SKILL,
  SKILLS_IN_THE_WAY,
  refusedLink,
  revokeDevices,
} from "./engine-fixture.ts";
import { linkOnSimulator, opensInSafari, SAFARI } from "./link-tap.ts";
import { instanceReads, ranOn } from "./openclaw-version.ts";
import { checkNameSaves } from "./profile-rename.ts";
import { checkPictureSaves, pictureRelay } from "./profile-picture.ts";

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

/**
 * What the gateway says of a task whose answer didn't come since `since`, for the failure's
 * message: ids, states and counts, and when its log wrote (`gatewayLines`), never a text.
 */
async function runFacts(key: string, since: number): Promise<string> {
  const read = async (what: string, words: () => Promise<string>) =>
    `${what}: ${await words().catch(() => "couldn't be read")}`;
  return [
    `At ${new Date().toISOString().slice(11, 19)}Z, ${Math.round((Date.now() - since) / 1000)} s after the steps began, the gateway says:`,
    await read("its open questions", async () => {
      const { questions = [] } = await gatewayCall<{
        questions?: Array<{ id?: string; sessionKey?: string; status?: string; runId?: string }>;
      }>("question.list", {});
      return questions.length === 0
        ? "none"
        : questions
            .map(
              (each) =>
                `${each.id} ${each.status} ${each.sessionKey === key ? "this task's" : "another task's"} run ${each.runId}`,
            )
            .join("; ");
    }),
    await read("the task's row", async () => {
      const row = (await sessions()).find((each) => each.key === key);
      return row
        ? `status ${row.status}, active run ${row.hasActiveRun}, updated ${row.updatedAt ? new Date(row.updatedAt).toISOString().slice(11, 19) : row.updatedAt}`
        : "not listed";
    }),
    await read("its history", async () => {
      const history = await gatewayCall<
        Record<string, unknown> & {
          messages?: Array<{ role?: string; timestamp?: number }>;
          inFlightRun?: { runId?: string } | null;
        }
      >("chat.history", { sessionKey: key, limit: 40 });
      const rows = (history.messages ?? []).map(
        (row) =>
          `${row.role} ${typeof row.timestamp === "number" ? new Date(row.timestamp).toISOString().slice(11, 19) : "-"}`,
      );
      return `${rows.join(", ") || "no rows"}; run in flight ${history.inFlightRun?.runId ?? "none"}; fields ${Object.keys(history).join(" ")}`;
    }),
    ...gatewayLines(gatewayLog() ?? "", since, Date.now(), since),
  ].join("\n");
}

/** Steps that wait for a bot's answer in a task: when they fail, the gateway's side goes with it. */
async function answered(name: string, key: string, commands: Step[]): Promise<void> {
  const since = Date.now();
  try {
    await steps(name, commands);
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${await runFacts(key, since)}`,
      { cause: error },
    );
  }
}

/** Show which replies and ticks crossed the relay when the phone didn't show the result. */
async function readSteps(
  name: string,
  commands: Step[],
  rpcReport = (from: number) => proxy.rpcReport(from),
): Promise<void> {
  const since = Date.now();
  try {
    await steps(name, commands);
  } catch (error) {
    const now = Date.now();
    const wire = rpcReport(since);
    // A log that couldn't be read is said so, not shown as one with no lines.
    const log = gatewayLog();
    const gateway =
      log === null ? ["The gateway's log was unavailable."] : gatewayLines(log, since, now, since);
    const app = await Promise.resolve()
      .then(() => appLogRecords(Math.ceil((now - since) / 1_000), 15_000))
      .then((log) => connectionLines(log, since).slice(-20))
      .catch(() => ["The app log was unavailable."]);
    throw new Error(
      [
        error instanceof Error ? error.message : String(error),
        wire,
        ...gateway,
        "App connection log",
        ...(app.length ? app : ["No matching entries."]),
      ].join("\n"),
      { cause: error },
    );
  }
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

/**
 * A run in a task, as the gateway's owner starts one, held open (`holdStreamCompletion`) until the
 * check releases it. Its `--timeout`, the run's limit and the CLI's wait, comes from `run`'s flows
 * (`startHeld`), so it covers the hold and the wait for the run's end after release (#1102).
 */
function runOnGateway(run: HeldRun, botId: string, key: string, message: string) {
  const unhold = holdStreamCompletion(key);
  onTestFinished(unhold);
  const start = (timeoutS: number) =>
    openclaw([
      "agent",
      "--agent",
      botId,
      "--session-key",
      key,
      "--message",
      message,
      "--thinking",
      "low",
      "--timeout",
      String(timeoutS),
      "--json",
    ]);
  return startHeld(run, start, unhold);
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
let five: Awaited<ReturnType<typeof protocolFiveGateway>>;
let echo: Awaited<ReturnType<typeof echoingGateway>>;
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
  five = await protocolFiveGateway();
  echo = await echoingGateway();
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
  await five?.close();
  await echo?.close();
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
  it("F-001 F-009 F-263: on iPhone, the first screen is the welcome with the mark, the tagline and setup choices; an empty address, a gateway nobody answers and one on another protocol each get the desktop's words and a way on, and Retry repeats only the handshake", async ({
    annotate,
  }) => {
    launch({
      fresh: true,
      devGateway: gateway,
    });
    await steps("welcome", [
      waitFor({ id: "welcome" }),
      see({ id: "mark" }),
      see(lit(PRODUCT_NAME)),
      see(lit(SLOGAN)),
      see(lit(SETUP_CODE_WORDS.hint)),
      see({ id: "connect-a-gateway", text: lit(SETUP_CODE_WORDS.advanced) }),
      // Nothing saved to reconnect to, and no manual form yet.
      notSee({ id: "reconnect-saved" }),
      notSee({ id: "connect-button" }),
    ]);
    // The creatures stand at the foot, on a screen tall enough for them.
    expect(await creaturesAtFoot("welcome")).toBe(true);
    await shoot("welcome");
    await steps("address", [
      tap({ id: "connect-a-gateway" }),
      waitFor({ id: "address-field" }, 20_000),
      see({ id: "token-field" }),
      see({ id: "connect-button", text: lit(CONNECT_WORDS.connect) }),
      notSee({ id: "cleartext" }),
    ]);
    await shoot("address");
    // An unencrypted address off this device is named before connecting, and not refused.
    await steps("cleartext", [
      typeInto("address-field", "ws://192.0.2.10:18789"),
      waitFor(
        { id: "cleartext", text: lit(`${CLEARTEXT_WORDS.title}. ${CLEARTEXT_WORDS.body}`) },
        10_000,
      ),
      see({ id: "connect-button", enabled: true }),
    ]);
    await shoot("address-cleartext");
    await steps("empty-address", [
      tap({ id: "address-field" }),
      { eraseText: 80 },
      waitGone({ id: "cleartext" }, 10_000),
      // The keyboard's Go key submits the form, as Connect does.
      { pressKey: "Enter" },
      see({ id: "connect-error-title", text: lit(CONNECT_WORDS.missingAddress.title) }),
      see({ id: "connect-error-message", text: lit(CONNECT_WORDS.missingAddress.message) }),
    ]);

    const dead = `ws://127.0.0.1:${await deadPort()}`;
    await steps("unreachable", [
      ...typeAddress(dead, env.token),
      waitFor({ id: "connect-error-title", text: "Could not connect" }, 90_000),
      see({
        id: "connect-error-message",
        text: lit(
          `Nothing answered at ${hostOf(dead)}. Check that the gateway is running and that the address is right.`,
        ),
      }),
      see({ id: "connect-error-code", text: "UNREACHABLE" }),
      see({ id: "try-again", text: lit(CONNECT_WORDS.tryAgain) }),
    ]);
    // Check the warning as soon as the app reports the refusal, before any other connection.
    const checkLog = () => {
      const log = timedAppLog(
        Math.ceil((Date.now() - started) / 1000) + 30,
        APP_LOG_TOTAL_MS,
        (line) => void annotate(line),
      );
      expectWarning(log, CONNECT_FAILED_WARNING, "the address nothing answered");
      expectNoLogTokens(log, env.token);
    };
    checkLog();
    await annotate(
      "The app logged the refused connection warning. The log contained no gateway token.",
    );
    await shoot("connection-error");

    // A gateway that answers with everything the app sent: the token is never shown.
    await steps("echoing", [
      ...anotherGateway(),
      ...typeAddress(echo.url, env.token),
      waitFor(
        { id: "connect-error-message", text: `.*${lit('"token":[removed]')}.*` }, // The refusal shows the marker unquoted.
        90_000,
      ),
      notSee(`.*${lit(env.token)}.*`),
    ]);
    await shoot("credential-scrubbed");
    // Nothing the app logged holds the token the echoing gateway sent back.
    checkLog();

    await steps("another-protocol", [
      ...anotherGateway(),
      ...typeAddress(five.url, "unused-token"),
      waitFor({ id: "protocol-notice" }, 90_000),
      see(lit(CONNECT_WORDS.protocolTitle)),
      see({
        id: "protocol-lede",
        text: lit(
          `${hostOf(five.url)} speaks protocol 5. This version of Clawtrate speaks protocol 4. Update the one that is older, then retry.`,
        ),
      }),
      see({ id: "protocol-retry" }),
    ]);
    await shoot("protocol");
    // Retry repeats the handshake, and only the handshake.
    const before = five.methods.length;
    await steps("protocol-retry", [tap({ id: "protocol-retry" })]);
    await until("a second handshake", async () => five.methods.length > before);
    await steps("still-protocol", [waitFor({ id: "protocol-notice" }, 60_000)]);
    expect(five.methods.length).toBeGreaterThanOrEqual(2);
    expect(new Set(five.methods)).toEqual(new Set(["connect"]));
    await steps("choose-another", [
      tap({ id: "choose-another" }),
      waitFor({ id: "address-field" }, 20_000),
    ]);
    // Nor anything it logged after that read.
    checkLog();
  });

  it("F-002 F-003 F-009: on iPhone, a read-only pairing lists the read scope this device signed with the dev tool's approve command to copy, an expired request and a rejected one are no longer pending, and approval opens Home by itself", async () => {
    await steps("connect", typeAddress(gateway, env.token));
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

  const searchOnDuo = process.env.CLAWTRATE_IOS_FORM === "duo";
  const searchCheck = searchOnDuo
    ? "F-622 F-693: Search opens on iPhone Duo"
    : "on iPhone, Search opens from Home's top right with its field ready, asks the gateway once typing pauses, opens a message's chat, and Back returns to the same results; Cancel empties it";
  it(searchCheck, async ({ annotate }) => {
    if (await shoot()) {
      const task = {
        id: "search-option-task:.*",
        text: "Task Disk almost full on the media box,.*",
      };
      await steps("search-task-title", [
        waitFor({ id: "home" }),
        tap({ id: "search-button", text: "Search" }),
        waitFor({ id: "search-field" }),
        typeInto("search-field", "full"),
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
    // The person's message in the seeded disk task, as VoiceOver reads its row.
    const message = {
      id: "search-option-message:.*",
      text: "Message in Disk almost full on the media box, from a user, .*: Yes, clear the transcode cache\\.",
    };
    // The gateway's first message search can take long on a slow runner: asked here first, so one
    // that never finds the message fails with its own words. Its time, beside another request's,
    // says how near a search is to the app's 8 seconds.
    const started = Date.now();
    await gatewayCall("agents.list", {});
    const listed = Date.now();
    await until(
      "the gateway's own search to find the message",
      async () => {
        const found = await gatewayCall("sessions.search", {
          query: "transcode",
          scope: { excludeCron: true, excludeSubagents: true },
          limit: 25,
        }).catch(() => null);
        return JSON.stringify(found).includes("agent:otto:disk-space") || null;
      },
      180_000,
    );
    await annotate(
      `The gateway's own search took ${((Date.now() - listed) / 1000).toFixed(1)} s through the command, agents.list ${((listed - started) / 1000).toFixed(1)} s.`,
    );
    await steps("search-find", [
      waitFor({ id: "home" }),
      tap({ id: "search-button", text: "Search" }),
      waitFor({ id: "search-field" }, 20_000),
      see({ id: "search-scope-all", text: "All" }),
      typeInto("search-field", "transcode"),
      // A search the gateway doesn't answer in 8 seconds says so, with Try again: pressed, each
      // time the row or the failure has come, as a person would.
      {
        repeat: {
          while: { notVisible: message },
          times: 4,
          commands: [
            waitFor({ id: "search-option-message.*" }, 30_000),
            {
              runFlow: {
                when: { visible: { id: "search-option-messages:retry" } },
                commands: [tap({ id: "search-option-messages:retry" })],
              },
            },
          ],
        },
      },
      waitFor(message, 30_000),
      // Bots asks the gateway nothing and shows no message; All shows it again.
      tap({ id: "search-scope-bots" }),
      notSee(message),
      tap({ id: "search-scope-all" }),
      waitFor(message, 20_000),
    ]);
    await shoot("search-results");
    await steps("search-open-and-back", [
      tap(message),
      waitFor({ id: "transcript" }, 30_000),
      see({ id: "title-pill", text: "Otto" }),
      tap({ id: "back", text: "Back to Search" }),
      waitFor(message, 20_000),
      see({ id: "search-field", text: "transcode" }),
      tap({ id: "search-cancel" }),
      waitFor({ id: "home" }, 20_000),
      tap({ id: "search-button" }),
      waitFor({ id: "search-field" }, 20_000),
      notSee({ id: "search-field", text: "transcode" }),
      notSee(message),
      still,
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
        // A bubble this tall is mostly off screen. Jump to the last visible lines.
        waitFor({ id: "jump-to-latest" }, 60_000),
        tap({ id: "jump-to-latest" }),
        waitFor({ id: "reply-ellipsis" }, 20_000),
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

  it("F-020 F-323: on iPhone, a run started on the gateway shows its bot working on Home, its avatar moving, and in its open chat what it writes; disconnected, the chat says so; quit while a run goes on, the app opened again shows it running, then how it ended", async ({
    annotate,
  }) => {
    const { key, title } = await gatewayTask("marlow", "Anything new");
    // Each run's steps, while it is held and after its release, are in held-runs.ts.
    const runs = f020Runs(key, title);
    const first = runOnGateway(runs.first, "marlow", key, "#stream 20");
    // The gateway runs this task (another of Marlow's may run too, on its own).
    await until("the check's run on the gateway", async () =>
      (await sessions()).find((r) => r.key === key && (r.hasActiveRun || r.status === "running")),
    );
    await steps("working", runs.first.held.working);
    // The working avatar moves: frames of its place on screen differ.
    const home = await layout();
    await expectMoving(
      "marlow",
      workingAvatar(home, "marlow")!,
      home.get("home")![0]!.x2,
      (line) => void annotate(line),
    );
    const opened = await steps("open-run", runs.first.held["open-run"]);
    // Whether the first open needed Try again (#843), said in the run's report.
    const retried = triedAgain(opened);
    if (retried) await annotate(retried.message, retried.type);
    await shoot("running");

    // Disconnected by the person while the run goes on: the chat says so, in the off colour.
    await steps("disconnect-during-run", runs.first.held["disconnect-during-run"]);
    await shoot("running-disconnected");
    await steps("reconnect-during-run", runs.first.held["reconnect-during-run"]);
    first.release();
    await steps("run-finished", runs.first.released["run-finished"]);
    await first.ended(annotate);

    // Quit while the next run goes on.
    const second = runOnGateway(runs.second, "marlow", key, "#stream 20");
    await until("the check's second run on the gateway", async () =>
      (await sessions()).find((r) => r.key === key && (r.hasActiveRun || r.status === "running")),
    );
    quit();
    // Closing the app stopped nothing: the gateway still runs it.
    const after = (await sessions()).find((r) => r.key === key);
    expect(after?.hasActiveRun || after?.status === "running").toBe(true);
    launch({ devGateway: gateway });
    await steps("reopened", runs.second.held.reopened);
    second.release();
    await steps("reopened-run-finished", runs.second.released["reopened-run-finished"]);
    await second.ended(annotate);
  });

  it("on iPhone, a dropped connection keeps Home on screen and says it is reconnecting, with Retry now; once the gateway is back the app reconnects by itself and the strip goes", async ({
    annotate,
  }) => {
    await steps("before-drop", [waitFor({ id: "home" }), see({ id: "connection-dot-connected" })]);
    await proxy.cut();
    await steps("dropped", [
      waitFor(
        // VoiceOver hears the whole state: "Can't reach" names the gateway.
        { id: "status-strip-text", text: "(Reconnecting.*|Can't reach .*)" },
        60_000,
      ),
      see({ id: "status-strip-action", text: "Retry now" }),
      see({ id: "bot-otto" }),
      see({ id: `bot-${MAIN_BOT}` }),
      see({ id: "settings-button", text: "Settings. Gateway (connecting|offline)\\." }),
    ]);
    await shoot("reconnecting");
    // Retry now resets the backoff even though the gateway stays out of reach. The proxy's port
    // takes each connection and drops it, so the check can count the app's attempts (#644).
    const counted = await countAttempts(proxy.port);
    onTestFinished(() => counted.close());
    // From a wait this long, the backoff on its own spaces its attempts 25 s or more apart.
    await steps("long-backoff", [
      waitFor({ id: "status-strip-text", text: "Reconnecting in (?:1[2-9]|[2-9][0-9])s.*" }),
    ]);
    const shown = Date.now();
    await steps("retry-while-cut", [
      tap({ id: "status-strip-action", text: "Retry now" }),
      waitFor({ id: "status-strip-text", text: "Reconnecting.*" }),
      see({ id: "bot-otto" }),
    ]);
    const tapped = Date.now();
    const retried = () => retriedAtOnce(counted.attempts, shown, tapped);
    await until(
      "Retry now's attempts",
      async () => retried() || Date.now() > tapped + RETRY_AT_ONCE_MS,
      RETRY_AT_ONCE_MS + 2_000,
    );
    const settled = retried();
    const asked = attemptsNotice(counted.attempts, shown, tapped);
    await annotate(asked.message, asked.type);
    expect(settled, `Retry now did not reset the backoff at once. ${asked.message}`).toBe(true);
    await counted.close();
    await proxy.restore();
    // The app reconnects on its own schedule; nothing is tapped that reconnecting takes away.
    await steps("returns", [
      waitFor({ id: "connection-dot-connected" }, 120_000),
      waitGone({ id: "status-strip" }, 60_000),
      see({ id: "bot-otto" }),
    ]);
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

  it("F-027: iPhone Home hides and restores bots while a hidden bot finishes its task", async ({
    annotate,
  }) => {
    const { read, keep, other } = await arrangementDevice("Clawtrate hidden bot reader");
    const before = await read();
    const others = ["otto", "pip", MAIN_BOT];
    const seeded = {
      pins: [],
      sections: [],
      hidden: [],
      order: ["marlow", ...others],
      rev: (parseSidebar(before).rev ?? 0) + 1,
    };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const { key } = await gatewayTask("marlow", "While hidden");
    onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
    const history = () =>
      other.request<{
        inFlightRun?: { runId: string } | null;
        messages: Array<{ role: string; content: unknown }>;
      }>("chat.history", { sessionKey: key, limit: 10 });
    const expectKept = async (hidden: string[], rev: number) => {
      const value = await until("the hidden bots on the reader's connection", async () => {
        const prefs = await read();
        return parseSidebar(prefs).rev === rev ? prefs : undefined;
      });
      expect(value).toEqual({ ...seeded, hidden, rev });
    };
    const row = (bot: string) => ({ id: `bot-${bot}` });
    const botName = (bot: string) =>
      bot === MAIN_BOT ? "Juniper" : `${bot[0]!.toUpperCase()}${bot.slice(1)}`;
    // `ActionSheetIOS` calls back before iOS finishes closing the sheet, so the row leaves while
    // iOS can still ignore touches on Home (#1974). Wait for the sheet to go first, and hold again
    // as a person would if a hold doesn't open it.
    const hide = (bot: string) => {
      const name = botName(bot);
      const open = holdUntilShown(row(bot), "Hide from sidebar", `Hold ${name}`);
      return {
        name,
        open,
        steps: [
          ...open,
          notSee("This device only"),
          tap("Hide from sidebar"),
          waitGone("Hide from sidebar"),
          waitGone(row(bot)),
        ],
      };
    };
    const toggle = { id: "hidden-toggle" };
    const unhide = { id: "unhide-marlow", text: "Unhide Marlow" };
    const working = { ...row("marlow"), text: "Marlow, working, .*" };
    const reply = "Here is a plain reply, streamed in small pieces with no reasoning first.";

    await keep(seeded, before);
    try {
      await pairWritingPhone(front.url);
      await steps("hidden-home", [
        waitFor(row("marlow"), 120_000),
        ...others.map((bot) => see(row(bot))),
        notSee(toggle),
      ]);
      const release = holdStreamCompletion(key);
      onTestFinished(release);
      const runId = `hidden-${Date.now().toString(36)}`;
      await gatewayCall("chat.send", { sessionKey: key, message: "#text", idempotencyKey: runId });
      await until(
        "Marlow's run before hiding",
        async () => (await history()).inFlightRun?.runId === runId,
      );
      const hideMarlow = hide("marlow");
      const folded = await steps("hidden-folded", [
        waitFor(working, 90_000),
        ...hideMarlow.steps,
        waitFor({ ...toggle, text: "Hidden bots, 1" }),
        notSee(unhide),
      ]);
      const marlowSheet = tapsTaken(
        hideMarlow.open,
        folded,
        `${hideMarlow.name}'s sheet`,
        "opened",
      );
      await annotate(marlowSheet.message, marlowSheet.type);
      await expectKept(["marlow"], seeded.rev + 1);
      await shoot("hidden-folded");
      await steps("hidden-working", [tap(toggle), waitFor(working), see(unhide)]);
      const at = await layout();
      const box = (id: string) => {
        const found = at.get(id)?.[0];
        expect(found, id).toBeDefined();
        return found!;
      };
      for (const bot of others) expect(box(row(bot).id).y2).toBeLessThanOrEqual(box(toggle.id).y1);
      expect(box(toggle.id).y2).toBeLessThanOrEqual(box(row("marlow").id).y1);
      expect((await history()).inFlightRun?.runId).toBe(runId);
      await shoot("hidden-working");
      release();
      await until(
        "the same hidden task's finished reply",
        async () => {
          const saved = await history();
          return (
            !saved.inFlightRun &&
            saved.messages.some((m) => m.role === "assistant" && contentText(m.content) === reply)
          );
        },
        90_000,
      );
      await steps("hidden-reply", [
        waitFor({ id: "bot-preview-marlow", text: lit(reply) }, 90_000),
        notSee(working),
        see(unhide),
      ]);
      await expectKept(["marlow"], seeded.rev + 1);
      await shoot("hidden-reply");
      await annotate(
        `A separate operator read run ${runId} on ${key} before Hide and while hidden, then read its completed assistant reply while the same hidden preference revision was still stored.`,
        "notice",
      );

      const hides = others.map(hide);
      const allFolded = await steps("hidden-all-folded", [
        tap(toggle),
        waitGone(unhide),
        notSee(row("marlow")),
        ...hides.flatMap((each) => each.steps),
        waitFor({ ...toggle, text: "Show hidden bots, 4" }),
        ...seeded.order.map((bot) => notSee(row(bot))),
      ]);
      for (const each of hides) {
        const opened = tapsTaken(each.open, allFolded, `${each.name}'s sheet`, "opened");
        await annotate(opened.message, opened.type);
      }
      await expectKept(seeded.order, seeded.rev + 4);
      await shoot("hidden-all-folded");
      await steps("hidden-all-open", [
        tap(toggle),
        waitFor({ ...toggle, text: "Hidden bots, 4" }),
        ...seeded.order.map((bot) => see({ id: `unhide-${bot}` })),
      ]);
      await shoot("hidden-all-open");
      await steps("hidden-restored", [
        tap(unhide),
        waitGone(unhide),
        tap(toggle),
        waitFor(row("marlow")),
        see({ ...toggle, text: "Hidden bots, 3" }),
        ...others.map((bot) => notSee(row(bot))),
      ]);
      await expectKept(others, seeded.rev + 5);
      await shoot("hidden-restored");
    } finally {
      await keep(before, await read());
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

  it("F-016: iPhone Home creates a named section, moves bots in and out, and shows another device's section change", async () => {
    const { read, keep } = await arrangementDevice("Clawtrate section check");
    const before = await read();
    const seeded = {
      pins: [MAIN_BOT],
      order: ["marlow", "pip"],
      hidden: ["otto"],
      sections: [],
      rev: (parseSidebar(before).rev ?? 0) + 1,
    };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const openMove = (bot: string) => [
      { longPressOn: { id: `bot-${bot}` } },
      waitFor("Move to…"),
      tap("Move to…"),
      waitFor({ id: "section-name" }),
    ];
    const expectKept = async (revision: number, bots: string[]) => {
      const prefs = await until("the phone's section change on the gateway", async () => {
        const value = parseSidebar(await read());
        return value.rev === revision ? value : undefined;
      });
      expect(prefs).toEqual({ ...seeded, sections: [{ name: "Planning", bots }], rev: revision });
      return prefs;
    };
    const expectHomeOrder = async (first: string, second: string, third: string) => {
      const at = await layout();
      const y = (id: string) => {
        const row = at.get(id)?.[0];
        expect(row, id).toBeDefined();
        return row!.y1;
      };
      expect(y(first)).toBeLessThan(y(second));
      expect(y(second)).toBeLessThan(y(third));
    };
    const header = { id: "section-Planning" };
    await keep(seeded, before);
    try {
      await pairWritingPhone(front.url);
      await steps("sections-home", [
        waitFor({ id: "bot-pip" }),
        see({ id: "bot-marlow" }),
        see({ id: `pin-${MAIN_BOT}` }),
        notSee(header),
      ]);
      await shoot("sections-before");
      await steps("sections-create", [
        ...openMove("pip"),
        tap({ id: "section-name" }),
        { inputText: "Planning" },
        tap("Create section"),
        waitFor(header),
        see({ id: "bot-pip" }),
      ]);
      await expectKept(seeded.rev + 1, ["pip"]);
      await steps("sections-destinations", openMove("marlow"));
      await shoot("sections-destinations");
      await steps("sections-join", [tap("Move to Planning"), waitFor(header)]);
      await expectKept(seeded.rev + 2, ["pip", "marlow"]);
      await expectHomeOrder(header.id, "bot-marlow", "bot-pip");
      await shoot("sections-after");
      await steps("sections-remove", [
        ...openMove("pip"),
        tap("Remove from Planning"),
        waitFor(header),
      ]);
      const kept = await expectKept(seeded.rev + 3, ["marlow"]);
      await expectHomeOrder("bot-pip", header.id, "bot-marlow");
      await keep(
        { ...kept, sections: [{ name: "Research", bots: ["pip"] }], rev: seeded.rev + 4 },
        kept,
      );
      await steps("sections-from-other-device", [
        waitFor({ id: "section-Research" }),
        notSee(header),
      ]);
      await expectHomeOrder("bot-marlow", "section-Research", "bot-pip");
    } finally {
      await keep(before, await read());
    }
  });

  it("F-417: on iPhone, drag a handle in Edit order and Done keeps the new Home order after relaunch", async ({
    annotate,
  }) => {
    const { read, keep } = await arrangementDevice("Clawtrate handle check");
    const before = await read();
    const seeded = {
      pins: [MAIN_BOT],
      sections: [{ name: "Planning", bots: ["otto"] }],
      hidden: [],
      order: ["pip", "marlow", "otto"],
      rev: (parseSidebar(before).rev ?? 0) + 1,
    };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const positions = async (stage: string, prefix: string, first: string, second: string) => {
      const firstId = `${prefix}-${first}`;
      const secondId = `${prefix}-${second}`;
      // Each read runs to its end: a loaded hosted runner took 100 s for a short Maestro flow,
      // its start included, and a read stopped at 60 s failed every run (#1479).
      const [firstBox, secondBox] = await waitForLayout(
        stage,
        (at) => {
          const a = at.get(firstId)?.[0];
          const b = at.get(secondId)?.[0];
          return a && b ? ([a, b] as const) : undefined;
        },
        { describe: (at) => whereAre(at, firstId, secondId) },
      );
      const center = ({ x1, x2, y1, y2 }: typeof firstBox) => ({
        x: Math.round((x1 + x2) / 2),
        y: Math.round((y1 + y2) / 2),
      });
      const top = center(firstBox);
      const bottom = center(secondBox);
      expect(top.y, stage).toBeLessThan(bottom.y);
      const line = `${stage}: ${first} (${top.x}, ${top.y}), ${second} (${bottom.x}, ${bottom.y}) pt`;
      console.log(line);
      await annotate(line, "notice");
      return { first: `${top.x},${top.y}`, second: `${bottom.x},${bottom.y}` };
    };
    const editorShot = async (name: string) => {
      const box = await waitForLayout(
        `editor bounds (${name})`,
        (at) => at.get("order-editor")?.[0],
        {
          describe: (at) =>
            at.size === 0 ? "empty screen hierarchy" : `no order-editor (saw ${at.size} ids)`,
        },
      );
      try {
        for (const [scheme, palette] of [
          ["light", LIGHT],
          ["dark", DARK],
        ] as const) {
          simctlOnce(["ui", env.device, "appearance", scheme]);
          await until(
            `the editor's ${scheme} background`,
            async () => near(screen(box.x2)(box.x2 / 2, box.y2 - 55), rgb(palette.bg)) || undefined,
          );
          await shoot(name, scheme);
        }
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    };
    await keep(seeded, before);
    try {
      await pairWritingPhone(front.url);
      await steps("handle-home", [
        waitFor({ id: "home-sort" }, 120_000),
        see({ id: "bot-pip" }),
        see({ id: "bot-marlow" }),
        see({ id: "section-Planning" }),
      ]);
      await positions("Home before", "bot", "pip", "marlow");
      await shoot("order-home-before");
      await steps("handle-open", [
        tap({ id: "home-sort" }),
        waitFor("Edit order"),
        tap("Edit order"),
        waitFor({ id: "order-handle-pip" }),
      ]);
      await editorShot("order-edit-before");
      const handles = await positions("Handles before", "order-handle", "pip", "marlow");
      // Both endpoints come from the actual handles in the iOS accessibility tree, in points.
      await steps("handle-drag", [
        { swipe: { start: handles.second, end: handles.first, duration: 650 } },
      ]);
      await positions("Handles after dragging", "order-handle", "marlow", "pip");
      await editorShot("order-edit-after");
      expect(await read()).toEqual(seeded);
      // Another device hides the gateway's own bot while the draft is open.
      const concurrent = { ...seeded, hidden: ["main"], rev: seeded.rev + 1 };
      await keep(concurrent, seeded);
      await steps("handle-done", [
        tap({ id: "order-done" }),
        waitGone({ id: "order-done" }),
        waitFor({ id: "bot-marlow" }),
        see({ id: "section-Planning" }),
        see({ id: `pin-${MAIN_BOT}` }),
      ]);
      const committed = {
        ...concurrent,
        order: ["marlow", "pip", "otto"],
        rev: concurrent.rev + 1,
      };
      await until("the phone's submitted order", async () => {
        const value = await read();
        if (parseSidebar(value).rev !== committed.rev) return undefined;
        expect(value).toEqual(committed);
        return true;
      });
      await positions("Home after Done", "bot", "marlow", "pip");
      await shoot("order-home-after");
      launch({ devGateway: front.url });
      await steps("handle-relaunch", [
        waitFor({ id: "home-sort" }, 120_000),
        see({ id: "bot-marlow" }),
        see({ id: "bot-pip" }),
      ]);
      await positions("Home after relaunch", "bot", "marlow", "pip");
      expect(await read()).toEqual(committed);
    } finally {
      await keep(before, await read());
    }
  });

  it("F-266 F-624: iPhone Home keeps moved rows and tiles after relaunch and labels a device-only move", async () => {
    const { read, keep } = await arrangementDevice("Clawtrate bot order check");
    const before = await read();
    const seeded = {
      pins: ["otto", MAIN_BOT],
      order: ["pip", "marlow"],
      sections: [],
      hidden: [],
      rev: (parseSidebar(before).rev ?? 0) + 1,
    };
    let deviceOnly = false;
    let localReads = 0;
    let localWrites = 0;
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (!deviceOnly) return null;
        const keys = frame.params?.keys;
        if (
          frame.method === "users.prefs.get" &&
          frame.id &&
          Array.isArray(keys) &&
          keys.length === 1 &&
          keys[0] === SIDEBAR_PREF_KEY
        ) {
          localReads++;
          return {
            type: "res",
            id: frame.id,
            ok: true,
            payload: { status: "no_durable_identity" },
          };
        }
        const entries = frame.params?.entries;
        if (
          frame.method === "users.prefs.set" &&
          entries &&
          typeof entries === "object" &&
          Object.hasOwn(entries, SIDEBAR_PREF_KEY)
        )
          localWrites++;
        return null;
      },
    });
    onTestFinished(() => front.close());
    await keep(seeded, before);
    try {
      await pairWritingPhone(front.url);
      const pip = { id: "bot-pip" };
      const marlow = { id: "bot-marlow" };
      const otto = { id: "pin-otto" };
      const juniper = { id: `pin-${MAIN_BOT}` };
      await steps("bot-order-home", [
        waitFor({ id: "home" }, 120_000),
        waitFor(pip, 60_000),
        see(otto),
        see(juniper),
      ]);
      if (process.env.CLAWTRATE_IOS_FORM === "duo") {
        const seen = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1);
        expect(seen?.bar === "left" || seen?.bar === "right").toBe(true);
      }
      const precedes = async (first: string, second: string, axis: "x1" | "y1") => {
        const at = await layout();
        expect(at.get(first)?.[0]?.[axis], first).toBeLessThan(at.get(second)?.[0]?.[axis] ?? -1);
      };
      await precedes(pip.id, marlow.id, "y1");
      await precedes(otto.id, juniper.id, "y1");
      await shoot("bot-order-before");

      await steps("bot-order-move-row", [{ longPressOn: pip }, waitFor("Move down", 10_000)]);
      await shoot("bot-order-row-menu");
      await steps("bot-order-choose-down", [tap("Move down"), waitGone("Move down", 10_000)]);
      const moved = await until("the phone's row move on the gateway", async () => {
        const value = parseSidebar(await read());
        return value.rev === seeded.rev + 1 ? value : undefined;
      });
      expect(moved.order.slice(0, 2)).toEqual(["marlow", "pip"]);
      expect(moved.pins).toEqual(seeded.pins);
      await precedes(marlow.id, pip.id, "y1");

      await steps("bot-order-move-tile", [
        { longPressOn: juniper },
        waitFor("Move up", 10_000),
        tap("Move up"),
        waitGone("Move up", 10_000),
      ]);
      const next = await until("the phone's pinned move on the gateway", async () => {
        const value = parseSidebar(await read());
        return value.rev === seeded.rev + 2 ? value : undefined;
      });
      expect(next.pins).toEqual([MAIN_BOT, "otto"]);
      expect(next.order).toEqual(moved.order);
      await precedes(juniper.id, otto.id, "y1");
      await shoot("bot-order-after");

      // launch terminates the app before starting it with its saved pairing.
      launch({ devGateway: front.url });
      await steps("bot-order-relaunch", [
        waitFor(juniper, 120_000),
        waitFor(pip),
        see(marlow),
        see(otto),
      ]);
      await precedes(marlow.id, pip.id, "y1");
      await precedes(juniper.id, otto.id, "y1");
      expect(await read()).toEqual(next);
      await shoot("bot-order-relaunch");

      textSize("accessibility-extra-extra-extra-large");
      await shoot("bot-order-large-text-home");
      await steps("bot-order-large-text", [
        waitFor(otto),
        { longPressOn: otto },
        waitFor("Move up", 10_000),
      ]);
      await shoot("bot-order-large-text-menu");
      await steps("bot-order-move-at-largest", [tap("Move up"), waitGone("Move up", 10_000)]);
      const largest = await until("the phone's move at the largest text size", async () => {
        const value = parseSidebar(await read());
        return value.rev === seeded.rev + 3 ? value : undefined;
      });
      expect(largest.pins).toEqual(seeded.pins);
      expect(largest.order).toEqual(moved.order);

      // Only this phone's sidebar read receives no_durable_identity. The paired reader
      // above still reaches the same gateway directly and can see any accidental write.
      textSize("large");
      deviceOnly = true;
      launch({ devGateway: front.url });
      const rows: [string, string, string, string] = [
        pip.id,
        marlow.id,
        "bot-otto",
        `bot-${MAIN_BOT}`,
      ];
      await steps("bot-order-local-home", [
        waitFor({ id: "connection-dot-connected" }, 120_000),
        ...rows.map((id) => waitFor({ id })),
        notSee(otto),
        notSee(juniper),
      ]);
      expect(localReads).toBeGreaterThan(0);
      // Without a saved order Home uses recent activity, which earlier checks can change.
      const at = await layout();
      const ordered = [pip.id, marlow.id, "bot-otto"].sort(
        (a, b) => at.get(a)![0]!.y1 - at.get(b)![0]!.y1,
      );
      const first = ordered[0]!;
      const second = ordered[1]!;
      await steps("bot-order-local-menu", [
        { longPressOn: { id: second } },
        waitFor("Move up"),
        see("This device only"),
      ]);
      await shoot("bot-order-local-menu");
      await steps("bot-order-local-move", [tap("Move up"), waitGone("Move up")]);
      await precedes(second, first, "y1");

      const readsBeforeQuit = localReads;
      launch({ devGateway: front.url });
      await steps("bot-order-local-relaunch", [
        waitFor({ id: "connection-dot-connected" }, 120_000),
        waitFor({ id: second }),
        see({ id: first }),
      ]);
      await until("the relaunched phone's sidebar read", async () => localReads > readsBeforeQuit);
      await precedes(second, first, "y1");
      expect(localWrites).toBe(0);
      expect(await read()).toEqual(largest);
      await shoot("bot-order-local-relaunch");

      // Forget this gateway's local order before the next check pairs to it.
      await steps("bot-order-local-forget", [
        tap({ id: "settings-button" }),
        scrollTo({ id: "forget" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "forget" }),
        waitFor(lit("Use another gateway?")),
        tap(lit("Use another gateway")),
        waitFor({ id: "address-field" }),
      ]);
    } finally {
      textSize("large");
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

  it("F-131 F-232 F-233 F-235 F-237: on iPhone, Settings reads provider limits and usage and opens a bot's figures for the chosen period", async () => {
    const botId = "otto";
    const { key } = await gatewayTask(botId, "Usage check");
    const params = {
      agentId: botId,
      ...rangeParams(rangeFor("month", Date.now(), deviceTimeZone())),
    };
    try {
      // The app starts paired read-only. The scripted model gives each answer 120 input
      // and 80 output tokens at the gateway's configured zero price.
      await gatewayCall("chat.send", {
        sessionKey: key,
        message: "Hello",
        idempotencyKey: key,
      });
      const figure = await until(
        "the scripted run's usage in the gateway's totals",
        async () => {
          const listed = await gatewayCall<{
            sessions?: Array<{ key: string; usage?: { totalTokens: number } }>;
            totals?: { totalTokens: number };
          }>("sessions.usage", params);
          if (
            !listed.sessions?.some(
              (task) => task.key === key && (task.usage?.totalTokens ?? 0) >= 200,
            )
          )
            return null;
          const figure = figureOf(await gatewayCall("usage.cost", params));
          return !figure.counting && listed.totals?.totalTokens === figure.tokens.total
            ? figure
            : null;
        },
        120_000,
      );

      const limits = { id: "usage-limits-none", text: "No limits reported.*" };
      const bot = {
        id: `usage-bot-${botId}`,
        text: `Otto, ${lit(full(figure.tokens.total))} tokens.*`,
      };
      await steps("usage-overview", [
        tap({ id: "settings-button" }),
        waitFor({ id: "usage-open" }, 20_000),
        tap({ id: "usage-open" }),
        waitFor(limits, 60_000),
        tap({ id: "usage-period-month" }),
        waitFor({ id: "usage-all-total", text: "Every bot: .*tokens.*" }, 60_000),
        scrollTo(bot, "DOWN", SETTINGS_SCROLL_MS),
        still,
      ]);
      await shootPostures("usage-overview");
      await steps("usage-bot", [
        tap(bot),
        waitFor({ id: "usage-input", text: lit(`${full(figure.tokens.input)} tokens`) }, 60_000),
        see({ id: "usage-output", text: lit(`${full(figure.tokens.output)} tokens`) }),
        see({ id: "usage-cacheRead", text: lit(`${full(figure.tokens.cacheRead)} tokens`) }),
        see({ id: "usage-cacheWrite", text: lit(`${full(figure.tokens.cacheWrite)} tokens`) }),
      ]);
      await shootPostures("usage-bot");
      await steps("usage-bot-cost", [
        scrollTo(
          { id: "usage-cost", text: lit(costValue(figure.cost)) },
          "DOWN",
          SETTINGS_SCROLL_MS,
        ),
        scrollTo(
          { id: "usage-breakdown", text: "Breakdown unavailable.*" },
          "DOWN",
          SETTINGS_SCROLL_MS,
        ),
        scrollTo({ id: "usage-source-bots", text: "[0-9,]+ tokens" }, "DOWN", SETTINGS_SCROLL_MS),
        see("Messages from other bots"),
        still,
      ]);
      await shootPostures("usage-bot-cost");
      await steps("usage-back", [
        tap({ id: "usage-back" }),
        waitFor(limits, 60_000),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
      ]);
    } finally {
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it("F-235: on iPhone, Settings names each provider limit in the app's words, not the gateway's label", async () => {
    // The development gateway reports no limits (F-131): a relay of the check's own answers
    // usage.status with two providers and passes every other request to the gateway.
    const now = Date.now();
    const hours = (n: number) => now + n * 3_600_000;
    const limits = {
      updatedAt: now,
      providers: [
        {
          provider: "openai",
          displayName: "OpenAI",
          windows: [{ label: "168h", usedPercent: 42, resetAt: hours(76) }],
        },
        {
          provider: "anthropic",
          displayName: "Claude",
          windows: [
            { label: "5h", usedPercent: 63, resetAt: hours(3) },
            { label: "Week", usedPercent: 86, resetAt: hours(100) },
            { label: "Opus", usedPercent: 18, resetAt: hours(100) },
          ],
        },
      ],
    };
    let asked = 0;
    const front = await relay(env.gateway, {
      fromPhone: (frame) => {
        if (frame.type !== "req" || frame.method !== "usage.status" || !frame.id) return null;
        asked += 1;
        return { type: "res", id: frame.id, ok: true, payload: limits };
      },
    });
    // Each row reads as one element, its name in a sentence: "Claude's 5-hour limit: 63% used, …".
    const row = (provider: string, name: string, percent: number) =>
      `${provider}'s ${lit(name)} limit: ${percent}% used, as of .*, resets [A-Z][a-z]{2} \\d{1,2}\\.`;
    const rows = [
      row("OpenAI", "weekly", 42),
      row("Claude", "5-hour", 63),
      row("Claude", "weekly", 86),
      row("Claude", "Opus", 18),
    ];
    try {
      launch({ fresh: true, devGateway: front.url });
      await steps("usage-limits-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      await steps("usage-limits-open", [
        waitFor({ id: "home" }, 120_000),
        tap({ id: "settings-button" }),
        waitFor({ id: "usage-open" }, 20_000),
        tap({ id: "usage-open" }),
        // A hosted runner's first usage.cost can take about a minute, and the limits show with it.
        waitFor(rows[0]!, 180_000),
        ...rows.slice(1).map((each) => see(each)),
        notSee({ id: "usage-limits-none" }),
        still,
      ]);
      expect(asked).toBeGreaterThan(0);
      // No window is named by the gateway's label alone, as a heading ("Claude · 5h") or in
      // its sentence ("Claude's 5h limit").
      const raw = /(?:OpenAI|Claude)(?: · |'s )(?:168h|5h|Week)\b/i;
      expect((await screenText()).match(raw)?.[0] ?? null).toBeNull();
      await shoot("usage-limit-words");
    } finally {
      await front.close();
    }
  });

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
      waitFor({ id: "t3-code-row" }),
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

  it("F-557: on iPhone, a picture you sent from another device shows in your message when the gateway's address is protected, read back with this device's token in one header and no cookie, and a redirect isn't followed; at a loopback ws:// address the message says this connection can't load it and nothing is asked for", async ({
    annotate,
  }) => {
    // Pictures of the check's own, sent with a message as another device sends them.
    const solid = (rgb: [number, number, number]) =>
      encodePng({
        width: 360,
        height: 240,
        data: Uint8Array.from({ length: 360 * 240 * 4 }, (_, i) =>
          i % 4 === 3 ? 255 : rgb[i % 4]!,
        ),
      });
    const SHOT_RGB: [number, number, number] = [38, 110, 196];
    const shot = solid(SHOT_RGB);
    const words = "Here is the shelf I mentioned.";
    const own = await gatewayTask("pip", "Picture check");
    // Everything made from here on is released at the end, whatever fails.
    let loopback: Proxy | null = null;
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      await gatewayCall("chat.send", {
        sessionKey: own.key,
        message: words,
        idempotencyKey: `ios-picture-${Date.now().toString(36)}`,
        queueMode: "followup",
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            fileName: "shot.png",
            content: shot.toString("base64"),
          },
          {
            type: "image",
            mimeType: "image/png",
            fileName: "moved.png",
            content: solid([200, 120, 40]).toString("base64"),
          },
        ],
      });
      await until("the message's files in history", async () => {
        const history = await gatewayCall<{ messages?: unknown[] }>("chat.history", {
          sessionKey: own.key,
          limit: 20,
        });
        const text = JSON.stringify(history.messages ?? []);
        return text.includes("media://inbound/shot") && text.includes("media://inbound/moved");
      });
      const lineFor = (name: string, line: string = SENT_PICTURE_LINES["cannot-load"]) =>
        `${lit(name)}, \\d+ KB\\. ${lit(line)}`;
      const openTask = (name: string): Step[] => [
        waitFor({ id: "bot-pip" }, 120_000),
        ...openBotTasks("pip"),
        waitFor({ id: `task-${lit(own.key)}` }, 60_000),
        tap({ id: `task-${lit(own.key)}` }),
        waitFor(lit(words), 60_000),
        // The message's files under it, the last one in view.
        scrollTo({ id: "sent-picture", text: name }, "DOWN"),
      ];

      // At a loopback ws:// address: each picture says this connection can't load it.
      loopback = new Proxy(Number(new URL(env.gateway).port));
      const nearUrl = await loopback.start();
      const gatewayPort = Number(new URL(env.gateway).port);
      const media = (url: string) => url.startsWith(INBOUND_MEDIA_ROUTE);
      front = await protectedFront(gatewayPort, (url) =>
        media(url.pathname) && url.searchParams.get("source")?.startsWith("media://inbound/moved")
          ? { status: 302, headers: { location: "/elsewhere" } }
          : null,
      );
      launch({ fresh: true, devGateway: nearUrl });
      await steps("picture-near-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(nearUrl, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      await steps("picture-near", [
        ...openTask(lineFor("moved.png")),
        see({ id: "sent-picture", text: lineFor("shot.png") }),
        see({ id: "sent-picture", text: lineFor("moved.png") }),
        notSee({
          id: "sent-picture",
          text: lit(
            sentPictureAlt({ fileName: "shot.png", mimeType: "image/png", sizeBytes: null }),
          ),
        }),
      ]);
      await shoot("sent-picture-loopback");
      // Every connection the app made there opened its gateway socket: nothing else was asked.
      expect(loopback.requests.length).toBeGreaterThan(0);
      expect(loopback.requests.filter((request) => !request.upgrade)).toEqual([]);

      // At a protected address, a new device of this gateway: the picture is read back and drawn.
      const alt = sentPictureAlt({ fileName: "shot.png", mimeType: "image/png", sizeBytes: null });
      launch({ fresh: true, devGateway: front.url });
      await steps("picture-far-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      const farSince = Date.now();
      // The picture, or its line saying it didn't load once the app's 30 s for the read have
      // passed; then, when the gateway was only slow to answer it, one tap on Try again (#878).
      const far = farPictureSteps(
        lit(alt),
        lineFor("shot.png", SENT_PICTURE_LINES.failed),
        lineFor("moved.png"),
      );
      let slow: FrontRequest[] | null;
      try {
        slow = await readPictureFar(
          steps,
          front,
          [...openTask(lineFor("moved.png")), ...far.first],
          far.again,
        );
      } catch (error) {
        // What the front was asked and answered, the gateway's side and its log's lines then, and
        // the app's reason, each read in a minute at most; Maestro's failure is the one that stands.
        // The front, and the gateway's log, as they were when the steps failed: what the gateway
        // does during the reads below is told apart as later.
        const failed = front!.snapshot();
        const bound = 60_000;
        throw await pictureFailure(
          error,
          {
            screen: (signal, deadline) => screenText(signal, deadline),
            front: () => front!.describe(failed),
            log: () => appLog(Math.ceil((Date.now() - farSince) / 1000) + 30, bound),
          },
          bound,
        );
      }
      // After a tap on Try again, the app's reason must be too-slow, read only now because its log
      // is slow to read.
      const since = Math.ceil((Date.now() - farSince) / 1000) + 30;
      const tried =
        slow && triedPictureAgain(slow, pictureReasons(appLog(since, APP_LOG_TOTAL_MS)));
      // The exact picture sent, drawn from the bytes the gateway gave. The picture is named as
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
      await shoot("sent-picture-protected");

      // The gateway was asked only on its media route, by GET, with no cookie, although each
      // answer set one: moved's ticket, and shot's ticket and bytes, each once, and after a tap on
      // Try again the first read's requests too. The ticket requests, the redirected one too, carry
      // this device's token in their one header, the bytes request none, and no address carries
      // it. The redirect was not followed. The token is compared, never printed.
      expect(farReadProblems(front.requests, front.issued(), slow)).toEqual([]);
      // The run's report says it tapped, with the slow read's lines.
      if (tried) await annotate(tried.message, tried.type);

      // A tap opens it larger, as on the desktop, and Close brings the chat back. On CI a tap now
      // and then didn't open it, with the picture loaded and wholly on screen (#1106), so the check
      // taps again while the viewer isn't up, as a person would, and never while it is: a tap at
      // that point then lands on its backdrop and closes it.
      const openViewer = tapUntilShown(
        { id: "sent-picture", text: lit(alt) },
        { id: "picture-viewer" },
        "Tap the picture",
      );
      const tapped = Date.now();
      let opening: string;
      try {
        opening = await steps("picture-larger", [
          ...openViewer,
          waitFor({ id: "picture-viewer-close" }, 20_000),
          see({ text: lit(alt) }),
        ]);
      } catch (error) {
        // Maestro's failure, with how many taps ran and UIKit's lines about presenting a screen
        // since the first, read in a minute at most.
        const bound = 60_000;
        throw await viewerFailure(
          error,
          openViewer,
          () => appLog(Math.ceil((Date.now() - tapped) / 1000), bound),
          bound,
        );
      }
      // Which tap opened it, said in the run's report (a notice on CI). The first, on run after
      // run, is the healthy baseline; a later tap often would point at the app.
      const opened = tapsTaken(openViewer, opening, "the picture viewer", "opened");
      await annotate(opened.message, opened.type);
      await shootPostures("picture-viewer");
      await steps("picture-larger-closed", [
        tap({ id: "picture-viewer-close" }),
        waitGone({ id: "picture-viewer-close" }, 20_000),
        see({ id: "sent-picture", text: lit(alt) }),
      ]);
    } finally {
      await loopback?.stop();
      await front?.close();
      await gatewayCall("sessions.delete", { key: own.key, deleteTranscript: true }).catch(
        () => {},
      );
    }
  });

  it(
    "F-037 F-038: on iPhone, an admin edits a bot's name and creature from its profile",
    // Pairing, the admin upgrade, the competing edits and both restarts share this deadline.
    { tags: ["bot-profile"], timeout: 60 * 60_000 },
    async () => {
      const name = "Meadow";
      const renamed = "Coral";
      const { agentId } = await gatewayCall<{ agentId: string }>("agents.create", {
        name,
        workspace: workspaceFor("profile-meadow"),
        model: "scripted/dev-1",
      });
      onTestFinished(() =>
        gatewayCall("agents.delete", { agentId, deleteFiles: true }).then(() => {}),
      );
      const reader = await operator("Profile edit check", ["operator.read", "operator.admin"]);
      onTestFinished(() => reader.close());
      expect(reader.grantedScopes).toContain("operator.admin");
      const pictures = await pictureRelay(agentId);
      onTestFinished(() => pictures.close());
      const front = await protectedFront(Number(new URL(pictures.url).port));
      try {
        launch({ fresh: true, devGateway: front.url });
        await steps("profile-edit-pair", [
          waitFor({ id: "welcome" }),
          tap({ id: "connect-a-gateway" }),
          ...typeAddress(front.url, env.token),
          waitFor({ id: "pairing" }, 90_000),
        ]);
        const phone = await until("the phone's pairing request", async () =>
          (await devices()).pending.find(
            (r) => r.displayName === "Clawtrate iPhone" && r.deviceId && r.requestId,
          ),
        );
        expect(phone.scopes).toEqual(INTERACTIVE);
        await openclaw(["devices", "approve", phone.requestId!, "--json"]);
        await steps("profile-before-admin", [
          waitFor({ id: `bot-${agentId}` }, 120_000),
          ...tapUntilShown({ id: `bot-${agentId}` }, { id: "chat-more" }, "Open Meadow"),
          ...chatTasks(),
          tap({ id: "bot-name", text: name }),
          waitFor({ id: "profile-name", text: name }),
          notSee({ id: "profile-edit" }),
          notSee({ id: "profile-change-picture" }),
        ]);
        const phoneFrame = (await layout()).get("bot-profile")![0]!;
        const checkLargeHeader = async (shot: string) => {
          textSize("accessibility-extra-extra-extra-large");
          const controls = await until("both editor actions below the large title", async () => {
            const at = await layout();
            const title = at.get("profile-edit-title")?.[0];
            const cancel = at.get("profile-edit-cancel")?.[0];
            const save = at.get("profile-edit-save")?.[0];
            return title && cancel && save && Math.min(cancel.y1, save.y1) >= title.y2 - 1
              ? [cancel, save]
              : null;
          });
          for (const control of controls) {
            expect(control.x1).toBeGreaterThanOrEqual(phoneFrame.x1);
            expect(control.x2).toBeLessThanOrEqual(phoneFrame.x2);
            expect(control.y2).toBeLessThanOrEqual(phoneFrame.y2);
          }
          await shoot(shot);
        };
        await shoot("profile-before");
        await steps("profile-ask-admin", [
          scrollTo({ id: "bot-job-access-ask" }, "DOWN"),
          tap({ id: "bot-job-access-ask" }),
        ]);
        const admin = await until("the phone's admin request", async () =>
          (await devices()).pending.find((r) => r.deviceId === phone.deviceId && r.requestId),
        );
        expect([...(admin.scopes ?? [])].sort()).toEqual([...ADMIN_SCOPES].sort());
        // The phone receives its rotated token through the WebSocket this test serves.
        await openclaw(["devices", "approve", admin.requestId!, "--json"]);
        const first = "Fern";
        await steps("profile-name", [
          scrollTo({ id: "profile-edit" }, "UP", 120_000),
          tap({ id: "profile-edit" }),
          typeInto("profile-name-field", first),
        ]);
        await shoot("profile-name-editor");
        await checkLargeHeader("profile-name-editor-largest");
        textSize("large");
        const identity = await checkNameSaves(
          reader,
          agentId,
          workspaceFor("profile-meadow"),
          front.url,
          pictures.names,
          first,
          renamed,
        );
        const nameWrites = pictures.names.writes.length;
        await checkPictureSaves(
          reader,
          agentId,
          renamed,
          front.url,
          pictures.traffic,
          "profile-meadow",
          identity,
          async () => {
            await steps("profile-change-shape", [
              tap({ id: "profile-change-picture" }),
              tap({ id: "creature-shellfolk" }),
              tap({ id: "creature-shell-turret" }),
              scrollTo({ id: "creature-pink" }, "DOWN"),
              tap({ id: "creature-pink" }),
            ]);
            await shoot("profile-picture-editor");
            await checkLargeHeader("profile-picture-editor-largest");
            textSize("large");
            // The choice is still local when the phone loses its original socket.
            const before = pictures.traffic.identityReads;
            pictures.drop();
            await until(
              "the phone asked for the gateway identity again",
              async () => pictures.traffic.identityReads > before,
              120_000,
            );
            await steps("profile-picture-reconnected", [
              waitFor({ id: "profile-edit-save", text: "Save", enabled: true }),
            ]);
            expect(pictures.traffic.requests).toHaveLength(0);
            await shoot("profile-picture-reconnected");
          },
        );
        expect(pictures.names.writes).toHaveLength(nameWrites);
      } finally {
        try {
          textSize("large");
        } finally {
          await front.close();
        }
      }
    },
  );

  it("F-655 F-656 F-657 F-659: on iPhone, T3 Code tries the gateway's host first, then asks for an address, returns through the sheet, cancels and disconnects", async ({
    skip,
  }) => {
    const admin = await operator("Clawtrate T3 Code check", [
      "operator.admin",
      "operator.read",
      "operator.pairing",
    ]);
    onTestFinished(() => admin.close());
    skip(
      !openClawAtLeast(admin.serverVersion, 2026, 12, 1),
      "Sign-in by link needs OpenClaw 2026.12.1",
    );
    const loopback = devT3CodeAddress(join(import.meta.dirname, "../../.."), env.instance);
    const standIn = process.env.CLAWTRATE_IOS_T3_HTTPS;
    if (!loopback || !standIn)
      throw new Error("Start the iPhone development gateway with the T3 Code sign-in fixtures.");
    const observed = join(openInstance(env.instance).stateDir, "t3-http-callbacks");
    const callbacks = () => readFileSync(observed, "utf8");
    // Prove the counter is on the gateway's own HTTP listener. This probe has no query.
    const httpGateway = new URL(env.gateway);
    httpGateway.protocol = "http:";
    await fetch(new URL("/oauth/mcp/callback", httpGateway), { method: "OPTIONS" });
    expect(callbacks()).toBe("OPTIONS /oauth/mcp/callback\n");
    writeFileSync(observed, "");
    const request = (method: string, params: Record<string, unknown>) =>
      admin.request(method, params);
    const read = () => loadT3Code(request);
    expect(await connectT3Code({ request, answered: () => false }, loopback)).toMatchObject({
      status: "done",
      view: { entry: "ours", url: loopback, on: false },
    });
    const standInLog = async (): Promise<T3HttpLog> =>
      (await fetch(new URL("/stand-in/log", standIn))).json() as Promise<T3HttpLog>;
    const approvalPages = async (): Promise<number> =>
      (await fetch(new URL("/stand-in/approval-pages", standIn))).json() as Promise<number>;
    // WebKit can paint the page after Maestro has taken the sheet's accessibility snapshot.
    const waitForApprovalPage = (previous: number) =>
      until("the fixture's approval page", async () => (await approvalPages()) > previous, 120_000);
    const before = await standInLog();

    let waitingForUpgrade: unknown;
    let configWrites = 0;
    let loginAsked = 0;
    const returns = new Map<string, boolean>();
    const takeApproving = await shoot();
    const discovery = Promise.withResolvers<void>();
    const through = takeApproving
      ? await relay(env.gateway, {
          async fromPhone(frame) {
            // Keep the Settings row visible after the gateway confirms the server is on
            // and before the first discovery finishes and another screen takes its place.
            if (frame.method === "mcp.authLogin") await discovery.promise;
            return null;
          },
        })
      : null;
    if (through) onTestFinished(() => through.close());
    const front = await protectedFront(
      Number(new URL(through?.url ?? env.gateway).port),
      undefined,
      undefined,
      {
        fromPhone(frame) {
          if (frame.method === "device.scopes.waitUpgrade")
            waitingForUpgrade = frame.params?.requestId;
          if (frame.method === "config.patch") configWrites += 1;
          if (frame.method === "mcp.authLogin" && frame.params?.serverName === T3_SERVER)
            loginAsked += 1;
          // Keep only the RPC id. The callback URL and its code never enter a test record.
          if (
            frame.id &&
            frame.method === "mcp.authLogin" &&
            frame.params?.serverName === T3_SERVER &&
            typeof frame.params?.callbackUrl === "string"
          )
            returns.set(frame.id, false);
          return null;
        },
        fromGateway(frame) {
          if (frame.id && returns.has(frame.id))
            returns.set(frame.id, frame.ok === true && frame.payload?.status === "authorized");
        },
      },
    );
    onTestFinished(() => front.close());
    const phone = await pairWritingPhone(front.url);
    const inferred = `https://${new URL(front.url).hostname}/mcp`;
    const row = { id: "t3-code-row" };
    const connect = { id: "t3-code-connect" };
    const disconnect = { id: "t3-code-disconnect", text: lit("Disconnect T3 Code") };
    const sheet = { id: "t3-code-approval" };
    const status = (id: string, action: string, text: string) => ({
      id,
      text: lit(`${action} T3 Code, ${text}`),
    });
    const notConnected = status(connect.id, "Connect", T3_STATE_WORDS["not-connected"]);
    const connected = { id: "t3-code-status", text: lit(`T3 Code, ${T3_STATE_WORDS.connected}`) };
    const access = { id: "t3-code-access-ask" };
    const approve = lit(T3_APPROVE_LABEL);
    const settings = [
      waitFor({ id: "home" }, 120_000),
      tap({ id: "settings-button" }),
      waitFor({ id: "settings" }),
      scrollTo(row, "DOWN"),
    ];

    await steps("t3-code-open-access", [
      ...settings,
      waitFor(connect, 120_000),
      tap(connect),
      waitGone(connect),
      {
        scrollUntilVisible: {
          element: access,
          direction: "DOWN",
          timeout: 120_000,
          centerElement: true,
        },
      },
      still,
    ]);
    await steps("t3-code-request-admin", [
      ...tapUntilShown(access, { id: "t3-code-access-wait" }, "Request admin access", {
        ms: 20_000,
      }),
    ]);
    const requestId = await until("the phone's live admin request", async () => {
      const { pending } = await admin.request<{ pending: Device[] }>("device.pair.list", {});
      return pending.find(
        (request) =>
          request.deviceId === phone.deviceId &&
          request.requestId === waitingForUpgrade &&
          request.scopes?.includes("operator.admin"),
      )?.requestId;
    });
    await admin.request("device.pair.approve", { requestId });
    const address = { id: "t3-code-address" };
    const submit = { id: "t3-code-submit", text: "Connect" };
    // On a loaded runner the gateway may take a minute per config write.
    const gatewayChangeTimeout = 240_000;
    const hint = {
      id: "t3-code-address-hint",
      text: lit("Enter the address of T3 Code on the gateway's computer."),
    };
    await steps("t3-code-ready", [
      scrollTo(connect, "UP", 120_000),
      waitFor(notConnected),
      notSee(address),
    ]);
    await shoot("t3-code-one-press");
    // The fixture is on an unprivileged port, so discovery on HTTPS's default port misses it.
    if (takeApproving) {
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        await steps("t3-code-approving-row", [
          tap(connect),
          waitFor(
            {
              id: "t3-code-status",
              text: lit("T3 Code, On at this gateway for the sign-in"),
              enabled: false,
            },
            gatewayChangeTimeout,
          ),
          notSee(sheet),
          see({ id: "usage-open", enabled: true }),
        ]);
        await shoot(
          `t3-code-approving-${process.env.CLAWTRATE_IOS_FORM === "duo" ? "folded" : "iphone"}`,
          "dark",
        );
      } finally {
        discovery.resolve();
      }
    }
    await steps("t3-code-find", [
      ...(takeApproving ? [] : [tap(connect)]),
      waitFor(
        { id: "t3-code-not-found", text: lit("Couldn't find T3 Code") },
        gatewayChangeTimeout,
      ),
      scrollTo(hint, "DOWN"),
      see(hint),
      scrollTo(address, "DOWN"),
      see({ ...address, text: lit(inferred) }),
      notSee(sheet),
    ]);
    expect(loginAsked).toBe(1);
    expect(await read()).toMatchObject({ entry: "ours", url: inferred, on: false });
    await shoot("t3-code-address-fallback");
    const writesBefore = configWrites;
    await steps("t3-code-loopback", [
      typeInto(address.id, loopback),
      { pressKey: "Enter" },
      scrollTo({ id: "t3-code-problem" }, "DOWN"),
      waitFor({ id: "t3-code-problem", text: lit("Enter a reachable HTTPS address.") }),
      notSee(sheet),
    ]);
    expect(configWrites).toBe(writesBefore);
    expect(await read()).toMatchObject({ entry: "ours", url: inferred, on: false });
    const pagesBeforeConnect = await approvalPages();
    await steps("t3-code-address", [
      scrollTo(address, "UP"),
      typeInto(address.id, standIn),
      { pressKey: "Enter" },
      waitFor(sheet, gatewayChangeTimeout),
    ]);
    await waitForApprovalPage(pagesBeforeConnect);
    await steps("t3-code-approval-page", [waitFor(approve, 120_000)]);
    expect(await read()).toMatchObject({ entry: "ours", on: true, signedInAt: null });
    await shoot("t3-code-approval");
    await steps("t3-code-cancel", [
      tap({ id: "t3-code-cancel" }),
      waitGone(sheet, gatewayChangeTimeout),
      scrollTo(connect, "UP", 90_000),
      see(notConnected),
    ]);
    expect(returns.size).toBe(0);
    expect(await read()).toMatchObject({
      entry: "ours",
      on: false,
      windowAt: null,
      signedInAt: null,
    });
    await shoot("t3-code-cancelled");

    const pagesBeforeRetry = await approvalPages();
    await steps("t3-code-retry", [
      tap(connect),
      scrollTo(address, "DOWN", 90_000),
      see({ ...address, text: lit(standIn) }),
      scrollTo(submit, "DOWN", 90_000),
      tap(submit),
      waitFor(sheet, gatewayChangeTimeout),
    ]);
    await waitForApprovalPage(pagesBeforeRetry);
    await steps("t3-code-approve", [
      waitFor(approve, 120_000),
      tap(approve),
      waitGone(sheet, gatewayChangeTimeout),
      waitFor(disconnect, 120_000),
      see(connected),
    ]);
    // The gateway accepts the callback URL only while its OAuth state is pending. A browser
    // completing the gateway's HTTP callback would consume that state and this RPC would expire.
    expect([...returns.values()]).toEqual([true]);
    expect(callbacks()).toBe("");
    expect((await standInLog()).tokens - before.tokens).toBe(1);
    expect(await read()).toMatchObject({
      entry: "ours",
      on: false,
      windowAt: null,
      signedInAt: expect.any(Number),
    });
    await shootPostures("t3-code-connected");

    await steps("t3-code-disconnect", [
      tap(disconnect),
      waitFor(connect, gatewayChangeTimeout),
      see(notConnected),
    ]);
    expect(await read()).toMatchObject({ entry: "none", on: false, signedInAt: null });
  });

  it("F-658: on iPhone, an older gateway shows that OpenClaw needs an update for T3 Code", async ({
    skip,
  }) => {
    const reader = await operator("Clawtrate T3 Code version check", ["operator.read"]);
    onTestFinished(() => reader.close());
    skip(
      openClawAtLeast(reader.serverVersion, 2026, 12, 1),
      "Use an OpenClaw version before 2026.12.1",
    );
    const update = { id: "t3-code-status", text: lit("T3 Code, Update needed") };
    await steps("t3-code-update", [
      tap({ id: "settings-button" }),
      waitFor({ id: "settings" }),
      scrollTo({ id: "t3-code-row" }, "DOWN", 120_000),
      waitFor(update, 120_000),
      notSee({ id: "t3-code-connect" }),
      tap(update),
      waitFor({ id: "t3-code-status-detail", text: lit(T3_STATE_WORDS["needs-update"]) }),
      tap({ id: "t3-code-setup-close" }),
      waitFor(update),
    ]);
    await shoot("t3-code-update");
    await steps("t3-code-update-back", [tap({ id: "settings-close" }), waitFor({ id: "home" })]);
  });

  it("F-043: on iPhone, only an admin changes a bot's effort and its profile reads it back", async ({
    annotate,
  }) => {
    const name = "Laurel";
    const provider = "effortcheck";
    const modelRef = `${provider}/dev-1`;
    const { providerPort } = instancePorts(openInstance(env.instance));
    const admin = await operator("Clawtrate effort check", ["operator.admin"]);
    onTestFinished(() => admin.close());
    const config = () =>
      admin.request<{
        hash: string;
        config: {
          agents: { entries: Record<string, { model: unknown; thinkingDefault?: string }> };
          models: { providers: Record<string, unknown> };
        };
      }>("config.get", {});
    // Hooks run in reverse order. Verify the seeded provider once Laurel's account is gone.
    onTestFinished(async () => {
      const key = `agent:${MAIN_BOT}:ios-effort-provider-${randomBytes(4).toString("hex")}`;
      try {
        const { runId } = await admin.send(key, "#text");
        if (typeof runId !== "string")
          throw new Error("The shared provider probe returned no run ID.");
        const end = await admin.terminal(runId, 120_000);
        const response = await fetch(`http://127.0.0.1:${providerPort}/scripted/requests`, {
          signal: AbortSignal.timeout(10_000),
        });
        expect(response.ok).toBe(true);
        const { requests } = (await response.json()) as { requests: RequestRecord[] };
        expect(requests.findLast((row) => row.session === key)).toMatchObject({
          status: 200,
          credential: "other",
        });
        expect(end.state).toBe("final");
        console.log("The shared scripted provider returned HTTP 200 after cleanup.");
      } finally {
        await admin.request("sessions.delete", { key, deleteTranscript: true });
      }
    });
    // Signing out can remove a provider's configured key. Give Laurel a provider of its own.
    const initial = await config();
    expect(initial.config.models.providers[provider] === undefined).toBe(true);
    const patchProvider = (baseHash: string, entry: unknown) =>
      admin.request("config.patch", {
        baseHash,
        raw: JSON.stringify({ models: { providers: { [provider]: entry } } }),
        ...(entry === null ? { replacePaths: [`models.providers.${provider}.models`] } : {}),
      });
    onTestFinished(async () => {
      const current = await config();
      if (current.config.models.providers[provider]) await patchProvider(current.hash, null);
    });
    await patchProvider(initial.hash, accountProviders(providerPort).globex!);
    onTestFinished(async () => {
      await admin.request("models.authLogout", {
        provider,
        credentialType: "api_key",
        agentId: "main",
      });
    });
    const { profileId } = await admin.request<{ profileId: string }>("models.authSetApiKey", {
      provider,
      apiKey: credentialFor("api_key", provider, "laurel"),
      agentId: "main",
    });
    expect(profileId).toMatch(/^effortcheck:.+/);
    const boundModel = `${modelRef}@${profileId}`;
    const { agentId } = await admin.request<{ agentId: string }>("agents.create", {
      name,
      workspace: workspaceFor("profile-laurel"),
      model: boundModel,
    });
    onTestFinished(() =>
      admin.request("agents.delete", { agentId, deleteFiles: true }).then(() => {}),
    );
    const before = (await config()).config.agents.entries[agentId]!;
    expect(readModelConfig(before.model).primary).toBe(boundModel);
    const catalog = await admin.request<{
      models: {
        provider: string;
        id: string;
        available?: boolean;
        thinkingLevels?: (string | { id: string })[];
      }[];
    }>("models.list", { agentId, provider, includeDetails: true });
    const model = catalog.models.find((row) => `${row.provider}/${row.id}` === modelRef);
    await annotate(
      `Configured model catalogue availability: ${String(model?.available)}.`,
      "notice",
    );
    expect(
      model?.thinkingLevels?.map((level) => (typeof level === "string" ? level : level.id)),
    ).toContain("high");
    const writes: unknown[] = [];
    let waitingForUpgrade: string | undefined;
    let reads = 0;
    // The methods whose next frame is held, in order, and what lets each held frame go.
    let hold: string[] = [];
    const held: (() => void)[] = [];
    let refuse = false;
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (frame.method === "config.get") reads += 1;
        if (frame.method === "config.patch")
          writes.push(JSON.parse((frame as { params: { raw: string } }).params.raw));
        if (frame.method === "device.scopes.waitUpgrade")
          waitingForUpgrade = (frame.params as { requestId: string } | undefined)?.requestId;
        if (refuse && frame.method === "config.patch" && frame.id) {
          refuse = false;
          // The gateway's refusal of a patch to a config that changed since the phone read it.
          return {
            type: "res",
            id: frame.id,
            ok: false,
            error: {
              code: "INVALID_REQUEST",
              message: "config changed since last load; re-run config.get and retry",
            },
          };
        }
        if (frame.method !== hold[0]) return null;
        hold.shift();
        // Each frame passes on within the phone's 60 s request timeout.
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 50_000);
          held.push(() => {
            clearTimeout(timer);
            resolve(null);
          });
        });
      },
    });
    const value = (text: string) => ({ id: "profile-effort-value", text });
    const change = { id: "profile-change-effort" };
    const high = { id: "profile-effort-choice", text: "High" };
    // The model is already in the roster. Scrolling to Change while settings load can
    // carry the model above the fixed header before the change button appears. The row shows
    // the catalogue's name, or the model's own id, never the provider with it (#1943).
    const showModel = {
      scrollUntilVisible: {
        element: { id: "profile-model-value" },
        direction: "DOWN",
        timeout: 30_000,
        centerElement: true,
      },
    };
    try {
      const phone = await pairWritingPhone(front.url);
      await steps("effort-profile", [
        waitFor({ id: `bot-${agentId}` }, 120_000),
        ...tapUntilShown({ id: `bot-${agentId}` }, { id: "chat-more" }, "Open Laurel"),
        ...chatTasks(),
        tap({ id: "bot-name", text: name }),
        showModel,
        waitFor(value("Low")),
        notSee(change),
        notSee({ id: "profile-effort-choice" }),
        scrollTo({ id: "bot-job-access-ask" }, "UP"),
        tap({ id: "bot-job-access-ask" }),
      ]);
      // Use the open admin connection so the phone's live upgrade is not waiting on CLI startup.
      const requestId = await until(
        "the phone waiting for approval of its admin request",
        async () => {
          if (!waitingForUpgrade) return undefined;
          const { pending } = await admin.request<{ pending: Device[] }>("device.pair.list", {});
          return pending.find(
            (request) =>
              request.requestId === waitingForUpgrade &&
              request.deviceId === phone.deviceId &&
              request.scopes?.includes("operator.admin"),
          )?.requestId;
        },
      );
      await admin.request("device.pair.approve", { requestId });
      await steps("effort-admin", [
        scrollTo({ id: "profile-edit" }, "UP", 120_000),
        showModel,
        waitFor(value("Low")),
        waitFor(change),
      ]);
      await shoot("profile-effort-admin");
      await steps("effort-choices", [
        tap(change),
        { scrollUntilVisible: { element: high, direction: "DOWN", centerElement: true } },
        still,
      ]);
      await shootPostures("profile-effort-choices");
      const retryRead = { id: "profile-effort-retry", text: "Try again" };
      const recovery = "Read the effort again after the gateway did not answer";
      const sent = writes.length;
      // Up to the top of the profile and past it, a pull to refresh: the settings are read again.
      const pull = { swipe: { start: "50%,20%", end: "50%,90%", duration: 600 } };
      // The save reads the config, then patches it, each held up to 50 s: 100 s under way at least.
      hold = ["config.get", "config.patch"];
      let readsFrom = reads;
      const disabledHigh = { ...high, enabled: false };
      await steps("effort-saving", [
        ...tapUntilShown(high, disabledHigh, "Save High effort"),
        pull,
        pull,
        // Scrolling past the effort card while it reloads leaves it above the search.
        showModel,
        waitFor(value("Low")),
        scrollTo({ text: "Saving effort…" }, "DOWN", 90_000),
        see(disabledHigh),
      ]);
      expect(reads - readsFrom, "the save's config read and the pull's").toBeGreaterThan(1);
      await shootPostures("profile-effort-saving");
      hold = [];
      for (const release of held) release();
      const changed = await steps("effort-changed", [
        scrollTo({ id: "profile-effort-(value|retry)", text: "High|Try again" }, "UP", 120_000),
        {
          runFlow: {
            when: { visible: retryRead },
            commands: [tap({ ...retryRead, label: recovery })],
          },
        },
        waitFor(value("High"), 120_000),
      ]).catch((error: unknown) => {
        // Tells a change the phone never sent from one whose outcome the screen lost (#1967).
        const patches = writes.slice(sent);
        const effort = patches.some((patch) => JSON.stringify(patch).includes('"thinkingDefault"'));
        const values = JSON.stringify(patches);
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}\nSince the tap the phone sent ${patches.length} config.patch frame(s), ${effort ? "one or more" : "none"} with thinkingDefault: ${values.length > 400 ? `${values.slice(0, 400)}…` : values}`,
          { cause: error },
        );
      });
      if (changed.includes(`${recovery}... COMPLETED`))
        await annotate("The first effort read failed. One tap on Try again read High.", "notice");
      const after = (await config()).config.agents.entries[agentId];
      expect(after).toEqual({ ...before, thinkingDefault: "high" });
      expect(readModelConfig(after?.model).primary).toBe(boundModel);
      await annotate(
        `Gateway model before and after: ${boundModel}. Confirmed effort: high.`,
        "notice",
      );
      await steps("effort-reopened", [
        tap({ id: "back", text: lit("Back to Laurel's tasks") }),
        waitFor({ id: `bot-tasks-${agentId}` }),
        tap({ id: "bot-name", text: name }),
        showModel,
        waitFor(value("High")),
        waitFor(change),
      ]);
      await shoot("profile-effort-saved");
      const refusal = { id: "profile-effort-error", text: ".*config changed since last load.*" };
      const low = { id: "profile-effort-choice", text: "Low" };
      refuse = true;
      readsFrom = reads;
      const patched = writes.length;
      await steps("effort-low", [
        tap(change),
        { scrollUntilVisible: { element: low, direction: "DOWN", centerElement: true } },
        tap(low),
      ]);
      // The save reads the config before it patches, seconds on a slow runner. A scroll started
      // before the refusal is drawn leaves it above the screen, out of a scroll down's reach (#2038).
      await until("the phone's refused effort save", async () => writes.length > patched);
      await steps("effort-refused", [
        scrollTo(refusal, "DOWN"),
        pull,
        pull,
        showModel,
        waitFor(value("High")),
        scrollTo(refusal, "DOWN", 120_000),
        see(low),
      ]);
      expect(reads - readsFrom, "the save's config read and the pull's").toBeGreaterThan(1);
      await shootPostures("profile-effort-refused");
      const effort = (level: string) => ({
        agents: { entries: { [agentId]: { thinkingDefault: level } } },
      });
      expect(writes).toEqual([effort("high"), effort("low")]);
    } finally {
      await front.close();
    }
  });

  it("F-040 F-042 F-242: on iPhone, the bot header opens its profile and its instructions", async () => {
    await readSteps("bot-profile", [
      ...openBotTasks("pip"),
      tap({ id: "bot-name", text: "Pip" }),
      waitFor({ id: "bot-profile" }),
      see("Model"),
      // The catalogue read can fail on a loaded runner. Both the name and its fallback are
      // pinned by the mounted profile test.
      waitFor({ id: "profile-model-value", text: "^(?:Scripted dev model|dev-1)$" }),
      see({
        id: "bot-job-access",
        text: lit("Admin access needed. Creating a bot changes the gateway's settings."),
      }),
      // Effort and Fast mode come with the bot's settings, above the instructions: a tap aimed
      // at AGENTS.md before they arrive lands on whatever they push into its place (#1479).
      waitFor({ id: "profile-effort-value" }),
    ]);
    await shootPostures("bot-profile");
    await steps("profile-instructions", [
      scrollTo({ id: "profile-AGENTS.md" }, "DOWN"),
      tap({ id: "profile-AGENTS.md" }),
      still,
      see({ id: "profile-document" }),
      notSee("This file is empty."),
      tap({ id: "back", text: "Back to profile" }),
      tap({ id: "back", text: lit("Back to Pip's tasks") }),
      waitFor({ id: "bot-tasks-pip" }),
      ...backToBots(),
      waitFor({ id: "home" }),
    ]);
  });

  it("F-252: on iPhone, a bot's routines show the schedule, next run and live run history, with no Active switch on a read connection", async () => {
    const name = "Phone routine check";
    const instruction = "Check the morning notes.";
    const { id } = await gatewayCall<{ id: string }>(
      "cron.add",
      scriptedRoutine(name, "pip", instruction),
    );
    const row = { id: `routine-${lit(id)}`, text: `${name}, Every hour, Next run, .+` };
    try {
      await steps("routine-detail", [
        ...openBotTasks("pip"),
        scrollTo({ id: "bot-routines" }, "DOWN"),
        tap({ id: "bot-routines" }),
        waitFor(row),
        tap(row),
        still,
        see({ id: "routines-title", text: name }),
        see("Schedule"),
        see("Every hour"),
        see("Next run"),
        notSee({ id: "routine-active" }),
        notSee({ id: "routine-run-now" }),
        scrollTo({ text: lit(instruction) }, "DOWN"),
        scrollTo({ text: "Run history" }, "DOWN"),
        waitFor(lit("No runs yet.")),
      ]);
      await gatewayCall("cron.run", { id, mode: "force" });
      await steps("routine-history", [
        waitFor({ id: "routine-run-.*", text: ".*Succeeded.*" }, 60_000),
        tap({ id: "back", text: "Back to routines" }),
        waitFor(row),
        tap({ id: "back" }),
        waitFor({ id: "bot-tasks-pip" }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    } finally {
      await gatewayCall("cron.remove", { id }).catch(() => {});
    }
  });

  it("F-351: on iPhone, Run once now runs a paused routine once and leaves it paused", async ({
    annotate,
  }) => {
    const name = "Morning notes";
    const sessionKey = "agent:pip:ios-morning-notes";
    const { id } = await gatewayCall<{ id: string }>("cron.add", {
      ...scriptedRoutine(name, "pip", "Please reply in plain text about the morning notes."),
      sessionTarget: `session:${sessionKey}`,
      enabled: false,
    });
    onTestFinished(() => gatewayCall("cron.remove", { id }).then(() => {}));
    const writes: unknown[] = [];
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (frame.method === "cron.run" || frame.method === "cron.update")
          writes.push([frame.method, (frame as { params?: unknown }).params]);
        return null;
      },
    });
    onTestFinished(() => front.close());
    const phone = await pairWritingPhone(front.url);
    await steps("routine-request-admin", [
      waitFor({ id: "bot-pip" }, 120_000),
      ...openBotTasks("pip"),
      tap({ id: "bot-name", text: "Pip" }),
      scrollTo({ id: "bot-job-access-ask" }, "DOWN"),
      tap({ id: "bot-job-access-ask" }),
    ]);
    const admin = await until("the phone's admin request", async () =>
      (await devices()).pending.find(
        (r) => r.deviceId === phone.deviceId && r.requestId && r.scopes?.includes("operator.admin"),
      ),
    );
    await mustApprove(openInstance(env.instance), "devices", admin.requestId!, admin.deviceId!);
    const row = { id: `routine-${lit(id)}` };
    await steps("routine-paused", [
      tap({ id: "back", text: lit("Back to Pip's tasks") }),
      scrollTo({ id: "bot-routines" }, "DOWN"),
      tap({ id: "bot-routines" }),
      waitFor(row),
      tap(row),
      waitFor({ id: "routines-title", text: name }),
      waitFor({ id: "routine-active" }, 120_000),
    ]);
    await shoot("routine-paused");
    const run = { id: "routine-run-now", text: "Run once now", enabled: true };
    const model = `http://127.0.0.1:${instancePorts(openInstance(env.instance)).providerPort}${HOLD_PATH}`;
    const hold = async (action: "hold" | "release") => {
      const response = await fetch(model, {
        method: "POST",
        body: JSON.stringify({ session: sessionKey, action }),
      });
      expect(response.ok, `the scripted model can ${action} the routine's reply`).toBe(true);
    };
    await hold("hold");
    onTestFinished(() => hold("release"));
    await steps("routine-run-once", [
      see(run),
      tap(run),
      waitFor(lit("Running once. It stays paused."), 120_000),
    ]);
    // Let admission and model startup finish before making the second request. The held
    // stream keeps the run in progress while Maestro starts the next flow.
    await until(
      "the routine's model stream waiting to finish",
      async () => {
        const response = await fetch(`${model}?session=${encodeURIComponent(sessionKey)}`);
        expect(response.ok).toBe(true);
        return ((await response.json()) as { waiting: number }).waiting === 1;
      },
      180_000,
    );
    await steps("routine-already-running", [
      waitFor(run),
      tap(run),
      waitFor(lit("It's already running.")),
    ]);
    expect(await gatewayCall("cron.get", { id })).toMatchObject({
      id,
      enabled: false,
      state: { runningAtMs: expect.any(Number) },
    });
    await hold("release");
    await steps("routine-finished", [
      scrollTo({ text: "Run history" }, "DOWN"),
      scrollTo({ id: "routine-run-.*", text: ".*started by hand, Succeeded.*" }, "DOWN", 120_000),
    ]);
    await shoot("routine-run-finished");
    expect(writes).toEqual(Array(2).fill(["cron.run", { id, mode: "force" }]));
    expect(await gatewayCall("cron.get", { id })).toMatchObject({ id, enabled: false });
    const history = await gatewayCall<{ entries: unknown[] }>("cron.runs", { id, limit: 5 });
    expect(history.entries).toEqual([expect.objectContaining({ jobId: id, status: "ok" })]);
    await annotate(
      "The gateway recorded one successful run. It reported the routine paused during the run and after it finished.",
      "notice",
    );
    await gatewayCall("cron.update", { id, patch: { enabled: true } });
    await steps("routine-now-active", [scrollTo({ id: "routine-run-now", text: "Run now" }, "UP")]);
  });

  it("F-252: on iPhone, Next run names the viewer's time for a cron routine without a zone", async () => {
    const { id } = await gatewayCall<{ id: string }>("cron.add", {
      ...scriptedRoutine("Phone schedule zone", "pip"),
      schedule: { kind: "cron", expr: "0 8 * * 1-5" },
    });
    const row = { id: `routine-${lit(id)}` };
    try {
      await steps("routine-next-run-zone", [
        ...openBotTasks("pip"),
        scrollTo({ id: "bot-routines" }, "DOWN"),
        tap({ id: "bot-routines" }),
        waitFor(row),
        tap(row),
        still,
        scrollTo(
          { text: lit("Your time. The schedule itself runs in the gateway's time zone.") },
          "DOWN",
        ),
        tap({ id: "back", text: "Back to routines" }),
        tap({ id: "back" }),
        waitFor({ id: "bot-tasks-pip" }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    } finally {
      await gatewayCall("cron.remove", { id }).catch(() => {});
    }
  });

  async function attachReviewFiles(key: string) {
    // The gateway writes attachment blocks after the reply. Check when each file is in history.
    await gatewayCall("chat.send", {
      sessionKey: key,
      message: "#attach",
      idempotencyKey: `attach-${key}`,
    });
    await until(
      "the review PDF and note on the bot's reply in history",
      async () => {
        const { messages } = await gatewayCall<{
          messages: {
            role: string;
            content?: { type: string; attachment?: { label?: string; artifactId?: string } }[];
          }[];
        }>("chat.history", { sessionKey: key, limit: 20 });
        return messages.some(({ role, content }) => {
          if (role !== "assistant" || !Array.isArray(content)) return false;
          const names = content.flatMap(({ type, attachment }) =>
            type === "attachment" && attachment?.artifactId ? [attachment.label] : [],
          );
          return names.includes("reviews-draft.pdf") && names.includes("reviews.txt");
        });
      },
      300_000,
    );
  }

  it("F-115: on iPhone, a file a bot attaches shows under its message with its name and size, and Save opens the share sheet for it at once, from a file of the app's own that is gone once the sheet closes", async ({
    annotate,
  }) => {
    // The scripted bot writes a two-page PDF and a text note and hands both over (`#attach`).
    const own = await gatewayTask("pip", "File check");
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    // A line the PDF holds, and nothing else the app keeps: where the shared file is.
    const inPdf = "Lake loop review";
    try {
      await attachReviewFiles(own.key);
      // Files load only from a protected address, as a person's pictures do (F-557).
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("file-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      const pdf = { id: "bot-file-info", text: lit("reviews-draft.pdf, 1 KB") };
      const save = { id: "bot-file-save", text: lit("Save reviews-draft.pdf") };
      await steps("file-row", [
        waitFor({ id: "bot-pip" }, 120_000),
        ...openBotTasks("pip"),
        waitFor({ id: `task-${lit(own.key)}` }, 60_000),
        tap({ id: `task-${lit(own.key)}` }),
        waitFor(lit(ATTACH_TEXT), 60_000),
        scrollTo({ id: "bot-file-info", text: lit("reviews.txt, 1 KB") }, "DOWN"),
        see(pdf),
        see({ id: "bot-file-info", text: lit("reviews.txt, 1 KB") }),
        see(save),
        see({ id: "bot-file-save", text: lit("Save reviews.txt") }),
        notSee("MEDIA:"),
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
      const asked = front.requests.filter((request) => request.url.startsWith("/api/chat/media"));
      // The visible PDF can already have been read for its thumbnail.
      expect(asked.length).toBeGreaterThan(0);
      for (const request of asked) {
        expect(request.method).toBe("GET");
        expect(request.cookie).toBeUndefined();
      }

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
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key: own.key, deleteTranscript: true }).catch(
        () => {},
      );
    }
  });

  it("F-115: on iPhone, tapping a PDF: chat and Task details open the reader with file information, and Close returns to its opener", async ({
    annotate,
  }) => {
    const own = await gatewayTask("pip", "Preview check");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    const pdf = { id: "bot-file-info", text: "reviews-draft\\.pdf.*" };
    const close = { id: "document-preview-close" };
    const info = { id: "document-preview-info" };
    try {
      launch({ fresh: true, devGateway: front.url });
      await steps("preview-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      await steps("preview-open-chat", [
        waitFor({ id: "bot-pip" }, 120_000),
        // Just after pairing, a tap on a slow runner can land while Home is still settling and
        // not open the bot (#1437), so it is tapped again while its conversation hasn't come.
        ...tapUntilShown({ id: "bot-pip" }, { id: "chat-more" }, "open Pip", {
          ms: 20_000,
        }),
        ...chatTasks(),
        waitFor({ id: `task-${lit(own.key)}` }, 60_000),
        tap({ id: `task-${lit(own.key)}` }),
        waitFor({ id: "composer-field" }, 60_000),
        waitFor({ id: "chat-empty" }),
        notSee({ id: "bot-file-info" }),
      ]);
      await attachReviewFiles(own.key);
      await annotate(
        "Both attachment records are in gateway history. The phone has kept the chat open.",
      );
      await steps("preview-live-files", [
        see(lit(ATTACH_TEXT)),
        see(pdf),
        see({ id: "bot-file-info", text: "reviews\\.txt.*" }),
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
    } finally {
      await front.close();
      await gatewayCall("sessions.delete", { key: own.key, deleteTranscript: true }).catch(
        () => {},
      );
    }
  });

  it("F-035: on iPhone, choosing a creature part or colour moves its ring and changes the large New bot picture", async () => {
    const front = await protectedFront(Number(new URL(env.gateway).port));
    try {
      await pairWritingPhone(front.url);
      await steps("creature-home", [waitFor({ id: "new-bot-open" }, 120_000)]);
      await checkCreaturePreview();
    } finally {
      await front.close();
    }
  });

  it("F-520: on iPhone, Finish saves the chosen identity and the first run starts without the bootstrap file", async ({
    annotate,
  }) => {
    await checkNewBotIdentity(pairWritingPhone, annotate);
  });

  it("F-034 F-035 F-472 F-520 F-627: on iPhone, New bot saves the chosen creature and job and retries its refused first message once", async () => {
    const name = "Copper Lantern";
    const id = "copper-lantern";
    const job = "Keeps my reading list and tells me what to read next.";
    const key = botMainConversationKey(id, undefined);
    const attempts: unknown[] = [];
    let allow = false;
    let jobReads = 0;
    let jobWrites = 0;
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        const params = (
          frame as {
            params?: {
              sessionKey?: string;
              idempotencyKey?: string;
              agentId?: string;
              name?: string;
            };
          }
        ).params;
        if (params?.agentId === id && params.name === "AGENTS.md") {
          if (frame.method === "agents.files.get") jobReads++;
          if (frame.method === "agents.files.set") jobWrites++;
        }
        if (frame.method !== "chat.send" || params?.sessionKey !== key || !frame.id) return null;
        attempts.push(params.idempotencyKey);
        return allow
          ? null
          : {
              type: "res",
              id: frame.id,
              ok: false,
              error: { code: "INVALID_REQUEST", message: "Setup message refused" },
            };
      },
    });
    try {
      launch({ fresh: true, devGateway: front.url });
      await steps("new-bot-pair", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      const request = await until("the iPhone's pairing", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("new-bot-job-required", [
        waitFor({ id: "new-bot-open" }, 120_000),
        tap({ id: "new-bot-open" }),
        still,
        typeInto("new-bot-name", name),
        "hideKeyboard",
        tap({ id: "new-bot-next" }),
        see({ id: "new-bot-job-error", text: lit(NEEDS_A_JOB) }),
      ]);
      await shoot("new-bot-job-required");
      await steps("new-bot-job-given", [
        typeInto("new-bot-job", job),
        { pressKey: "Enter" },
        notSee({ id: "new-bot-job-error" }),
      ]);
      await steps("new-bot-look", [
        scrollTo({ id: "creature-shellfolk" }, "DOWN"),
        tap({ id: "creature-shellfolk" }),
        scrollTo({ id: "creature-black" }, "DOWN"),
        tap({ id: "creature-black" }),
        tap({ id: "new-bot-next" }),
        tap({ id: "new-bot-access-ask" }),
      ]);
      const admin = await until("the iPhone's admin request", async () =>
        (await devices()).pending.find((r) => r.deviceId === request.deviceId),
      );
      // The gateway lists a request's scopes in its own order: compare the set asked for.
      expect([...(admin.scopes ?? [])].sort()).toEqual([...ADMIN_SCOPES].sort());
      devGateway("approve");
      await readSteps(
        "new-bot-account",
        [
          waitFor({ id: "new-bot-create" }, 120_000),
          waitFor({ id: "new-bot-refresh-accounts" }, 30_000),
        ],
        front.rpcReport,
      );
      await shoot("new-bot-account");
      await readSteps(
        "new-bot-create",
        [
          scrollTo({ id: "new-bot-gateway-choice" }, "DOWN"),
          tap({ id: "new-bot-gateway-choice" }),
          tap({ id: "new-bot-create", text: "Create and set up" }),
          // Hosted agents.create can take 55s before the config write and first task.
          waitGone({ id: "new-bot" }, 120_000),
          waitFor({ id: "transcript" }),
          see({ id: "title-pill", text: lit(name) }),
          scrollTo({ id: "ask-to-set-up", text: lit(`Ask ${name} to set up`) }, "DOWN", 90_000),
        ],
        front.rpcReport,
      );
      expect(attempts).toEqual([expect.any(String)]);
      await shoot("new-bot-setup-refused");
      allow = true;
      await readSteps(
        "new-bot-retry-setup",
        [
          tap({ id: "ask-to-set-up" }),
          waitGone({ id: "ask-to-set-up" }),
          waitFor({ text: `(?s).*${lit(`What you're for: ${job}`)}.*` }, 90_000),
        ],
        front.rpcReport,
      );
      // The hosted gateway took over three minutes to start the model after accepting the retry.
      await answered("new-bot-setup-reply", key, [
        waitFor({ text: `${lit(NO_REPLY_WRITTEN)}.*` }, 300_000),
      ]);
      await shoot("new-bot-first-message");
      const history = await until("the setup message stored in the main conversation", async () => {
        const { messages } = await gatewayCall<{
          messages?: Array<{ role: string; content: unknown }>;
        }>("chat.history", { sessionKey: key, limit: 40 });
        const user = (messages ?? []).filter((message) => message.role === "user");
        return user.length ? user.map((message) => contentText(message.content)) : undefined;
      });
      expect(history).toEqual([setupMessage(job)]);
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      await steps("new-bot-home", [
        tap({ id: "back", text: "Back to bots" }),
        waitFor({ id: `bot-${id}` }),
      ]);
      const { config } = await gatewayCall<{
        config: { agents: { entries: Record<string, { identity?: { avatar?: string } }> } };
      }>("config.get", {});
      const avatar = config.agents.entries[id]?.identity?.avatar ?? "";
      expect(choiceFromPicture(avatar)).toEqual(firstChoice("shellfolk", "black"));
      const png = Buffer.from(avatar.split(",")[1] ?? "", "base64");
      // The phone draws the picture at the screen's scale, so its side is a whole number of
      // points near 128 pixels (126 on a 3x screen); the desktop's is exactly 128 (#1430).
      const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      expect(width).toBe(height);
      expect(Math.abs(width - 128)).toBeLessThanOrEqual(3);
      const { file } = await gatewayCall<{ file: { content?: string } }>("agents.files.get", {
        agentId: id,
        name: "IDENTITY.md",
      });
      expect(file.content).toContain(`- **Name:** ${name}`);
      const instructions = () =>
        gatewayCall<{ file: { content?: string } }>("agents.files.get", {
          agentId: id,
          name: "AGENTS.md",
        });
      expect(jobOf((await instructions()).file.content ?? "")).toBe(job);
      const changed = "Keeps my reading list and notes.";
      const draft = "Keeps my reading list";
      await steps("new-bot-job-settings", [
        ...openBotTasks(id),
        tap({ id: "bot-name", text: lit(name) }),
        // The job is below the profile header. Scrolling while it loads can carry it offscreen.
        waitFor({ id: "bot-job-value", text: lit(job) }, 30_000),
        tap({ id: "bot-job-change" }),
        typeInto("bot-job-field", draft),
      ]);
      const reads = jobReads;
      const writes = jobWrites;
      expect(front.dropPhones()).toBeGreaterThan(0);
      await until(
        "the reconnected phone reads this bot's instructions",
        async () => jobReads > reads,
        120_000,
      );
      await readSteps(
        "new-bot-job-restored",
        [waitFor({ id: "bot-job-field", text: lit(draft) }, 120_000)],
        front.rpcReport,
      );
      expect(jobWrites).toBe(writes);
      expect(jobOf((await instructions()).file.content ?? "")).toBe(job);
      await shoot("new-bot-job-restored");
      await steps("new-bot-job-save", [
        typeInto("bot-job-field", changed),
        { pressKey: "Enter" },
        tap({ id: "bot-job-save" }),
        waitFor({ id: "bot-job-value", text: lit(changed) }),
      ]);
      expect(jobOf((await instructions()).file.content ?? "")).toBe(changed);
      expect(jobWrites).toBe(writes + 1);
      await shoot("new-bot-job-saved");
    } finally {
      await front.close();
    }
  });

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

  it("F-068 F-073 F-097 F-106: on iPhone, paired with write, a message typed in a task's chat is sent, shows once and gets the bot's reply, a draft stays with its task, and Stop stops a run going on and says that it stopped", async ({
    annotate,
  }) => {
    await firstRun("marlow", annotate);
    const { key } = await gatewayTask("marlow", "Composer check");
    const hello = "Hello from the iPhone check";
    const draft = "A draft kept for later";
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("composer-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("composer-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "transcript" }, 20_000),
      ]);
      await steps("composer-ready", [
        waitFor({ id: "composer-field" }, 120_000),
        notSee({ id: "read-only" }),
        notSee({ id: "send" }),
      ]);
      await shoot("composer-empty");

      // Sent: it shows at once, then once as history holds it, and the bot answers.
      await answered("composer-send", key, [
        typeInto("composer-field", hello),
        waitFor({ id: "send" }, 10_000),
        tap({ id: "send" }),
        waitFor({ text: lit(hello) }, 30_000),
        // The reply's words are on the bubble's child, not on `turn-bot` itself.
        waitFor({ text: `${lit(NO_REPLY_WRITTEN)}.*` }, 180_000),
        waitGone({ id: "outgoing" }, 60_000),
        notSee({ id: "send" }),
      ]);
      const history = await gatewayCall<{ messages?: Array<{ role?: string }> }>("chat.history", {
        sessionKey: key,
        limit: 40,
      });
      expect(
        (history.messages ?? []).filter(
          (m) => m.role === "user" && JSON.stringify(m).includes(hello),
        ),
      ).toHaveLength(1);
      await shoot("composer-replied");

      // A draft stays with its task: Back and in again, it is still in the field.
      await steps("composer-draft", [
        typeInto("composer-field", draft),
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field", text: lit(draft) }, 20_000),
      ]);

      // Stop: beside Send while the run goes on; pressed, the run stops and the chat says so.
      // "Stopping…" lasts only as long as the gateway's abort, too short to wait for here; the
      // unit tests see it (composer.test.ts, F-097).
      const unhold = holdStreamCompletion(key);
      onTestFinished(unhold);
      await steps("composer-run", [
        typeInto("composer-field", "#stream 20"),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Marlow" }, 120_000),
        waitFor({ id: "running" }, 60_000),
      ]);
      await shoot("composer-running");
      await steps("composer-stop", [
        tap({ id: "stop" }),
        waitFor({ text: "Stopped.*Completed actions are not undone\\." }, 120_000),
        waitFor({ id: "stop-note" }),
        notSee({ id: "stop" }),
        notSee({ id: "stopping" }),
      ]);
      unhold();
      await shoot("composer-stopped");
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it("F-649: task picker: on iPhone, choose a task with @, remove it, then send it as a chip", async () => {
    const conversation = await gatewayTask("pip", "Task links");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    const destinations = [conversation.key];
    onTestFinished(async () => {
      await front.close();
      await Promise.all(
        destinations.map((key) =>
          gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {}),
        ),
      );
    });
    const field = { id: "composer-field" };
    const recipient = { id: `task-${lit(conversation.key)}` };
    const { deviceId: gatewayId } = await gatewayCall<{ deviceId: string }>(
      "gateway.identity.get",
      {},
    );
    await pairWritingPhone(front.url);
    await steps("open-task-link-composer", [
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks("pip"),
      waitFor(recipient),
      tap(recipient),
      waitFor(field),
    ]);
    const cases = [
      { posture: "folded", titles: ["Cedar", "Maple"] },
      { posture: "upright", titles: ["Birch", "Alder"] },
      { posture: "wide", titles: ["Aspen", "Willow"] },
    ] as const;
    const shootDraft = async (name: string) => {
      if (!canUnfold) return shoot(name);
      if (!(await shoot())) return;
      try {
        for (const appearance of ["light", "dark"] as const) {
          simctlOnce(["ui", env.device, "appearance", appearance]);
          // The Duo can still have the old frame on screen after changing appearance.
          await until(`the draft to draw in ${appearance}`, async () => {
            const [red] = screen(390)(12, 36);
            return red !== undefined && red < 128 === (appearance === "dark");
          });
          await shoot(name, appearance);
        }
      } finally {
        simctlOnce(["ui", env.device, "appearance", "light"]);
      }
    };
    try {
      for (const { posture, titles } of canUnfold ? cases : cases.slice(0, 1)) {
        if (canUnfold) await duoPosture("folded");
        for (const [size, query] of [
          ["default", titles[0]],
          ["ax5", titles[1]],
        ] as const) {
          textSize(size === "default" ? "large" : "accessibility-extra-extra-extra-large");
          const task = await gatewayTask("marlow", query);
          destinations.push(task.key);
          const rowLabel = `${task.title}, Task, Marlow`;
          const row = { id: "composer-menu-row", text: lit(rowLabel) };
          const remove = {
            id: "composer-task-remove",
            text: lit(`Remove task, ${task.title}`),
          };
          const sent = {
            id: "thread-link-open",
            text: lit(task.title),
            childOf: { id: "turn-user" },
          };
          const words = "Use this task";
          const findTask = [
            typeInto(field.id, `${words} @${query}`),
            waitFor(row, 60_000),
            ...(size === "ax5" ? [still] : []),
          ];
          const chosen = [waitFor(remove), see({ ...field, text: `${lit(words)} ?` })];
          const name = `task-picker-${posture}-${size}`;
          if (process.env.CLAWTRATE_IOS_FORM === "duo") {
            const chooseTask = async (attempt: string) => {
              // Wait for the Duo keyboard to settle before reading the picker bounds. Maestro can
              // target an element's earlier position when the outer display's keyboard moves it.
              await steps(`${name}-${attempt}-find`, [tap(field), still, ...findTask, still]);
              await steps(`${name}-${attempt}-choose`, [
                await composerMenuTap(new RegExp(`^${lit(rowLabel)}$`), row),
                ...chosen,
              ]);
            };
            await chooseTask("first");
            await steps(`${name}-remove`, [tap(remove), waitGone(remove)]);
            await chooseTask("again");
          } else {
            const chooseTask = [...findTask, tap(row), ...chosen];
            await steps(`${name}-remove-and-add`, [
              ...chooseTask,
              tap(remove),
              waitGone(remove),
              ...chooseTask,
            ]);
          }
          if (posture === "folded") {
            await shootDraft(`${name}-draft`);
          } else {
            // Maestro addresses the outer display's bounds. Capture the live draft on the
            // inner display, then fold again to verify the chip and send.
            if (posture === "wide" && size === "ax5")
              await steps(`${name}-dismiss-keyboard`, [
                { swipe: { from: { id: "transcript" }, direction: "DOWN" } },
                still,
              ]);
            await duoPosture(posture);
            try {
              await shootDraft(`${name}-draft`);
            } finally {
              await duoPosture("folded");
            }
          }
          await steps(`${name}-send`, [
            waitFor(remove),
            tap({ id: "send" }),
            waitGone(remove),
            waitGone({ id: "outgoing" }, 90_000),
          ]);
          const expected = `${words}\n\n${taskLinkMarkdown(task, gatewayId)}`;
          await until("the selected task went after the words", async () => {
            const history = await gatewayCall<{
              messages?: Array<{ role?: string; content: unknown }>;
            }>("chat.history", { sessionKey: conversation.key, limit: 16 });
            return history.messages?.some(
              (message) => message.role === "user" && contentText(message.content) === expected,
            );
          });
          // At large text sizes the bot's reply can fill the visible transcript above the
          // keyboard. Put the keyboard away and scroll back to the user's message if needed.
          await steps(`${name}-sent-chip`, [
            {
              runFlow: {
                when: { notVisible: sent },
                commands: [
                  { swipe: { from: { id: "transcript" }, direction: "DOWN" } },
                  still,
                  { runFlow: { when: { notVisible: sent }, commands: [scrollTo(sent, "UP")] } },
                ],
              },
            },
            waitFor(sent, 90_000),
          ]);
        }
      }
    } finally {
      textSize("large");
      if (canUnfold) await duoPosture("folded");
    }
  });

  it("F-070 F-071: on iPhone, paired with write, @ in a task's composer lists the bots and puts the chosen name where it was typed, and / at its start lists the gateway's commands, tagged, the chosen one a chip that stays with the draft", async () => {
    const { key } = await gatewayTask("marlow", "Menus check");
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("menus-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("menus-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ]);
      // "@": the bot by name, put where it was typed.
      const mention = { id: "composer-menu-row", text: "@Marlow, Bot" };
      const command = { id: "composer-menu-row", text: "/status, Command.*" };
      await steps("menus-mention", [
        typeInto("composer-field", "Ask @Mar"),
        waitFor(mention, 30_000),
        ...(isDuo ? [still] : []),
      ]);
      await steps("menus-choose-mention", [
        await composerMenuTap(/^@Marlow, Bot$/, mention),
        waitGone({ id: "composer-menu" }, 10_000),
        see({ id: "composer-field", text: "Ask @Marlow ?" }),
      ]);
      // "/": the gateway's commands, tagged; the chosen one a chip, kept with the draft.
      await steps("menus-slash", [
        typeInto("composer-field", "/stat"),
        waitFor(command, 30_000),
        notSee({ id: "jump-to-latest" }),
      ]);
      await shootPostures("composer-slash");
      if (canUnfold) await steps("menus-slash-folded", [waitFor(command), still]);
      await steps("menus-chip", [
        await composerMenuTap(/^\/status, Command/, command),
        waitFor({ id: "token-chip", text: "Command, /status" }, 10_000),
        notSee({ id: "composer-menu" }),
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "token-chip", text: "Command, /status" }, 20_000),
      ]);
      await shoot("menus-chip");
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it("F-071: on iPhone, choosing a personal skill saved after the task started attaches it, Undo takes only that skill off, and its chip sends the confirmed command", async ({
    annotate,
  }) => {
    const person = await operator("Clawtrate skill check", ["operator.read", "operator.write"]);
    onTestFinished(() => person.close());
    type Skill = { skillId: string; name: string; revision: string };
    const save = async (slug: string, description: string) => {
      const { entry } = await person.request<{ entry: Skill }>("skills.library.save", {
        slug,
        expectedRevision: null,
        content: `---\nname: ${slug}\ndescription: ${description}\n---\n\n${description}\n`,
      });
      onTestFinished(() =>
        person
          .request("skills.library.mutate", {
            skillId: entry.skillId,
            expectedRevision: entry.revision,
            action: "remove",
          })
          .then(() => {}),
      );
      return entry;
    };
    const earlier = await save("harbour-tides", "Give the next high tide at the harbour.");
    const key = "agent:marlow:ios-skill-selection";
    await person.request("sessions.create", { key, agentId: "marlow", label: "Night sky" });
    onTestFinished(() =>
      gatewayCall("sessions.delete", { key, deleteTranscript: true }).then(() => {}),
    );
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    await pairWritingPhone(front.url);
    await steps("skill-open", [
      waitFor({ id: "home" }, 120_000),
      waitFor({ id: "bot-marlow" }, 60_000),
      ...openBotTasks("marlow"),
      waitFor({ id: `task-${lit(key)}` }, 60_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "composer-field" }, 120_000),
    ]);

    const slug = "moon-phase";
    const later = await save(slug, "Give the phase of the moon tonight.");
    const list = async () =>
      (
        await person.request<{
          session: { selections: Skill[]; attachable: Skill[] };
        }>("skills.library.list", { sessionKey: key })
      ).session;
    const selected = async () => (await list()).selections.map((s) => s.skillId).sort();
    const before = await selected();
    expect(before).toContain(earlier.skillId);
    expect(before).not.toContain(later.skillId);
    expect((await list()).attachable.map((s) => s.skillId)).toContain(later.skillId);
    await annotate(
      "The gateway listed the earlier skill as selected and moon-phase as attachable.",
    );
    const row = { id: "composer-menu-row", text: `${slug}, Your skill(, .*)?` };
    const attached = { id: "skill-line", text: lit(`Attached ${slug} to this task.`) };
    const token = { id: "token-chip", text: lit(`Your skill, ${slug}`) };
    await steps("skill-list", [
      typeInto("composer-field", "/moon"),
      waitFor({ id: "composer-menu-(row|empty)" }, 30_000),
    ]);
    await shoot("skill-menu");
    await steps("skill-choose", [
      tap(row),
      waitFor(attached, 30_000),
      see(token),
      see({ id: "skill-undo" }),
    ]);
    const withSkill = [...before, later.skillId].sort();
    expect(await selected()).toEqual(withSkill);
    await annotate("After selection, the gateway listed both skills on Night sky.");
    await shoot("skill-attached");
    await steps("skill-undo", [
      tap({ id: "skill-undo" }),
      waitFor({ id: "skill-line", text: lit(`Detached ${slug} from this task.`) }, 30_000),
      notSee({ id: "token-chip" }),
    ]);
    expect(await selected()).toEqual(before);
    await annotate("After Undo, the gateway listed exactly the original selections.");
    await shoot("skill-detached");
    await steps("skill-send", [
      typeInto("composer-field", "/moon"),
      waitFor(row),
      tap(row),
      waitFor(attached, 30_000),
      // Typing behind the chip keeps it. Erasing an empty field would remove it.
      tap({ id: "composer-field" }),
      { inputText: "for tonight" },
      waitFor({ id: "composer-field", text: lit("for tonight") }),
      see(token),
      tap({ id: "send" }),
    ]);
    await until(
      "the skill's message and reply in gateway history",
      async () => {
        const { messages } = await person.request<{
          messages: Array<{ role: string; content: unknown }>;
        }>("chat.history", { sessionKey: key, limit: 20 });
        const user = messages.filter((m) => m.role === "user");
        const reply = messages
          .filter((m) => m.role === "assistant")
          .map((m) => contentText(m.content))
          .join(" ");
        return (
          user.length === 1 &&
          contentText(user[0]!.content).includes(`/skill ${later.name} for tonight`) &&
          reply.includes("Use the following explicitly referenced skills") &&
          reply.includes(later.name)
        );
      },
      180_000,
    );
    expect(await selected()).toEqual(withSkill);
    await annotate(
      "Gateway history held the chip command in one user message and the scripted reply named the referenced skill.",
    );
  });

  it("F-061 F-096 F-281 F-282: on iPhone, paired with write, during a run the mode word opens the send menu in the system's sheet; Queue after this turn waits as Queued with Send now and Cancel, Cancel takes it away, and Start as new task starts one under the same bot while this chat stays open", async ({
    annotate,
  }) => {
    await firstRun("marlow", annotate);
    const { key, title } = await gatewayTask("marlow", "Send modes check");
    const queued = "Queued from the iPhone";
    const started = "Reply with a note on the picnic plan.";
    const reply = "Happy to help. The plan looks sound; I would leave half an hour earlier.";
    const before = new Set((await sessions()).map((row) => row.key));
    const history = async (sessionKey: string) => {
      const { messages } = await gatewayCall<{
        messages: Array<{ role: string; content: unknown }>;
      }>("chat.history", { sessionKey, limit: 40 });
      return messages.map((m) => ({ role: m.role, text: contentText(m.content) }));
    };
    let created: string | null = null;
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    /** Open the mode word's sheet and choose in it. */
    const menu = (choice: string): Step[] => [
      tap({ id: "mode-word" }),
      waitFor(lit(choice), 10_000),
      tap(lit(choice)),
    ];
    const unhold = holdStreamCompletion(key);
    onTestFinished(unhold);
    try {
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("modes-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("modes-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ]);
      // Hold the original run open while choosing Queue, cancelling it and starting the new task.
      await answered("modes-queue", key, [
        typeInto("composer-field", "#stream 20"),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Marlow" }, 120_000),
        typeInto("composer-field", queued),
        waitFor({ id: "mode-word", text: "How to send: Steer" }, 10_000),
        ...menu("Queue after this turn"),
        waitFor({ id: "mode-word", text: "How to send: Queue" }, 10_000),
        tap({ id: "send" }),
        // The row reads as one element, its state after its words.
        waitFor({ id: "outgoing-waiting", text: `${lit(queued)}, Queued` }, 30_000),
        see({ id: "outgoing-sendQueuedNow", text: "Send now" }),
        see({ id: "outgoing-cancelQueued", text: "Cancel" }),
      ]);
      await shoot("modes-queued");
      // Cancel takes it away, and the run goes on. Send now isn't pressed here: a steer sent while
      // the scripted model streams can end the run (docs/research/gateway-capabilities.md).
      await steps("modes-cancel", [
        tap({ id: "outgoing-cancelQueued" }),
        waitGone({ text: `${lit(queued)}.*` }, 30_000),
        see({ id: "stop", text: "Stop Marlow" }),
      ]);
      // Start as new task: this chat stays, its draft clears, and the task is the bot's.
      await steps("modes-new-task", [
        typeInto("composer-field", started),
        ...menu("Start as new task"),
        waitGone({ id: "send" }, 30_000),
        see({ id: "transcript" }),
        see({ id: "stop", text: "Stop Marlow" }),
        notSee({ text: `${lit(started)}.*` }),
      ]);
      const newKey = await until("the task Start as new task made", async () => {
        for (const row of await sessions()) {
          if (before.has(row.key) || !row.key.startsWith("agent:marlow:")) continue;
          const turns = await history(row.key);
          if (turns.some((m) => m.role === "user" && m.text === started)) return row.key;
        }
        return null;
      });
      created = newKey;
      expect(newKey).not.toBe(key);
      unhold();
      await until(
        "the run's end",
        async () => {
          const row = (await sessions()).find((each) => each.key === key);
          return row && !row.hasActiveRun && row.status !== "running" ? row : null;
        },
        120_000,
      );
      const turns = await until(
        "Marlow's reply in the new task's history",
        async () => {
          const rows = await history(newKey);
          return rows.some((m) => m.role === "assistant" && m.text) ? rows : null;
        },
        180_000,
      );
      expect(turns.filter((m) => m.role === "user" || m.role === "assistant")).toEqual([
        { role: "user", text: started },
        { role: "assistant", text: reply },
      ]);
      const original = await history(key);
      expect(original.filter((m) => m.role === "user")).toEqual([
        { role: "user", text: "#stream 20" },
      ]);
      for (const text of [queued, started, reply])
        expect(original.some((m) => m.text.includes(text))).toBe(false);
      await annotate(
        "The new Marlow task held the picnic request followed by its scripted reply. The original held only the stream request from the user.",
      );

      const heading = { id: "task-line", text: lit(title) };
      await steps("modes-original-chat", [
        scrollTo(heading, "UP", TRANSCRIPT_SCROLL_MS),
        { swipe: { start: "50%,35%", end: "50%,70%", duration: 450 } },
        still,
        see(heading),
        see({ text: lit("#stream 20") }),
        notSee({ text: lit(reply) }),
      ]);
      await shoot("modes-original-chat");
      const newTask = { id: `task-${lit(newKey)}` };
      await steps("modes-open-new-task", [
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor(newTask, 60_000),
        tap(newTask),
        waitFor({ text: lit(reply) }, 60_000),
        see({ text: lit(started) }),
        notSee({ text: lit("#stream 20") }),
      ]);
      await shoot("modes-new-task-reply");
    } finally {
      unhold();
      await front?.close();
      for (const each of [key, created])
        if (each)
          await gatewayCall("sessions.delete", { key: each, deleteTranscript: true }).catch(
            () => {},
          );
    }
  });

  it("F-668: at the largest text size a pending question stays reachable above the keyboard", async () => {
    const { key } = await gatewayTask("pip", "Trip questions");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(async () => {
      await front.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true });
    });
    await inject(
      key,
      Array.from(
        { length: 12 },
        (_, i) =>
          `Day ${i + 1}. The itinerary leaves time for a walk and a stop for lunch before we check in.`,
      ).join("\n\n"),
    );
    await pairWritingPhone(front.url);
    const sender = await operator("Question check", [
      "operator.read",
      "operator.write",
      "operator.questions",
    ]);
    onTestFinished(() => sender.close());
    // A loaded runner can take several minutes between Simulator interactions.
    const { runId } = await sender.request<{ runId: string }>(
      "chat.send",
      { sessionKey: key, message: "#ask-text 2700", idempotencyKey: key },
      180_000,
    );
    await sender.waitFor(
      "the pending typed-answer question",
      (event) => {
        const question = event.payload as { sessionKey?: string; runId?: string } | undefined;
        return (
          event.event === "question.requested" &&
          question?.sessionKey === key &&
          question.runId === runId
        );
      },
      300_000,
    );
    await answered("ax5-open-question-task", key, [
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks("pip"),
      waitFor({ id: `task-${lit(key)}` }),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "composer-field" }),
      waitFor({ id: "question-card" }, 180_000),
    ]);
    const jump = { id: "jump-to-latest" };
    textSize("accessibility-extra-extra-extra-large");
    try {
      await steps("ax5-read-back", [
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
      await steps("ax5-focus-draft", [typeInto("composer-field", "Friday\nSaturday\nSunday")]);
      expect(front.dropPhones()).toBeGreaterThan(0);
      const hold = setInterval(() => front.dropPhones(), 750);
      try {
        await steps("ax5-jump-while-reconnecting", [
          waitFor({ id: "status-strip" }),
          waitFor({ id: "chat-header-compact" }),
          see(jump),
        ]);
        const at = await layout();
        const notices = at.get("status-strip") ?? [];
        expect(notices).toHaveLength(1);
        const notice = at.get("chat-notice")![0]!;
        expect(notices[0]!.y1).toBeLessThan(notice.y2);
        expect(notice.y2).toBeLessThanOrEqual(at.get("transcript")![0]!.y1);
        await steps("ax5-jump-to-question", [tap(jump), waitGone(jump)]);
      } finally {
        clearInterval(hold);
      }
      await steps("ax5-focus-answer", [
        waitGone({ id: "status-strip" }, 90_000),
        {
          scrollUntilVisible: {
            element: { id: "question-own" },
            direction: "DOWN",
            timeout: LARGEST_TEXT_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
        typeInto("question-own", "Weekend by the coast"),
      ]);
      await until("the entire typed-answer field and Send inside the transcript", async () => {
        const boxes = await layout();
        const transcript = boxes.get("transcript")?.[0];
        const field = boxes.get("question-own")?.[0];
        const send = boxes.get("question-send-own")?.[0];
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
          Math.min(field.y1, send.y1) >= top - 1 &&
          Math.max(field.y2, send.y2) <= composer.y1 + 1
        );
      });
      await shoot("chat-ax5-typed-answer");
      if (canUnfold) {
        try {
          await duoPosture("wide");
          await shoot("chat-ax5-open-wide-keyboard");
        } finally {
          await duoPosture("folded");
        }
      }
    } finally {
      textSize("large");
    }
  });

  it("F-674: iPhone keeps a question open after its wait and sends a late answer", async () => {
    const needs = await gatewayTask("pip", "Route question");
    const fallback = await gatewayTask("pip", "Cache question");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(async () => {
      await front.close();
      for (const { key } of [needs, fallback])
        await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    });
    await pairWritingPhone(front.url);

    const sender = await operator("Late question check", [
      "operator.read",
      "operator.write",
      "operator.questions",
    ]);
    onTestFinished(() => sender.close());
    const ask = async (key: string, message: string) => {
      const { runId } = await sender.request<{ runId: string }>(
        "chat.send",
        { sessionKey: key, message, idempotencyKey: key },
        180_000,
      );
      await sender.waitFor(
        "the gateway's question",
        (event) => {
          const question = event.payload as { sessionKey?: string; runId?: string } | undefined;
          return (
            event.event === "question.requested" &&
            question?.sessionKey === key &&
            question.runId === runId
          );
        },
        180_000,
      );
    };
    const history = async (sessionKey: string) =>
      (
        await sender.request<{ messages?: Array<{ role?: string; content?: unknown }> }>(
          "chat.history",
          { sessionKey, limit: 20 },
        )
      ).messages ?? [];
    const replied = (key: string, text: string) =>
      until(
        text,
        async () =>
          (await history(key)).some(
            (row) => row.role === "assistant" && contentText(row.content).includes(text),
          ),
        180_000,
      );

    const task = { id: `task-${lit(needs.key)}` };
    const openCard = { id: "late-question-card" };
    const route = "Which route should I plan for Saturday?";
    const title = { id: "question-title", text: lit(route) };
    const option = { id: "question-option-A", text: lit("A, Lake loop") };
    const latest = { id: "jump-to-latest" };
    const toEnd: Step = {
      runFlow: { when: { visible: latest }, commands: [tap(latest), waitGone(latest)] },
    };
    await steps("late-question-task-list", [
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks("pip"),
      waitFor(task, 60_000),
    ]);
    await ask(needs.key, "#ask-needs");
    await replied(needs.key, "I'll wait for your answer before I plan the route.");
    await steps("late-question-task-waits", [
      waitFor({ ...task, text: lit(`${needs.title}, needs you`) + ROW_TIME }, 120_000),
    ]);
    await shoot("late-question-waiting-task");
    await steps("late-question-stays-open", [
      tap(task),
      waitFor(openCard, 120_000),
      ...scrollToChat(title, "UP", TRANSCRIPT_SCROLL_MS),
      see(option),
      see({ id: "question-own" }),
      notSee({ id: "late-question-line" }),
      notSee({ id: "question-folded" }),
    ]);

    if (canUnfold && (await shoot())) {
      try {
        for (const [size, setting] of [
          ["default", "large"],
          ["ax5", "accessibility-extra-extra-extra-large"],
        ] as const) {
          textSize(setting);
          for (const posture of ["folded", "upright", "wide"] as const) {
            await duoPosture(posture);
            // At AX5 the heading can be taller than the reading area. Bring an answer
            // into view so the picture shows where the person can act.
            const atLargestSize = size === "ax5";
            if (posture === "folded") {
              await steps(`late-question-${posture}-${size}`, [
                toEnd,
                ...scrollToChat(atLargestSize ? option : title, "UP", LARGEST_TEXT_SCROLL_MS),
              ]);
            } else {
              // The chat preserves the reading position across the display change.
              await steps(`late-question-${posture}-${size}`, [
                waitFor({ id: "conversation-list" }),
              ]);
            }
            await shoot(`late-question-open-${posture}-${size}`);
          }
        }
      } finally {
        await duoPosture("folded");
        textSize("large");
      }
    } else {
      await shoot("late-question-open");
    }

    await ask(fallback.key, "#ask-default");
    const lateMessage = `About your question "${route}": Lake loop`;
    const folded = { id: "late-question-folded", text: lit(`Pip asked · ${route}`) };
    await answered("late-question-answer", needs.key, [
      toEnd,
      ...scrollToChat(option, "UP", TRANSCRIPT_SCROLL_MS),
      tap(option),
      waitFor(folded, 120_000),
      notSee(openCard),
    ]);
    await replied(needs.key, "Got it: Lake loop. Planning that now.");
    expect(
      (await history(needs.key))
        .filter((row) => row.role === "user")
        .map((row) => contentText(row.content)),
    ).toEqual(["#ask-needs", lateMessage]);
    await steps("late-question-folded-in-view", scrollToChat(folded, "UP", TRANSCRIPT_SCROLL_MS));
    await shoot("late-question-answered");
    await replied(fallback.key, "I'll keep the old cache for a week.");
    const cache = { id: `task-${lit(fallback.key)}` };
    await steps("late-question-default", [
      tap({ id: "back", text: "Back to Pip's tasks" }),
      waitFor(task, 60_000),
      notSee({ ...task, text: lit(`${needs.title}, needs you`) + ROW_TIME }),
      waitFor(cache, 60_000),
      tap(cache),
      waitFor(openCard, 120_000),
      ...scrollToChat(
        {
          id: "late-question-line",
          text: lit("No answer in time. Pip went with A week."),
        },
        "UP",
        TRANSCRIPT_SCROLL_MS,
      ),
      see({ id: "question-option-A", text: lit("A, A week"), enabled: false }),
      notSee({ id: "question-own" }),
      toEnd,
    ]);
    await shootPostures("question-timeout");
  });

  const questionAnswers = async ({ annotate }: TestContext) => {
    await firstRun("pip", annotate);
    const { key } = await gatewayTask("pip", "Question check");
    const route = "Which route should I plan for Saturday?";
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    /** Pip asks: the card comes, and its title is brought into view. */
    const ask = (directive: string): Step[] => [
      typeInto("composer-field", directive),
      tap({ id: "send" }),
      // A loaded hosted runner can take more than three minutes to deliver the question.
      waitFor({ id: "question-card" }, 300_000),
      // Send keeps the field focused, so the keyboard stays up and lifts the card, and each later
      // scroll to it has to swipe the keyboard away first: on a hosted runner that swipe and its
      // settle took 21 s of the scroll's 30 s (#1954). A short drag at the transcript's right
      // edge, beside the card, puts it away; hideKeyboard drags from the middle of the screen,
      // which is the card's own answer field.
      { swipe: { start: "98%,35%", end: "98%,40%", duration: 800 } },
      scrollTo({ id: "question-title" }, "UP"),
      still,
      // The keyboard's own key.
      notSee({ id: "delete" }),
    ];
    try {
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("questions-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("questions-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-pip" }, 60_000),
        ...openBotTasks("pip"),
        waitFor({ id: "bot-tasks-pip" }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ]);
      // Where the composer rests with no keyboard, before the first message opens one: once the
      // keyboard is up, the composer sits on it, well above this.
      const resting = (await layout()).get("composer")?.[0];
      expect(resting).toBeDefined();

      // One question that takes one answer: shown in full, and the chat waits for you.
      await answered("questions-ask", key, [
        ...ask("#ask"),
        see({ id: "question-title", text: lit(route) }),
        see({ id: "question-dismiss", text: "Dismiss Pip's question" }),
        scrollTo(
          { id: "question-option-A", text: lit("A, Lake loop, 3 miles, mostly flat") },
          "DOWN",
        ),
        scrollTo(
          { id: "question-option-B", text: lit("B, Ridge trail, 6 miles, one steep climb") },
          "DOWN",
        ),
        scrollTo({ id: "question-option-C", text: "C, Town walk" }, "DOWN"),
        scrollTo({ id: "question-own" }, "DOWN"),
        scrollTo({ id: "running-text", text: "Waiting for you" }, "DOWN"),
      ]);
      if (await shoot()) {
        await steps("questions-pending-picture", [see({ id: "question-dismiss" }), still]);
        await shootPostures("question-pending");
      }

      // A tap answers it: the card folds to the letter and the answer, and the run goes on to its end.
      await steps("questions-answer", [
        ...scrollToChat({ id: "question-option-A" }, "UP"),
        tap({ id: "question-option-A" }),
        waitFor({ id: "question-folded", text: lit(`${route} Answered A, Lake loop.`) }, 60_000),
        notSee({ id: "question-card" }),
        waitGone({ id: "running" }, 180_000),
        scrollTo({ id: "question-folded", text: lit(`${route} Answered A, Lake loop.`) }, "UP"),
      ]);
      await shoot("question-answered");

      // Several answers: two chosen, then sent together.
      await answered("questions-multi", key, [
        ...ask("#ask-multi"),
        scrollTo({ id: "question-hint", text: lit("Choose all that apply.") }, "DOWN"),
        ...scrollToChat({ id: "question-option-A", text: "A, Rain shell" }, "DOWN"),
        tap({ id: "question-option-A" }),
        scrollTo({ id: "question-progress", text: "1 chosen" }, "DOWN"),
        ...scrollToChat({ id: "question-option-D", text: "D, Map" }, "UP"),
        tap({ id: "question-option-D" }),
        scrollTo({ id: "question-progress", text: "2 chosen" }, "DOWN"),
        ...scrollToChat({ id: "question-send", text: "Send answer" }, "DOWN"),
      ]);
      await shoot("question-multi");
      await steps("questions-multi-send", [
        tap({ id: "question-send" }),
        waitFor(
          {
            id: "question-folded",
            text: lit("What should go on the packing list? Answered A, Rain shell; D, Map."),
          },
          60_000,
        ),
        waitGone({ id: "running" }, 180_000),
      ]);

      // A typed answer goes as typed, from the keyboard's Send. While the keyboard is up, the
      // field and its round Send are above it, over the composer, which sits on the keyboard.
      await answered("questions-typed-ask", key, [
        ...ask("#ask-text"),
        ...scrollToChat({ id: "question-own" }, "DOWN"),
      ]);
      await steps("questions-typed", [typeInto("question-own", "Coast weekend")]);
      let seen = "";
      await until(
        () => `the card's field and Send above the keyboard: ${seen}`,
        async () => {
          const at = await layout();
          seen = `${whereAre(at, "question-own", "composer")} ${whereAre(at, "question-send-own", "composer")}`;
          const field = at.get("question-own")?.[0];
          const send = at.get("question-send-own")?.[0];
          const composer = at.get("composer")?.[0];
          const keyboard = composer && resting!.y2 - composer.y2 > resting!.y2 * 0.2;
          return keyboard && field && send && Math.max(field.y2, send.y2) <= composer.y1
            ? true
            : null;
        },
      );
      await shoot("question-typing");
      await steps("questions-typed-send", [
        { pressKey: "Enter" },
        waitFor(
          {
            id: "question-folded",
            text: lit("What should I call this trip? Type any name. Answered Coast weekend."),
          },
          60_000,
        ),
        waitGone({ id: "running" }, 180_000),
      ]);

      // Dismissed: no answer is sent, the card folds to Dismissed, and the run goes on.
      await answered("questions-dismiss", key, [
        ...ask("#ask"),
        ...scrollToChat({ id: "question-dismiss" }, "UP"),
        tap({ id: "question-dismiss" }),
        waitFor({ id: "question-folded", text: lit(`${route} Dismissed.`) }, 60_000),
        waitGone({ id: "running" }, 180_000),
      ]);
      await shoot("question-dismissed");

      // The gateway took each answer as given.
      const history = await gatewayCall<{ messages?: unknown[] }>("chat.history", {
        sessionKey: key,
        limit: 80,
      });
      const text = JSON.stringify(history.messages ?? []);
      for (const answer of [
        "route: Lake loop",
        "packing: Rain shell, Map",
        "trip_name: Coast weekend",
      ])
        expect(text).toContain(answer);
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  };

  // The four gateway turns and their Maestro steps can take most of an hour on a hosted runner.
  it(
    "F-112 F-113 F-114 F-292 F-302 F-303: on iPhone, paired with write, a bot's question is a card with its lettered options, their grey second lines, Dismiss and Type your own answer while the chat says Waiting for you; a tap answers it and the card folds to the letter and the answer, several answers go together, a typed answer goes as typed with the field and its Send above the keyboard, and Dismiss folds the card to Dismissed",
    questionAnswers,
    60 * 60_000,
  );

  it("F-067 F-243 F-260 F-283: on iPhone, a reply opens its thread from the quote and the parent's reply count, and holding a message can reply, react, copy or add selected text to the composer", async ({
    annotate,
  }) => {
    await firstRun("marlow", annotate);
    const { key } = await gatewayTask("marlow", "Held message check");
    const answer = "The disk is 61% full, and the backups ran at noon.";
    const reply = "Which backups?";
    // A code block scrolls sideways in its bubble, and its content takes the hold.
    const code = "df -h /";
    type Row = {
      role?: string;
      content?: unknown;
      __openclaw?: { id?: string; replyToId?: string };
    };
    const history = async () =>
      (await gatewayCall<{ messages?: Row[] }>("chat.history", { sessionKey: key, limit: 40 }))
        .messages ?? [];
    // The gateway's reactions in the task, by the id of the message each is on.
    const reactions = async () =>
      (
        await gatewayCall<{
          reactions?: Record<string, Array<{ emoji: string; count: number }>>;
        }>("session.reactions.list", { sessionKey: key })
      ).reactions ?? {};
    // Touch and hold the bot's message: the system's sheet with what applies.
    const holdAnswer = (name: string, choice: string) =>
      steps(name, [
        // The title above it: the message itself counts as in view under the header's band.
        scrollTo({ id: "task-line" }, "UP", TRANSCRIPT_SCROLL_MS),
        still,
        { longPressOn: { text: lit(answer) } },
        waitFor("Select Text", 10_000),
        tap(choice),
      ]);
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      // Inside the try: the task is deleted whatever fails after it was made.
      await inject(key, answer);
      await inject(key, `\`\`\`\n${code}\n\`\`\``);
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("held-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("held-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ text: lit(answer) }, 60_000),
      ]);
      await steps("held-menu", [
        { longPressOn: { text: lit(answer) } },
        waitFor("Select Text", 10_000),
        see("Reply"),
        see("React"),
        see("Copy"),
        see("Cancel"),
      ]);
      await shoot("held-menu");

      // Copy: the message's text, as it was written. A placeholder, read back first, makes a
      // Copy that did nothing fail the check.
      await steps("held-menu-close", [tap("Cancel"), waitGone("Select Text", 10_000)]);
      await steps("held-code", [
        ...scrollToChat({ text: lit(code) }, "DOWN", TRANSCRIPT_SCROLL_MS),
        { longPressOn: { text: lit(code) } },
        waitFor("Select Text", 10_000),
        tap("Cancel"),
        waitGone("Select Text", 10_000),
      ]);
      setPasteboard("held-copy", "Clawtrate held message check: before Copy");
      await holdAnswer("held-copy", "Copy");
      await steps("held-copied", [waitGone("Select Text", 10_000), see({ id: "transcript" })]);
      expect(pasteboard()).toBe(answer);

      // React: a badge under the message with its count, on the gateway too, on that message's
      // row; pressed again, it goes from both.
      const answerId = await until(
        "the answer's row",
        async () =>
          (await history()).find(
            (m) => m.role === "assistant" && JSON.stringify(m).includes(answer),
          )?.__openclaw?.id,
      );
      const badge = reactionName({ emoji: "👍", count: 1, mine: true }, true);
      await holdAnswer("held-react", "React");
      await steps("held-reacted", [
        tap(".*Thumbs up"),
        waitFor({ id: "reaction", text: lit(badge) }, 30_000),
        notSee({ id: "reaction-refused" }),
      ]);
      await until("the reaction on the answer's row on the gateway", async () => {
        const listed = await reactions();
        return (
          Object.keys(listed).join() === answerId &&
          listed[answerId]?.length === 1 &&
          listed[answerId][0]!.emoji === "👍" &&
          listed[answerId][0]!.count === 1
        );
      });
      await shoot("held-reacted");
      await steps("held-unreacted", [
        tap({ id: "reaction", text: lit(badge) }),
        waitGone({ id: "reaction" }, 30_000),
      ]);
      await until(
        "the reaction gone from the gateway",
        async () => ((await reactions())[answerId] ?? []).length === 0,
      );

      // Reply: the bar names the message with Clear; sent, the reply carries the gateway's
      // reference to it, and the line above the reply names it.
      await holdAnswer("held-reply", "Reply");
      await steps("held-replying", [
        waitFor({ id: "reply-bar" }, 10_000),
        see({ id: "reply-clear" }),
      ]);
      await shoot("held-replying");
      await steps("held-replied", [
        typeInto("composer-field", reply),
        tap({ id: "send" }),
        waitGone({ id: "reply-bar" }, 30_000),
        waitFor({ id: "reply-quote" }, 60_000),
      ]);
      const answered = await until("the reply in history", async () => {
        const rows = await history();
        const target = rows.find(
          (m) => m.role === "assistant" && JSON.stringify(m).includes(answer),
        );
        const sent = rows.find((m) => m.role === "user" && JSON.stringify(m).includes(reply));
        return target?.__openclaw?.id && sent ? { target, sent } : undefined;
      });
      expect(answered.sent.__openclaw?.replyToId).toBe(answered.target.__openclaw?.id);
      await shoot("held-replied");

      await steps("held-open-thread", [
        tap({ id: "reply-quote" }),
        waitFor({ id: "thread-close" }, 10_000),
        see({ text: lit(answer) }),
        waitFor({ id: "thread-reply", text: lit(reply) }, 60_000),
        notSee({ text: lit(code) }),
      ]);
      await shoot("held-thread");
      await steps("held-thread-from-parent", [
        // Dismiss the native page sheet by its header, then open it again at the parent.
        { swipe: { start: "50%,12%", end: "50%,85%", duration: 400 } },
        waitGone({ id: "thread-close" }, 10_000),
        scrollTo({ id: "task-line" }, "UP", TRANSCRIPT_SCROLL_MS),
        still,
        tap({ id: "thread-count-link" }),
        waitFor({ id: "thread-write" }, 10_000),
        see({ text: lit(answer) }),
        see({ id: "thread-reply", text: lit(reply) }),
        tap({ id: "thread-write" }),
        waitFor({ id: "reply-clear" }, 10_000),
        see({ text: `Replying to Marlow: ${lit(answer)}` }),
        tap({ id: "reply-clear" }),
        waitGone({ id: "reply-bar" }, 10_000),
      ]);

      // Select Text: the text to select, and Add to Chat puts it in the composer as a quote,
      // sent as a block quote.
      await holdAnswer("held-select", "Select Text");
      await steps("held-selecting", [
        waitFor({ id: "select-text-field" }, 10_000),
        see({ id: "add-to-chat" }),
        see({ id: "select-copy" }),
      ]);
      await shoot("held-select-text");
      await steps("held-quoted", [
        tap({ id: "add-to-chat" }),
        waitGone({ id: "select-text-field" }, 10_000),
        waitFor({ id: "send" }, 10_000),
        tap({ id: "send" }),
        waitFor({ id: "sent-quote" }, 60_000),
      ]);
      await until("the quote in history", async () =>
        (await history()).some(
          (m) => m.role === "user" && JSON.stringify(m.content).includes(`> ${answer}`),
        ),
      );
      await shoot("held-quote-sent");
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it("F-670 F-671: on iPhone, a copied task link appears in chat and opens the task", async () => {
    const destination = await gatewayTask("marlow", "Backup schedule");
    const conversation = await gatewayTask("pip", "Links in chat");
    const removed = await gatewayTask("marlow", "Old router setup");
    await gatewayCall("sessions.delete", { key: removed.key, deleteTranscript: true });
    const { deviceId: gatewayId } = await gatewayCall<{ deviceId: string }>(
      "gateway.identity.get",
      {},
    );
    const expected = taskLinkMarkdown(destination, gatewayId)!;
    const gone = threadLinkMarkdown({ gateway: gatewayId, key: removed.key }, removed.title)!;
    const elsewhere = threadLinkMarkdown(
      { gateway: "f".repeat(64), key: destination.key },
      "Trip plan",
    )!;
    const reply = threadLinkMarkdown({ gateway: gatewayId, key: destination.key }, "Backups")!;
    const openChip = { id: "thread-link-open", text: lit(destination.title) };
    const sentChip = { ...openChip, childOf: { id: "turn-user" } };
    const latest = { id: "jump-to-latest" };
    const taskRow = { id: `task-${lit(destination.key)}` };
    const here = { id: "task-line", text: lit(conversation.title) };
    const goneChip = {
      id: "thread-link-gone",
      text: lit(`${removed.title}, ${THREAD_LINK_WORDS.gone}`),
    };
    const otherChip = {
      id: "thread-link-elsewhere",
      text: lit(`Trip plan, ${THREAD_LINK_WORDS.elsewhere}`),
    };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    try {
      await pairWritingPhone(front.url);
      const bot = { id: "bot-marlow" };
      const mainHref = threadLinkHref({
        gateway: gatewayId,
        key: botMainConversationKey("marlow", []),
      });
      setPasteboard("before copying the main task link", "Empty clipboard check");
      await steps("thread-link-main-copy", [
        waitFor({ id: "home" }, 120_000),
        waitFor(bot),
        { longPressOn: bot },
        waitFor("Copy link", 10_000),
        tap("Copy link"),
        waitGone("Copy link", 10_000),
      ]);
      await until("the bot's main task link is on the pasteboard", async () =>
        pasteboard().endsWith(`(${mainHref})`),
      );
      await steps("thread-link-copy-menu", [
        ...openBotTasks("marlow"),
        waitFor(taskRow),
        { longPressOn: taskRow },
        waitFor("Copy link", 10_000),
      ]);
      await shoot("thread-link-task-sheet");
      setPasteboard("before copying the task link", "Empty clipboard check");
      await steps("thread-link-copy", [tap("Copy link"), waitGone("Copy link", 10_000)]);
      await until("the task's link is on the pasteboard", async () => pasteboard() === expected);
      const field = { id: "composer-field" };
      const recipient = { id: `task-${lit(conversation.key)}` };
      await steps("thread-link-send", [
        ...backToBots(),
        waitFor({ id: "bot-pip" }),
        ...openBotTasks("pip"),
        waitFor(recipient),
        tap(recipient),
        waitFor(field),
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
        waitFor(openChip, 90_000),
        waitGone({ id: "outgoing" }, 90_000),
      ]);
      await until("the copied link was saved as message text", async () => {
        const history = await gatewayCall<{
          messages?: Array<{ role?: string; content: unknown }>;
        }>("chat.history", { sessionKey: conversation.key, limit: 10 });
        return history.messages?.some(
          (message) => message.role === "user" && contentText(message.content) === expected,
        );
      });
      // Reopen from the list so the transcript is clear of the keyboard in either phone form.
      await steps("thread-link-return-to-sent-message", [
        tap({ id: "back" }),
        waitFor(recipient),
        tap(recipient),
        { runFlow: { when: { notVisible: sentChip }, commands: [scrollTo(sentChip, "UP")] } },
        waitFor(sentChip),
      ]);
      await shoot("thread-link-sent");
      await inject(conversation.key, `${reply}\n\n${gone}\n\n${elsewhere}`);
      await steps("thread-link-reply", [
        { runFlow: { when: { visible: latest }, commands: [tap(latest), waitGone(latest)] } },
        waitFor(goneChip),
        see(otherChip),
        tap(goneChip),
        tap(otherChip),
        see(here),
      ]);
      await shoot("thread-link-reply");
      await steps("thread-link-open", [
        { runFlow: { when: { notVisible: sentChip }, commands: [scrollTo(sentChip, "UP")] } },
        tap(sentChip),
        waitFor({ id: "task-line", text: lit(destination.title) }),
      ]);
    } finally {
      await front.close();
      await Promise.all(
        [destination, conversation].map(({ key }) =>
          gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {}),
        ),
      );
    }
  });

  it("F-022 F-056 F-277 F-278: on iPhone, paired with write, touching and holding a task offers Rename, Mark as unread, Archive and Delete; a rename shows in the list and on the gateway, Mark as unread marks it there, Archive moves it into the bot's Archived group and Restore brings it back, and Delete asks first in the desktop's words and removes it", async () => {
    const { key, title } = await gatewayTask("marlow", "Task actions check");
    const renamed = `${title} renamed`;
    type Session = { sessionId?: string; label?: string; unread?: boolean; archived?: boolean };
    // The gateway's row for the task, or null only when it answers that it has none: a read that
    // fails fails the check, and is never taken for a task gone or restored.
    const described = async (): Promise<Session | null> => {
      const answer = await gatewayCall<{ session?: Session | null }>("sessions.describe", { key });
      if (answer.session === null) return null;
      if (!answer.session) throw new Error(`sessions.describe answered no row for ${key}`);
      return answer.session;
    };
    // Read inside the clean-up below, so a read that fails still removes the task.
    let sessionId: string | undefined;
    // The same session, there and not archived.
    const listedAgain = async () => {
      const found = await described();
      return found !== null && found.sessionId === sessionId && found.archived !== true;
    };
    let deleted = false;
    let failed = false;
    const row = { id: `task-${lit(key)}` };
    // Touch and hold the task's row: the system's sheet with what applies.
    const holdTask = (name: string, choice: string) =>
      steps(name, [{ longPressOn: row }, waitFor("Mark as (un)?read", 10_000), tap(choice)]);
    let front: Awaited<ReturnType<typeof protectedFront>> | null = null;
    try {
      sessionId = (await described())?.sessionId;
      if (!sessionId) throw new Error(`The gateway gave no session for ${key}`);
      // Paired with write at a protected address of its own, as F-002 pairs.
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("task-actions-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await steps("task-actions-open", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "bot-marlow" }, 60_000),
        ...openBotTasks("marlow"),
        waitFor({ id: "bot-tasks-marlow" }, 20_000),
        waitFor(row, 60_000),
      ]);
      await steps("task-actions-menu", [
        { longPressOn: row },
        waitFor("Mark as unread", 10_000),
        see("Rename"),
        see("Archive"),
        see(lit("Delete…")),
        see("Cancel"),
      ]);
      await shoot("task-actions-menu");
      await steps("task-actions-menu-close", [tap("Cancel"), waitGone("Mark as unread", 10_000)]);

      // Rename: the title in a field; saved, the list and the gateway have the new name.
      await holdTask("task-actions-rename", "Rename");
      await steps("task-actions-renaming", [
        waitFor({ id: "rename-field" }, 10_000),
        see({ id: "rename-save" }),
        see({ id: "rename-cancel" }),
        typeInto("rename-field", renamed),
      ]);
      await shoot("task-actions-rename");
      await steps("task-actions-renamed", [
        tap({ id: "rename-save" }),
        waitGone({ id: "rename-field" }, 10_000),
        waitFor({ id: `task-title-${lit(key)}`, text: lit(renamed) }, 30_000),
      ]);
      await until(
        "the new name on the gateway",
        async () => (await described())?.label === renamed,
      );

      // Mark as unread: the gateway has it unread, and the sheet then offers Mark as read.
      await holdTask("task-actions-unread", "Mark as unread");
      await until(
        "the task unread on the gateway",
        async () => (await described())?.unread === true,
      );
      await steps("task-actions-read-offered", [
        { longPressOn: row },
        waitFor("Mark as read", 10_000),
        tap("Cancel"),
        waitGone("Mark as read", 10_000),
      ]);

      // Archive: the task leaves the list for the bot's Archived group; Restore brings it back.
      await holdTask("task-actions-archive", "Archive");
      await steps("task-actions-archived", [
        waitGone(row, 30_000),
        scrollTo({ id: "archived-toggle" }, "DOWN"),
        still,
        tap({ id: "archived-toggle" }),
        waitFor({ id: `archived-task-${lit(key)}` }, 30_000),
      ]);
      await until(
        "the task archived on the gateway",
        async () => (await described())?.archived === true,
      );
      await shoot("task-actions-archived");
      await steps("task-actions-restore", [
        tap({ id: `archived-task-${lit(key)}` }),
        waitFor("Restore", 10_000),
        tap("Restore"),
        waitGone({ id: `archived-task-${lit(key)}` }, 30_000),
        scrollTo(row, "UP"),
      ]);
      await until("the same task restored on the gateway", listedAgain);

      // Delete: asked first, in the desktop's words; Cancel keeps it, Delete removes it.
      await holdTask("task-actions-delete", lit("Delete…"));
      await steps("task-actions-delete-asked", [
        waitFor(lit(`Delete “${renamed}”?`), 10_000),
        see(".*It can't be undone.*"),
      ]);
      await shoot("task-actions-delete");
      await steps("task-actions-delete-cancel", [tap("Cancel"), see(row)]);
      // Cancel kept it: the same session, still there.
      expect(await listedAgain()).toBe(true);
      await holdTask("task-actions-delete-again", lit("Delete…"));
      await steps("task-actions-deleted", [
        waitFor(lit(`Delete “${renamed}”?`), 10_000),
        tap("Delete"),
        waitGone(row, 30_000),
      ]);
      await until(
        "the gateway's answer that the task is gone",
        async () => (await described()) === null,
      );
      deleted = true;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await front?.close();
      // A task the check didn't delete is removed, and a removal that fails shows: it fails a
      // check that passed, and is logged after the error of one that didn't.
      if (!deleted)
        await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(
          (cleanup: unknown) => {
            if (!failed) throw cleanup;
            console.error(`Couldn't remove the check's task ${key}:`, cleanup);
          },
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

  it("F-058: on iPhone, two tasks of the same bot run together and each receives its own reply", async ({
    annotate,
  }) => {
    await firstRun("marlow", annotate);
    const makeTask = async (label: string, message: string, reply: string) => {
      const { key, title } = await gatewayTask("marlow", label);
      onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
      return { key, title, row: { id: `task-${lit(key)}` }, message, reply };
    };
    const trail = await makeTask(
      "Trail notes",
      "Please reply in plain text about the trail.",
      "Here is a plain reply, streamed in small pieces with no reasoning first.",
    );
    const picnic = await makeTask(
      "Picnic plan",
      "Reply with a note on the picnic plan.",
      "Happy to help. The plan looks sound; I would leave half an hour earlier.",
    );
    const tasks = [trail, picnic];
    const reader = await operator("Clawtrate parallel tasks reader", ["operator.read"]);
    onTestFinished(() => reader.close());
    expect(reader.grantedScopes).toEqual(["operator.read"]);

    const sends: { key: unknown; message: unknown; runId: unknown }[] = [];
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (frame.method === "chat.send") {
          const p = frame.params;
          sends.push({ key: p?.sessionKey, message: p?.message, runId: p?.idempotencyKey });
        }
        return null;
      },
    });
    onTestFinished(() => front.close());
    const phone = await pairWritingPhone(front.url);
    expect(phone.scopes).toContain("operator.write");
    await steps("parallel-open", [
      waitFor({ id: "bot-marlow" }, 120_000),
      ...openBotTasks("marlow"),
      waitFor(trail.row),
      tap(trail.row),
      waitFor({ id: "composer-field" }),
    ]);

    const model = `http://127.0.0.1:${instancePorts(openInstance(env.instance)).providerPort}${HOLD_PATH}`;
    const hold = async (session: string, action: "hold" | "release") => {
      const response = await fetch(model, {
        method: "POST",
        body: JSON.stringify({ session, action }),
      });
      if (!response.ok)
        throw new Error(`Scripted model could not ${action} ${session}: ${response.status}`);
    };
    const history = (sessionKey: string) =>
      reader.request<{
        inFlightRun?: { runId: string };
        messages: { role: string; content: unknown; __openclaw?: { runId?: string } }[];
      }>("chat.history", { sessionKey, limit: 40 });
    const inFlight = () =>
      Promise.all(tasks.map(async ({ key }) => (await history(key)).inFlightRun?.runId));
    const send = (message: string): Step[] => [
      typeInto("composer-field", message),
      tap({ id: "send" }),
      waitFor({ id: "stop", text: "Stop Marlow" }),
    ];

    // Each model stream sends its text, then waits before its finish chunk. Both phone sends,
    // gateway runs, task rows and histories pass through unchanged.
    try {
      for (const task of tasks) await hold(task.key, "hold");
      await steps("parallel-send-trail", send(trail.message));
      const firstRunId = await until(
        "the first run before sending in the other task",
        async () => (await history(trail.key)).inFlightRun?.runId,
      );
      await steps("parallel-send-picnic", [
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        waitFor(picnic.row),
        tap(picnic.row),
        waitFor({ id: "composer-field" }),
        ...send(picnic.message),
      ]);
      const runIds = await until("both task histories to name their in-flight runs", async () => {
        const ids = await inFlight();
        return ids.every(Boolean) ? ids : null;
      });
      expect(runIds[0]).toBe(firstRunId);
      expect(runIds[0]).not.toBe(runIds[1]);
      for (const { key } of tasks) {
        await until(`the scripted stream waiting to finish in ${key}`, async () => {
          const response = await fetch(`${model}?session=${encodeURIComponent(key)}`);
          if (!response.ok) throw new Error(`Could not read the scripted hold: ${response.status}`);
          const state = (await response.json()) as { waiting: number };
          return state.waiting === 1;
        });
      }
      expect(sends).toEqual(
        tasks.map(({ key, message }, i) => ({ key, message, runId: runIds[i] })),
      );
      const since = Date.now();
      await steps("parallel-working", [
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        ...tasks.map(({ row, title }) => waitFor({ ...row, text: lit(`${title}, working, now`) })),
      ]);
      await shoot("parallel-tasks-working");
      const untilMs = Date.now();
      expect(await inFlight()).toEqual(runIds);
      expect(untilMs).toBeGreaterThan(since);
      await annotate(
        `The operator.read device saw ${trail.key} run ${runIds[0]} and ${picnic.key} run ${runIds[1]} in flight before and after ${new Date(since).toISOString()} to ${new Date(untilMs).toISOString()} (${untilMs - since} ms). Each phone chat.send matched its task and run. Both scripted streams waited before their finish chunks.`,
      );
    } finally {
      await Promise.all(tasks.map(({ key }) => hold(key, "release")));
    }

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
      const rows = await until(`the finished reply in ${task.key}`, async () => {
        const h = await history(task.key);
        if (h.inFlightRun) return null;
        const turns = h.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role, text: contentText(m.content), runId: m.__openclaw?.runId }));
        return turns.some((m) => m.role === "assistant") ? turns : null;
      });
      const runId = sends.find((send) => send.key === task.key)!.runId;
      expect(rows).toEqual([
        expect.objectContaining({ role: "user", text: task.message }),
        { role: "assistant", text: task.reply, runId },
      ]);
      await annotate(
        `Read back ${task.key}: one user row, "${task.message}", and one assistant row from run ${runId}, "${task.reply}".`,
      );
      await steps("parallel-back", [
        tap({ id: "back", text: "Back to Marlow's tasks" }),
        waitFor(task.row),
      ]);
    }
    expect(sends).toHaveLength(2);
  });

  it("F-059: on iPhone, Task details shows context use when the gateway reports both counts after a run", async ({
    annotate,
  }) => {
    await firstRun("otto", annotate);
    const { key, title } = await gatewayTask("otto", "Backup schedule");
    onTestFinished(async () => {
      await gatewayCall("sessions.delete", { key, deleteTranscript: true });
    });
    const row = async () => (await sessions()).find((session) => session.key === key);
    const heading = { id: "task-line", text: lit(title) };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    try {
      launch({ fresh: true, devGateway: front.url });
      await steps("context-connect", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the iPhone's pairing request", async () =>
        (await devices()).pending.find((device) => device.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      const empty = await row();
      expect(empty).toBeDefined();
      expect(empty?.totalTokens).toBeUndefined();
      await steps("context-empty", [
        waitFor({ id: "bot-otto" }, 120_000),
        ...openBotTasks("otto"),
        waitFor({ id: `task-${lit(key)}` }),
        tap({ id: `task-${lit(key)}` }),
        waitFor(heading),
        notSee({ id: "task-context" }),
        notSee("Context: .*"),
        ...chatAction("Task details"),
        waitFor({ id: "task-info" }),
        notSee({ id: "task-context" }),
      ]);
      await shoot("task-context-empty");
      await steps("context-empty-back", [
        tap({ id: "back", text: "Back to chat" }),
        waitFor({ id: "chat-more" }),
      ]);

      for (const [name, message, reply] of [
        ["first", "Please reply in plain text.", "Here is a plain reply"],
        ["next", "Think before you answer.", "I thought it over first"],
      ] as const) {
        await answered(`context-${name}-reply`, key, [
          typeInto("composer-field", message),
          tap({ id: "send" }),
          waitFor({ text: `${lit(reply)}.*` }, 300_000),
        ]);
        // The reply prefix can appear while the gateway is still streaming. Verify Stop
        // disappears once the gateway says the run ended and has reported both counts.
        const words = await until("the completed task's context counts", async () => {
          const reported = await row();
          if (
            reported?.status !== "done" ||
            reported.hasActiveRun ||
            reported.totalTokens === undefined ||
            !reported.contextTokens
          )
            return null;
          const used = reported.totalTokens.toLocaleString("en-US");
          const window = reported.contextTokens.toLocaleString("en-US");
          return `${reported.totalTokensFresh === false ? "about " : ""}${used} of ${window} tokens`;
        });
        await annotate(`The gateway reported "${words}" after the ${name} run.`);
        await answered(`context-${name}-details`, key, [
          waitGone({ id: "stop" }),
          notSee({ id: "task-context" }),
          ...chatAction("Task details"),
          waitFor({ id: "task-context", text: lit(words) }),
          see({ id: "task-last-activity" }),
        ]);
        if (name === "first") await shootPostures("task-context");
        await steps(`context-${name}-back`, [
          tap({ id: "back", text: "Back to chat" }),
          waitFor({ id: "chat-more" }),
        ]);
      }
    } finally {
      await front.close();
    }
  });

  it("F-044 F-045: on iPhone, a chat's model change appears once and the next run records the chosen model", async () => {
    const { key } = await gatewayTask("otto", "Chat model");
    const model = "dev-2";
    type Config = {
      hash: string;
      config: { models: { providers: { scripted: { models: Record<string, unknown>[] } } } };
    };
    const initial = await gatewayCall<Config>("config.get", {});
    const original = initial.config.models.providers.scripted.models;
    const setModels = (baseHash: string, models: Record<string, unknown>[]) =>
      gatewayCall("config.patch", {
        baseHash,
        raw: JSON.stringify({ models: { providers: { scripted: { models } } } }),
        replacePaths: ["models.providers.scripted.models"],
      });
    let installed = false;
    let front: Awaited<ReturnType<typeof protectedFront>> | undefined;
    try {
      // This job's gateway normally has one model. The second uses the same scripted server.
      await setModels(initial.hash, [...original, { ...original[0], id: model, name: model }]);
      installed = true;
      await until("the second scripted model", async () => {
        const result = await gatewayCall<{ models: { id: string; provider: string }[] }>(
          "models.list",
          { agentId: "otto" },
        );
        return result.models.some((row) => row.provider === "scripted" && row.id === model);
      });
      front = await protectedFront(Number(new URL(env.gateway).port));
      launch({ fresh: true, devGateway: front.url });
      await steps("model-pair", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((request) => request.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      const choice = { id: "task-model-choice", text: model };
      await steps("choose-chat-model", [
        waitFor({ id: "bot-otto" }, 120_000),
        ...openBotTasks("otto"),
        waitFor({ id: `task-${lit(key)}` }),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "title-pill" }),
        ...chatAction("Task details"),
        waitFor({ id: "task-model-row" }),
        tap({ id: "task-model-row" }),
        scrollTo(choice, "DOWN"),
        still,
        tap(choice),
        waitFor({ id: "task-model-row", text: ".*scripted/dev-2.*" }),
        tap({ id: "back", text: "Back to chat" }),
        waitFor({ id: "task-model-change", text: "Model changed to scripted/dev-2" }),
      ]);
      expect((await layout()).get("task-model-change")).toHaveLength(1);
      const ask = "#read Check your instructions file.";
      await answered("run-on-chosen-model", key, [
        typeInto("composer-field", ask),
        waitFor({ id: "send" }),
        tap({ id: "send" }),
        ...scrollToChat({ id: "run-line" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "run-line" }),
        scrollTo({ id: "run-record" }, "DOWN"),
        see(".*dev-2.*(?:requested effort|effort not reported).*"),
      ]);
      await shoot("chat-model-record");
    } finally {
      await front?.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
      if (installed) {
        const current = await gatewayCall<Config>("config.get", {});
        await setModels(current.hash, original);
      }
    }
  });

  async function tapFastSwitch(id: string) {
    const boxes = (await layout()).get(id);
    expect(boxes).toHaveLength(1);
    const { x1, y1, x2, y2 } = boxes![0]!;
    return tap({ point: `${Math.round((x1 + x2) / 2)},${Math.round((y1 + y2) / 2)}` });
  }

  it("F-045: on iPhone, a task's fast mode switch writes and confirms both choices", async () => {
    const { agentId } = await gatewayCall<{ agentId: string }>("agents.create", {
      name: "Wren",
      workspace: workspaceFor("fast-mode-task"),
      model: "scripted/dev-1",
    });
    onTestFinished(() => gatewayCall("agents.delete", { agentId, deleteFiles: true }));
    const { key } = await gatewayTask(agentId, "Fast mode check");
    const session = async () =>
      (
        await gatewayCall<{
          session: {
            fastMode?: boolean;
            effectiveFastMode: boolean;
            effectiveFastModeSource: string;
          };
        }>("sessions.describe", { key })
      ).session;
    const writes: unknown[] = [];
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (frame.method === "sessions.patch") writes.push(frame.params);
        return null;
      },
    });
    onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
    onTestFinished(() => front.close());
    expect(await session()).toMatchObject({
      effectiveFastMode: false,
      effectiveFastModeSource: "default",
    });
    await pairWritingPhone(front.url);
    const toggle = { id: "task-fast-mode" };
    const line = { id: "task-fast-mode-line", text: lit(`Set for this task. ${FAST_MODE_COST}`) };
    await steps("task-fast-mode-open", [
      waitFor({ id: `bot-${agentId}` }, 120_000),
      ...openBotTasks(agentId),
      scrollTo({ id: `task-${lit(key)}` }, "DOWN", SETTINGS_SCROLL_MS),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "title-pill" }),
      ...chatAction("Task details"),
      waitFor({ id: "task-model-row" }),
      tap({ id: "task-model-row" }),
      waitFor({ id: "task-model-page" }),
      scrollTo(toggle, "DOWN", SETTINGS_SCROLL_MS),
      still,
      see({ ...toggle, checked: false }),
    ]);
    await shoot("task-fast-off");
    await steps("task-fast-mode-on", [
      waitFor({ ...toggle, enabled: true }),
      still,
      await tapFastSwitch(toggle.id),
      waitFor({ ...toggle, checked: true }),
    ]);
    await until(
      "the gateway's task setting is on",
      async () => (await session()).fastMode === true,
    );
    await steps("task-fast-mode-on-confirmed", [
      scrollTo(line, "DOWN", SETTINGS_SCROLL_MS),
      waitFor(line),
      see({ ...toggle, checked: true }),
    ]);
    expect(await session()).toMatchObject({
      fastMode: true,
      effectiveFastMode: true,
      effectiveFastModeSource: "session",
    });
    await shoot("task-fast-on");
    await steps("task-fast-mode-off", [
      waitFor({ ...toggle, enabled: true }),
      still,
      await tapFastSwitch(toggle.id),
      waitFor({ ...toggle, checked: false, enabled: true }),
      see(line),
      tap({ id: "back", text: "Back to task info" }),
      tap({ id: "back", text: "Back to chat" }),
      waitFor({ id: "task-model-change", text: "Fast mode off · from the next turn" }),
      see({ id: "task-model-change", text: "Fast mode on · from the next turn" }),
    ]);
    expect(await session()).toMatchObject({
      fastMode: false,
      effectiveFastMode: false,
      effectiveFastModeSource: "session",
    });
    expect(writes).toEqual(
      [true, false].map((fastMode) => ({
        key,
        expectedSessionId: expect.any(String),
        fastMode,
      })),
    );
  });

  it("F-043: on iPhone, a bot's fast mode shows below admin and saves both choices with admin", async () => {
    const name = "Laurel";
    const { agentId } = await gatewayCall<{ agentId: string }>("agents.create", {
      name,
      workspace: workspaceFor("profile-laurel"),
      model: "scripted/dev-1",
    });
    onTestFinished(() => gatewayCall("agents.delete", { agentId, deleteFiles: true }));
    const setting = async () =>
      (
        await gatewayCall<{
          config: { agents: { entries: Record<string, { fastModeDefault?: boolean }> } };
        }>("config.get", {})
      ).config.agents.entries[agentId]?.fastModeDefault;
    const writes: unknown[] = [];
    const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
      fromPhone(frame) {
        if (frame.method === "config.patch")
          writes.push(JSON.parse((frame.params as { raw: string }).raw));
        return null;
      },
    });
    onTestFinished(() => front.close());
    const phone = await pairWritingPhone(front.url);
    const toggle = { id: "bot-fast-mode" };
    const cost = { id: "bot-fast-mode-line", text: `.*${lit(FAST_MODE_COST)}` };
    await steps("bot-fast-mode-below-admin", [
      waitFor({ id: `bot-${agentId}` }, 120_000),
      ...tapUntilShown({ id: `bot-${agentId}` }, { id: "chat-more" }, "Open Laurel"),
      ...chatTasks(),
      tap({ id: "bot-name", text: name }),
      waitFor({ id: "bot-profile" }),
      scrollTo(toggle, "DOWN", SETTINGS_SCROLL_MS),
      still,
      see({ ...toggle, checked: false }),
      see(cost),
    ]);
    // The native switch can report the enclosing view's enabled state in Maestro.
    // Tap its exact position and check that it stays off and sends nothing.
    await steps("bot-fast-mode-disabled-tap", [
      await tapFastSwitch(toggle.id),
      still,
      see({ ...toggle, checked: false }),
    ]);
    expect(writes).toEqual([]);
    expect(await setting()).toBeUndefined();
    await shoot("bot-fast-disabled");
    await steps("bot-fast-mode-request-admin", [
      scrollTo({ id: "bot-job-access-ask" }, "UP", SETTINGS_SCROLL_MS),
      tap({ id: "bot-job-access-ask" }),
    ]);
    const admin = await until("the phone's admin request", async () =>
      (await devices()).pending.find(
        (r) => r.deviceId === phone.deviceId && r.scopes?.includes("operator.admin"),
      ),
    );
    await openclaw(["devices", "approve", admin.requestId!, "--json"]);
    await steps("bot-fast-mode-admin", [
      scrollTo({ id: "profile-edit" }, "UP", 120_000),
      scrollTo(toggle, "DOWN", SETTINGS_SCROLL_MS),
      still,
      waitFor({ ...toggle, enabled: true }),
    ]);
    await steps("bot-fast-mode-on", [
      await tapFastSwitch(toggle.id),
      waitFor({ ...toggle, checked: true, enabled: true }),
      see(cost),
    ]);
    await until("the gateway's bot setting is on", async () => (await setting()) === true);
    await shoot("bot-fast-on");
    await steps("bot-fast-mode-off", [
      await tapFastSwitch(toggle.id),
      waitFor({ ...toggle, checked: false, enabled: true }),
      see(cost),
    ]);
    await until("the gateway's bot setting is off", async () => (await setting()) === false);
    expect(writes).toEqual(
      [true, false].map((fastModeDefault) => ({
        agents: { entries: { [agentId]: { fastModeDefault } } },
      })),
    );
  });

  it("F-322 F-450: on iPhone, task info lists changed and read files, opens a workspace file with share actions, and Back restores the chat", async () => {
    const key = "agent:otto:disk-space";
    const file = { id: "task-file-row", text: "2026-transcode-cache\\.md, .*" };
    const folder = { id: "task-folder-row", text: "changes, .*" };
    await steps("task-files", [
      ...openBotTasks("otto"),
      waitFor({ id: "bot-tasks-otto" }, 20_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "title-pill" }, 60_000),
      ...chatAction("Task details"),
      waitFor({ id: "task-info-details" }),
      waitFor(file, 60_000),
      scrollTo({ text: "Read" }, "DOWN"),
      scrollTo({ id: "task-folder-row", text: "Otto's workspace, .*" }, "DOWN"),
      tap({ id: "task-folder-row", text: "Otto's workspace, .*" }),
      waitFor(folder, 60_000),
      tap(folder),
      waitFor(file, 60_000),
      tap(file),
      waitFor({ id: "task-file-text" }, 60_000),
      still,
      see("Cleared transcode cache"),
      see("Share"),
      see("Save to Files"),
      tap({ id: "back", text: "Back to changes" }),
      tap({ id: "back", text: "Back to Otto's workspace" }),
      tap({ id: "back", text: "Back to this task's files" }),
      tap({ id: "back", text: "Back to chat" }),
      see({ id: "transcript" }),
      tap({ id: "back", text: "Back to Otto's tasks" }),
      ...backToBots(),
      waitFor({ id: "home" }),
    ]);
  });

  it(
    "F-660 F-661: on iPhone, Task Details signs in to the gateway computer, watches it and gives back control",
    {
      tags: ["host-desktop"],
    },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "clawtrate-ios-desktop-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const record = join(dir, "input.jsonl");
      appendFileSync(record, "");
      const inputs = () =>
        readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as DesktopInput);
      const { gatewayPort } = instancePorts(openInstance(env.instance));
      const port = gatewayPort + DESKTOP_PORT_OFFSET;
      const admin = await operator("Clawtrate computer check", ["operator.admin"]);
      onTestFinished(() => admin.close());
      let upgradeId: string | undefined;
      const writes: unknown[] = [];
      let observes = 0;
      const front = await protectedFront(gatewayPort, undefined, undefined, {
        fromPhone(frame) {
          if (frame.method === "config.patch")
            writes.push(JSON.parse((frame.params as { raw: string }).raw));
          if (frame.method === "desktop.observe") observes++;
          if (frame.method === "device.scopes.waitUpgrade")
            upgradeId = (frame.params as { requestId: string }).requestId;
          return null;
        },
      });
      onTestFinished(() => front.close());
      // The password server takes the instance's reserved port. The account server gets its own.
      let closeDesktop: (() => Promise<void>) | undefined;
      onTestFinished(() => closeDesktop?.());
      if (canUnfold && duoTouchTool) onTestFinished(stopDuoTouch);

      const state = (text: string) => ({ id: "phone-computer-state", text: lit(text) });
      // The row reads the name this check gives the gateway, then its state.
      const gatewayName = "Studio gateway";
      const row = (text: string) => ({
        id: "phone-computer-open",
        text: lit(`${gatewayName}, ${text}`),
      });
      const watching = { id: "phone-computer-watching", selected: true };
      const control = { id: "phone-computer-control" };
      const controlling = { ...control, selected: true, enabled: true };
      const back = { id: "phone-computer-back" };
      const password = { id: "phone-computer-password" };
      const name = { id: "phone-computer-name" };
      const notNow = { id: "phone-computer-not-now", text: lit(DESKTOP_WORDS.notNow) };
      const signInButton = { id: "phone-computer-sign-in", text: lit(DESKTOP_WORDS.signIn) };
      const passwordRefused = "That password wasn't accepted.";
      const refusal = { id: "phone-computer-refused", text: lit(passwordRefused) };
      const why = (passwordOnly: boolean) => ({
        id: "phone-computer-sign-in-why",
        text: lit(
          passwordOnly
            ? `${gatewayName} asks for its screen-sharing password before it shares its screen.`
            : `${gatewayName} asks for a login before it shares its screen.`,
        ),
      });
      const card = (passwordOnly: boolean) => [
        waitFor(state(DESKTOP_WORDS.needsLogin)),
        notSee({ id: "phone-computer-line" }),
        see(why(passwordOnly)),
        see({ id: "phone-computer-password-label", text: lit(DESKTOP_WORDS.password) }),
        see(notNow),
        see(signInButton),
      ];
      const signIn = { pressKey: "Enter" };
      const shootSignIn = async (screen: string, lower?: typeof signInButton) => {
        const first = process.env.CLAWTRATE_IOS_FORM === "duo" ? "-folded" : "";
        if (!(await shoot(`computer-${screen}${first}-default`))) return;
        const captureAx5 = async (suffix: string, inner = false) => {
          textSize("accessibility-extra-extra-extra-large");
          await shoot(`computer-${screen}${suffix}-ax5`);
          if (lower && (!inner || duoTouchTool)) {
            if (inner) {
              scrollDuoUntilVisible(
                lower.id === refusal.id ? passwordRefused : DESKTOP_WORDS.signIn,
                "DOWN",
              );
            } else {
              await steps(`computer-${screen}${suffix}-ax5-scroll`, [
                still,
                scrollTo(lower, "DOWN", LARGEST_TEXT_SCROLL_MS),
              ]);
            }
            await shoot(`computer-${screen}${suffix}-ax5-fields`);
          }
          textSize("large");
          if (!lower) return;
          if (inner) {
            if (duoTouchTool) scrollDuoUntilVisible(gatewayName, "UP");
          } else {
            await steps(`computer-${screen}${suffix}-default-top`, [
              still,
              scrollTo({ id: "phone-computer-card-name" }, "UP", LARGEST_TEXT_SCROLL_MS),
              waitFor(password),
            ]);
          }
        };
        try {
          await captureAx5(first);
          if (canUnfold) {
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              await shoot(`computer-${screen}-${posture}-default`);
              await captureAx5(`-${posture}`, true);
            }
          }
        } finally {
          textSize("large");
          if (canUnfold) await duoPosture("folded");
        }
      };
      const privateSteps = { discardArtifacts: true };
      const info = [...chatAction("Task details"), waitFor({ id: "task-info-details" })];
      const backToChat = [tap({ id: "back", text: "Back to chat" }), waitFor({ id: "transcript" })];
      const observerClosed = () =>
        until("the phone's desktop observer to close", async () => front.desktopObservers() === 0);
      const startDesktop = async (kind: "password" | "account", account = DESKTOP_ACCOUNT) => {
        const desktop = await serveScriptedDesktop({
          kind,
          port: kind === "password" ? port : 0,
          record,
          account,
        });
        closeDesktop = desktop.close;
        if (kind === "account") {
          // OpenClaw caches the source's authentication type. A new port tells it this is a
          // different desktop and makes it read the account fixture's authentication offer.
          const before = await admin.request<{ hash: string }>("config.get", {});
          await admin.request("config.patch", {
            raw: JSON.stringify({ desktop: { host: { port: desktop.port } } }),
            baseHash: before.hash,
          });
          await until("the gateway to apply the account desktop's port", async () => {
            const current = await admin.request<{
              appliedConfigHash: string;
              configRevisionHash: string;
              config: { desktop: { host: { port: number } } };
            }>("config.get", {});
            return (
              current.config.desktop.host.port === desktop.port &&
              current.appliedConfigHash === current.configRevisionHash
            );
          });
        }
        // Listening on TCP doesn't say the gateway completed its short RFB probe. On a busy
        // runner it can time out with UNAVAILABLE even when the fixture is serving.
        await until("the gateway to recognize the scripted desktop", async () => {
          try {
            const ticket = await admin.request<{ wsPath: string; auth: string }>(
              "desktop.observe",
              {
                source: { kind: "host" },
                control: false,
              },
            );
            await admin.request("desktop.release", { wsPath: ticket.wsPath });
            expect(kind).toBe("password");
            expect(ticket.auth).toBe("vnc-password");
            return true;
          } catch (error) {
            const refusal = error as { gatewayCode?: string; details?: { code?: string } };
            if (refusal.gatewayCode === "UNAVAILABLE") return null;
            if (kind === "account" && refusal.details?.code === "DESKTOP_CREDENTIALS_REQUIRED")
              return true;
            throw error;
          }
        });
        return desktop.close;
      };
      const retryButton = { id: "phone-computer-retry" };
      const retry = (shown: { id: string; text?: string }) =>
        tapUntilShown(retryButton, shown, "Retry gateway computer", {
          ms: 25_000,
        });
      // A loaded runner can miss the gateway's short probe or the first picture's deadline.
      const waitOrRetry = (shown: { id: string; text?: string }, word?: string) => [
        waitFor(
          word
            ? { ...state(word), text: `${lit(word)}|${lit("Can't reach it")}` }
            : { id: `${lit(shown.id)}|${lit(retryButton.id)}` },
          120_000,
        ),
        { runFlow: { when: { visible: retryButton }, commands: retry(shown) } },
        waitFor(shown, 120_000),
      ];
      // Put fixture credentials into the fields through the system pasteboard. The flow files,
      // logs and screenshots carry none of the typed values.
      const fill = async (
        label: string,
        field: { id: string },
        value: string,
        { before = [], after = [] }: { before?: Step[]; after?: Step[] } = {},
      ) => {
        setPasteboard("computer sign-in", value);
        try {
          await steps(
            label,
            [
              ...before,
              tap(field),
              still,
              { longPressOn: field },
              waitFor("Paste", 45_000),
              tap("Paste"),
              ...after,
            ],
            privateSteps,
          );
        } finally {
          setPasteboard("clear sign-in pasteboard", "");
        }
      };

      const phone = await pairWritingPhone(front.url);
      const requestAccess = {
        id: "phone-computer-access-ask",
        text: "Request admin access",
      };
      await steps("computer-access", [
        waitFor({ id: "home" }, 120_000),
        ...openSavedGateways,
        waitFor({ id: "saved-gateway-0" }),
        tap({ id: "saved-gateway-0" }),
        tap(lit("Rename gateway…")),
        typeInto("gateway-name-field", gatewayName),
        tap({ id: "gateway-name-save" }),
        tap({ id: "gateways-back" }),
        tap({ id: "gateway-details-back" }),
        tap({ id: "settings-close" }),
        waitFor({ id: "bot-otto" }, 120_000),
        ...openBotTasks("otto"),
        waitFor({ id: "bot-tasks-otto" }),
        tap({ id: `task-${lit("agent:otto:disk-space")}` }),
        waitFor({ id: "title-pill" }),
        ...info,
        waitFor(state("Admin access needed")),
        notSee({ id: "phone-computer-thumbnail" }),
        see(requestAccess),
      ]);
      await shootPostures("task-computer-admin");
      await steps("computer-ask-access", [tap(requestAccess)]);
      expect(writes).toEqual([]);
      const requestId = await until(
        "the phone waiting for approval of its desktop access",
        async () => {
          if (!upgradeId) return null;
          const { pending } = await admin.request<{ pending: Device[] }>("device.pair.list", {});
          return pending.find(
            (request) =>
              request.requestId === upgradeId &&
              request.deviceId === phone.deviceId &&
              request.scopes?.includes("operator.admin"),
          )?.requestId;
        },
      );
      await admin.request("device.pair.approve", { requestId });
      const setup = row(`${DESKTOP_WORDS.off}, Press to show this computer's screen here.`);
      await steps("computer-before-setup", [waitFor(setup, 120_000)]);
      await shootSignIn("before-setup");
      await steps("computer-first-press", [tap(setup), waitFor(state("Can't reach it"), 120_000)]);
      expect(writes).toEqual([{ desktop: { host: { enabled: true } } }]);
      const { config } = await admin.request<{
        config: { desktop: { host: { enabled: boolean; port: number } } };
      }>("config.get", {});
      expect(config.desktop.host).toMatchObject({ enabled: true, port });
      const stopPassword = await startDesktop("password");
      await steps("computer-retry", [...retry(password), ...card(true), notSee(name)]);
      await shootSignIn("password", signInButton);
      const beforeDeferring = observes;
      await steps("computer-not-now", [
        tap(notNow),
        waitFor(row(DESKTOP_WORDS.notSignedIn)),
        notSee(password),
        notSee(why(true)),
        tap(row(DESKTOP_WORDS.notSignedIn)),
        ...card(true),
      ]);
      expect(observes).toBe(beforeDeferring);
      expect(writes).toEqual([{ desktop: { host: { enabled: true } } }]);
      await fill("computer-refuses-password", password, "refused", {
        after: [signIn, ...waitOrRetry(refusal), see(password), notSee(retryButton)],
      });
      // The cover keyboard can stay up after a refusal, leaving less room than the largest
      // text needs. The check above verifies the whole refusal at the default text size.
      await shootSignIn("refusal", isDuo ? undefined : refusal);
      await fill("computer-live-row", password, DESKTOP_ACCOUNT.password, {
        after: [signIn, ...waitOrRetry(row("Awake"), "Awake")],
      });
      expect(front.closeDesktopObservers()).toBe(1);
      await steps("computer-retries-kept-password", [
        waitFor(state("Can't reach it")),
        ...retry(row("Awake")),
        notSee(password),
      ]);
      expect(front.desktopObservers()).toBe(1);
      await shootPostures("computer-awake");

      const click = { tapOn: { point: "50%,45%" } };
      const before = inputs().length;
      await steps("computer-watching", [
        tap(row("Awake")),
        waitFor(watching),
        see({ ...control, enabled: true }),
        click,
      ]);
      await shoot("computer-watching");
      expect(inputs().slice(before)).toEqual([]);
      await steps("computer-control", [
        tap(control),
        waitFor(controlling),
        click,
        tap(controlling),
        { inputText: "a" },
      ]);
      await until("the desktop receiving a click and its release", async () => {
        const pointer = inputs()
          .slice(before)
          .filter((event) => event.kind === "pointer");
        const down = pointer.findIndex((event) => event.buttons === 1);
        return down >= 0 && pointer.slice(down + 1).some((event) => event.buttons === 0);
      });
      await until("the desktop receiving the key and its release", async () => {
        const events = inputs()
          .slice(before)
          .filter((event) => event.kind === "key");
        return (
          events.some((event) => event.keysym === 97 && event.down) &&
          events.some((event) => event.keysym === 97 && !event.down)
        );
      });
      const after = inputs().length;
      await steps("computer-back-to-watching", [
        tap(back),
        waitFor(row("Awake")),
        tap(row("Awake")),
        waitFor(watching),
        see({ ...control, enabled: true }),
        click,
        tap(back),
        waitFor(row("Awake")),
        ...backToChat,
      ]);
      await observerClosed();
      expect(inputs()).toHaveLength(after);

      await stopPassword();
      const account = { ...DESKTOP_ACCOUNT, password: ["remote", "desktop"].join("-") };
      await startDesktop("account", account);
      await steps("computer-account-card", [
        ...info,
        ...waitOrRetry(name),
        ...card(false),
        see({ id: "phone-computer-name-label", text: lit(desktopAccountLabel(gatewayName)) }),
      ]);
      await shootSignIn("account", signInButton);
      await fill("computer-account-name", name, account.username);
      await fill("computer-account-live", password, account.password, {
        after: [
          signIn,
          ...waitOrRetry(row("Awake"), "Awake"),
          tap(row("Awake")),
          waitFor(watching),
          tap(back),
          waitFor(row("Awake")),
          ...backToChat,
        ],
      });
      await observerClosed();
    },
  );

  it("F-423 F-090 F-429: an exposed thought opens above its iPhone reply", async ({ annotate }) => {
    const { key } = await gatewayTask("otto", "Reasoning check");
    onTestFinished(() =>
      gatewayCall("sessions.delete", { key, deleteTranscript: true }).then(() => {}),
    );
    await gatewayCall("sessions.patch", { key, reasoningLevel: "on" });
    const thinking = "This will take a while, so I will stream it slowly.";
    const line = { id: "thought-line", text: "Thought for .+" };
    const activity = { id: "run-line", text: line.text };
    const body = { id: "thought-text", text: lit(thinking) };
    const task = { id: `task-${lit(key)}` };
    let event: Record<string, unknown> | undefined;
    let reads = 0;
    let revise = false;
    let revised = false;
    const historyRequests = new Set<string>();
    // Observe what this phone actually receives, without changing the scripted frames.
    const wire = await relay(env.gateway, {
      fromPhone(frame) {
        if (frame.method === "chat.history" && frame.params?.sessionKey === key && frame.id)
          historyRequests.add(frame.id);
        return null;
      },
      fromGateway(frame) {
        if (frame.id && historyRequests.delete(frame.id) && frame.ok) {
          reads++;
          // The final reconnect alone adds a second synthetic reasoning block to this history
          // reply. Core then revises the run while the first segment keeps its id.
          if (revise && Array.isArray(frame.payload?.messages))
            for (const row of frame.payload.messages as Array<{
              content?: Array<{ type: string; thinking?: string }>;
            }>) {
              if (
                Array.isArray(row.content) &&
                row.content.some((block) => block.thinking === thinking)
              ) {
                row.content.unshift({ type: "thinking", thinking: "Check the forecast date." });
                revised = true;
              }
            }
        }
        if (frame.payload?.sessionKey === key && frame.payload.stream === "thinking") {
          const data = frame.payload.data as { text?: string } | undefined;
          if (data?.text === thinking) event = frame.payload;
        }
      },
    });
    onTestFinished(() => wire.close());
    const front = await protectedFront(Number(new URL(wire.url).port));
    onTestFinished(() => front.close());
    await pairWritingPhone(front.url);
    await steps("thought-open-task", [
      waitFor({ id: "bot-otto" }, 120_000),
      ...openBotTasks("otto"),
      waitFor(task, 60_000),
      tap(task),
      waitFor({ id: "composer-field" }, 60_000),
    ]);
    await steps("thought-send", [
      typeInto("composer-field", "#slow 1"),
      waitFor({ id: "send" }),
      tap({ id: "send" }),
      { swipe: { start: "50%,35%", end: "50%,70%", duration: 450 } },
    ]);
    const reader = await operator("Thought check", ["operator.read"]);
    onTestFinished(() => reader.close());
    const answer = await until(
      "the scripted reply in this task's gateway history",
      async () => {
        const { messages } = await reader.request<{
          messages: Array<{ role: string; content?: Array<{ type: string; text?: string }> }>;
        }>("chat.history", { sessionKey: key, limit: 10 });
        return messages.find(
          (row) =>
            row.role === "assistant" &&
            Array.isArray(row.content) &&
            row.content.some((block) => block.type === "text" && block.text?.endsWith("Done.")),
        );
      },
      360_000,
    );
    expect(answer.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "thinking", thinking })]),
    );
    await answered("thought-reply", key, [
      waitFor({ id: "turn-bot" }, 120_000),
      waitGone({ id: "running" }, 90_000),
      scrollTo(activity, "UP"),
      notSee(line),
      still,
      notSee({ id: "thought-text" }),
      notSee({ id: "thought-raw-toggle" }),
    ]);
    expect(event, "the last cumulative thinking event delivered to this phone").toBeDefined();
    const closed = await layout();
    expect(closed.get("run-line")).toHaveLength(1);
    expect(closed.get("turn-bot")).toHaveLength(1);
    expect(closed.get("run-line")![0]!.y2).toBeLessThanOrEqual(closed.get("turn-bot")![0]!.y1 + 1);
    for (const id of ["action-line", "thought-line"]) expect(closed.has(id), id).toBe(false);
    await annotate(closed.get("run-line")![0]!.text, "notice");
    await shoot("thought-closed");
    await steps("thought-open", [
      tap(activity),
      waitFor(line),
      tap(line),
      waitFor(body),
      see({ id: "thought-raw-toggle" }),
      still,
    ]);
    await shoot("thought-open");
    await steps("thought-raw", [
      tap({ id: "thought-raw-toggle" }),
      scrollTo({ text: "Reasoning event as received" }, "DOWN"),
      ...scrollToChat({ id: "action-more" }, "DOWN"),
      tap({ id: "action-more" }),
      waitFor({ id: "action-raw-block-text" }),
    ]);
    const raw = (await layout()).get("action-raw-block-text");
    expect(JSON.parse(raw!.map((part) => part.text).join("\n"))).toEqual(event);
    // A different task, then the same task after a new connection to the same gateway.
    await steps("thought-return", [
      tap({ id: "back" }),
      waitFor({ id: "bot-tasks-otto" }, 20_000),
      tap({ id: `task-${lit("agent:otto:disk-space")}` }),
      waitFor({ id: "turn-bot" }, 60_000),
      notSee(body),
      tap({ id: "back" }),
      waitFor(task),
      tap(task),
      waitFor(body, 60_000),
    ]);
    const before = reads;
    expect(front.dropPhones()).toBeGreaterThan(0);
    await until("a new connection and history read", async () => reads > before, 90_000);
    await steps("thought-reconnected", [waitFor(body, 60_000)]);
    // A long note after the reply gives the reader somewhere to scroll past it.
    await inject(
      key,
      Array.from({ length: 30 }, (_, i) => `Field observation ${i + 1}.`).join("\n\n"),
    );
    await steps("thought-scroll", [
      scrollTo({ text: lit("Field observation 30.") }, "DOWN", TRANSCRIPT_SCROLL_MS),
      still,
      notSee({ id: "thought-line" }),
      scrollTo(body, "UP", TRANSCRIPT_SCROLL_MS),
      still,
      see(body),
    ]);
    revise = true;
    expect(front.dropPhones()).toBeGreaterThan(0);
    await until("the revised reasoning reached this phone", async () => revised, 90_000);
    await steps("thought-revised", [
      ...scrollToChat({ id: "thought-line" }, "UP", TRANSCRIPT_SCROLL_MS),
      waitGone({ id: "thought-text" }),
      tap({ id: "thought-line" }),
      waitFor({ id: "thought-text", text: lit("Check the forecast date.") }),
    ]);
  });

  it("F-662: iPhone chat keeps one closed activity line per run and shows a waiting question", async () => {
    const completedTask = { id: `task-${lit(`agent:${MAIN_BOT}:show-your-work`)}` };
    const { key } = await gatewayTask("pip", "Activity question");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(async () => {
      await front.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    });
    await pairWritingPhone(front.url);

    // Let Pip's live run get to its question while the phone checks the saved scripted run.
    const sender = await operator("Activity question", [
      "operator.read",
      "operator.write",
      "operator.questions",
    ]);
    onTestFinished(() => sender.close());
    const { runId } = await sender.request<{ runId: string }>("chat.send", {
      sessionKey: key,
      message: "#read #ask #read",
      idempotencyKey: key,
    });

    const line = { id: "run-line", text: "Worked.* · 2 actions.*" };
    const reply = {
      text: lit("I listed my workspace and read my instructions. Both steps are shown above."),
    };
    await steps("activity-closed", [
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks(MAIN_BOT),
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
    await shoot("activity");
    const viewport = closed.get("transcript")?.[0];
    if (viewport && viewport.x2 - viewport.x1 === 375) {
      await steps("activity-reopen", [
        tap({ id: "back" }),
        waitFor(completedTask, 60_000),
        tap(completedTask),
        waitFor(reply, 120_000),
      ]);
      textSize("accessibility-extra-extra-extra-large");
      await steps("activity-largest-text", [
        scrollTo({ id: "task-line" }, "UP", LARGEST_TEXT_SCROLL_MS),
        scrollTo(line, "DOWN", LARGEST_TEXT_SCROLL_MS),
        still,
        see(line),
      ]);
      await shoot("activity-ax5");
      textSize("large");
      await steps("activity-normal-text", [scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS), still]);
    }
    await steps("activity-open", [tap(line), waitFor({ id: "action-line" })]);
    await shoot("activity-open");
    await steps("activity-reclose", [tap(line), waitGone({ id: "action-line" }), see(line)]);

    await sender.waitFor(
      "the question from the live activity run",
      (event) => {
        const question = event.payload as { sessionKey?: string; runId?: string } | undefined;
        return (
          event.event === "question.requested" &&
          question?.sessionKey === key &&
          question.runId === runId
        );
      },
      300_000,
    );
    await answered("activity-question", key, [
      tap({ id: "back" }),
      waitFor({ id: `bot-tasks-${MAIN_BOT}` }, 60_000),
      ...backToBots(),
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks("pip"),
      waitFor({ id: `task-${lit(key)}` }, 60_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "question-card" }, 120_000),
      scrollTo(
        { id: "question-title", text: lit("Which route should I plan for Saturday?") },
        "DOWN",
      ),
      notSee({ id: "action-line" }),
    ]);
    await shoot("activity-question");
  });

  it("F-663: iPhone chat shows a waiting approval with activity closed", async ({ annotate }) => {
    await firstRun("otto", annotate);
    const { key } = await gatewayTask("otto", "Pending approval check");
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(async () => {
      await front.close();
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    });
    await pairWritingPhone(front.url);
    await steps("approval-chat", [
      waitFor({ id: "home" }, 120_000),
      ...openBotTasks("otto"),
      waitFor({ id: `task-${lit(key)}` }, 60_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "composer-field" }, 120_000),
    ]);
    await answered("approval-pending", key, [
      typeInto("composer-field", "#approve-once"),
      still,
      ...tapUntilShown(
        { id: "send" },
        { id: "(?:outgoing-accepted|outgoing-waiting|turn-user)" },
        "Send the approval request",
      ),
      waitFor({ id: "action-line", text: ".*[Ww]aiting for approval.*" }, 180_000),
      notSee({ id: "pending-approval" }),
    ]);
    await shootPostures("approval");
  });

  it("F-091 F-093 F-293 F-429 F-430 F-431: on iPhone, an action is a card the column's width that opens where it was tapped to its readable view, with Raw a tab further, stays open after leaving the task and coming back, and touch and hold copies exactly the result it shows", async () => {
    const key = "agent:otto:disk-space";
    // The seeded task's read of Otto's own instructions, as its card's line starts.
    const read = "Read AGENTS\\.md.*";
    type Row = { role?: string; toolCallId?: string; content?: unknown };
    // What the gateway's history holds of the read's result: what the card shows and copies.
    const received = await until("the read's result in history", async () => {
      const rows =
        (await gatewayCall<{ messages?: Row[] }>("chat.history", { sessionKey: key, limit: 40 }))
          .messages ?? [];
      const row = rows.find((m) => m.role === "toolResult" && m.toolCallId === "call_otto_read_1");
      return row ? contentText(row.content) : undefined;
    });
    // Short enough that the card holds all of it, so what it copies is all of it.
    expect(received.length).toBeGreaterThan(0);
    expect(received.length).toBeLessThan(MAX_STEP_BODY_CHARS);
    const readLine = async () =>
      (await layout()).get("action-line")?.find((box) => /^Read AGENTS\.md/.test(box.text));
    await steps("action-card", [
      ...openBotTasks("otto"),
      waitFor({ id: "bot-tasks-otto" }, 20_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor({ id: "turn-bot" }, 60_000),
      // From the title at the top, so that the line comes up from below: a line under the header's
      // band counts as in view.
      scrollTo({ id: "task-line" }, "UP", TRANSCRIPT_SCROLL_MS),
      ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "DOWN", TRANSCRIPT_SCROLL_MS),
      tap({ id: "run-line", text: ".*actions?.*" }),
      scrollTo({ text: read }, "DOWN", TRANSCRIPT_SCROLL_MS),
      still,
      notSee({ id: "action-readable" }),
    ]);
    await shoot("action-closed");
    const at = await layout();
    const view = at.get("transcript")![0]!;
    const closed = (await readLine())!;
    // F-430: a card the column's width, never less than a touch target tall.
    expect(closed.y2 - closed.y1).toBeGreaterThanOrEqual(TOUCH.taskRow);
    expect(closed.x1).toBeLessThan(view.x1 + 24);
    expect(closed.x2).toBeGreaterThan(view.x2 - 24);

    // F-431: touch and hold offers Copy result, which copies exactly the result. A placeholder,
    // read back first, makes a Copy that did nothing fail the check.
    setPasteboard("action-copied", "Clawtrate action check: before Copy result");
    await steps("action-hold", [{ longPressOn: { text: read } }, waitFor("Copy result", 10_000)]);
    await shoot("action-hold");
    await steps("action-copied", [
      tap("Copy result"),
      waitGone("Copy result", 10_000),
      see({ id: "transcript" }),
    ]);
    expect(pasteboard()).toBe(received);

    // F-293: a tap opens it in place, and the line stays where it was tapped.
    await steps("action-open", [tap({ text: read })]);
    const open = (await readLine())!;
    expect(Math.abs(open.y1 - closed.y1)).toBeLessThanOrEqual(1);
    await steps("action-readable", [
      scrollTo({ id: "action-result" }, "DOWN"),
      see({ id: "action-readable" }),
    ]);
    await shoot("action-open");

    // F-093: Raw, what the gateway sent, with the call's ids.
    await steps("action-raw", [
      // From the task heading the seeded read's tabs sit in the transcript. Scrolling to Raw
      // itself can stop behind the fixed header or the iOS status bar, which scrolls to the top.
      scrollTo({ id: "task-line" }, "UP"),
      still,
      see({ id: "action-tab-readable", selected: true }),
      tap({ id: "action-tab-raw", below: { id: "task-line" }, above: { id: "read-only" } }),
      see({ id: "action-tab-raw", selected: true }),
      waitFor({ id: "action-raw" }, 10_000),
      scrollTo({ text: "call_otto_read_1" }, "DOWN"),
      see({ text: "Identifiers" }),
    ]);
    await shoot("action-raw");

    // F-429: leaving the task and coming back, it is still open, on Raw.
    await steps("action-kept", [
      tap({ id: "back" }),
      waitFor({ id: "bot-tasks-otto" }, 20_000),
      tap({ id: `task-${lit(key)}` }),
      // The open card fills the screen, with the bot's words below it.
      waitFor({ id: "action-line", text: read }, 60_000),
      scrollTo({ text: "call_otto_read_1" }, "DOWN", TRANSCRIPT_SCROLL_MS),
      see({ id: "action-raw" }),
    ]);

    await steps("action-home", [
      tap({ id: "back" }),
      waitFor({ id: "bot-tasks-otto" }, 20_000),
      ...backToBots(),
      waitFor({ id: "home" }, 20_000),
    ]);
  });

  it("F-095 F-433: on iPhone, the reply grows in its marked bubble, clears the marker when complete, and keeps interrupted text as Incomplete", async () => {
    const { key } = await gatewayTask("marlow", "Streaming reply");
    onTestFinished(() =>
      gatewayCall("sessions.delete", { key, deleteTranscript: true }).then(() => {}),
    );
    const runId = `ios-stream-${Date.now().toString(36)}`;
    // Hold delivery after the first real piece. The model can keep writing while the phone
    // reads that piece. Releasing delivers every subsequent frame in its original order.
    let first = "";
    let holding = false;
    const pending: Array<() => void> = [];
    const front = await relay(env.gateway, {
      fromGateway(frame, _method, forward) {
        if (holding) {
          pending.push(forward);
          return false;
        }
        const p = frame.payload;
        if (first || p?.runId !== runId) return;
        const data = p.data as { text?: string } | undefined;
        const message = p.message as { content?: unknown } | undefined;
        const text =
          p.stream === "assistant"
            ? data?.text
            : p.state === "delta"
              ? contentText(message?.content)
              : "";
        if (text?.trim()) {
          first = text.trim();
          holding = true;
        }
      },
    });
    onTestFinished(() => front.close());
    await pairWritingPhone(front.url);
    await steps("stream-open", [
      waitFor({ id: "bot-marlow" }, 120_000),
      ...openBotTasks("marlow"),
      waitFor({ id: `task-${lit(key)}` }),
      tap({ id: `task-${lit(key)}` }),
      waitFor(lit(CONVERSATION_WORDS.emptyTitle)),
    ]);
    const release = holdStreamCompletion(key);
    onTestFinished(release);
    await gatewayCall("chat.send", {
      sessionKey: key,
      message: "#stream 1",
      idempotencyKey: runId,
    });
    await until("the first piece of the scripted reply", async () => first, 90_000);
    expect("Here is a long answer, streamed slowly.").toContain(first);
    const marker = { id: "streaming-reply" };
    // iOS exposes the bubble and its text as siblings. The text must still be inside the
    // one visible bot bubble, both before and after the next pieces arrive.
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
      waitFor({ ...marker, text: lit(first) + ".*" }),
      notSee({ text: "Done\\." }),
      see({ id: "running" }),
    ]);
    await expectInsideReply(first);
    holding = false;
    for (const forward of pending.splice(0)) forward();
    await steps("stream-grown", [
      waitFor({ ...marker, text: "Done\\..*" }),
      see({ text: "Still writing, part 1 of 4.*part 4 of 4.*" }),
      see({ id: "running" }),
    ]);
    await expectInsideReply("Done.");
    await shoot("streaming-reply");
    release();
    await steps("stream-complete", [
      waitGone({ id: "streaming-reply" }),
      waitFor({ text: lit("Done.") }),
      notSee({ id: "incomplete" }),
      waitGone({ id: "running" }),
    ]);
    const unhold = holdStreamCompletion(key);
    onTestFinished(unhold);
    const interrupted = "Here is a plain reply, streamed in small pieces with no reasoning first.";
    await gatewayCall("chat.send", {
      sessionKey: key,
      message: "#text",
      idempotencyKey: runId + "-stop",
    });
    await steps("stream-before-stop", [waitFor({ ...marker, text: lit(interrupted) + ".*" })]);
    await gatewayCall("chat.abort", { sessionKey: key, runId: runId + "-stop" });
    await steps("stream-interrupted", [
      waitFor({ id: "incomplete", text: "Incomplete" }),
      see({ text: lit(interrupted) }),
      notSee({ id: "streaming-reply" }),
    ]);
  });

  it("F-090 F-102: on iPhone, a turn that fails ends in its card, the triangle, the bot couldn't finish it and the gateway's reason beside the run's closed activity line; Dismiss folds the card to its line, which opens it again", async () => {
    const { key } = await gatewayTask("otto", "Endings check");
    try {
      // One file read, then the model request fails (the scripted model's `#model-error`).
      await gatewayCall("chat.send", {
        sessionKey: key,
        message: "#read #model-error",
        idempotencyKey: `ios-endings-${Date.now().toString(36)}`,
      });
      await until(
        "the check's run to end",
        async () => {
          const row = (await sessions()).find((each) => each.key === key);
          return row && !row.hasActiveRun && row.status !== "running" ? row : null;
        },
        180_000,
      );
      const gatewayReason = lit("LLM request rejected: The scripted model was asked to fail.");
      const details = { id: "turn-error-details", text: gatewayReason };
      const toggle = { id: "turn-error-raw-toggle", text: "Details" };
      const latest = { id: "jump-to-latest" };
      await steps("endings-card", [
        ...openBotTasks("otto"),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        scrollTo({ id: "run-line" }, "DOWN", 120_000),
        still,
        see({ id: "turn-error-title", text: "Otto couldn't finish (this|an earlier) turn" }),
        see({ id: "turn-error-reason", text: lit("The model's provider refused the request.") }),
        notSee({ text: ".*LLM request rejected.*" }),
        notSee({ id: "turn-error-details" }),
        see({ id: "run-line", text: "Failed.* · 1 action.*" }),
        notSee({ id: "action-line" }),
      ]);
      await shootPostures("turn-error");
      await steps("endings-details", [
        tap(toggle),
        waitFor(details),
        still,
        { runFlow: { when: { visible: latest }, commands: [tap(latest), waitGone(latest)] } },
      ]);
      await shootPostures("turn-error-details");
      await steps("endings-dismiss", [
        tap(toggle),
        tap({ id: "turn-error-dismiss" }),
        waitFor({ id: "turn-error-line" }, 10_000),
        notSee({ id: "turn-error" }),
        tap({ id: "turn-error-line" }),
        waitFor({ id: "turn-error" }, 10_000),
        tap({ id: "back" }),
        waitFor({ id: `task-${lit(key)}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    } finally {
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  });

  it("F-647: on iPhone, Try again shows the message once while its reply is on the way and once in history", async () => {
    const admin = await operator("Clawtrate resend check", ["operator.admin"]);
    onTestFinished(() => admin.close());
    type Revision = { hash: string; configRevisionHash?: string; appliedConfigHash?: string };
    const config = () => admin.request<Revision>("config.get", {});
    const patch = async (value: unknown, replacePaths?: string[]) => {
      const before = await config();
      await admin.request("config.patch", {
        raw: JSON.stringify(value),
        baseHash: before.hash,
        replacePaths,
      });
      await until("the gateway to apply the configuration", async () => {
        const now = await config();
        return (
          now.configRevisionHash !== before.configRevisionHash &&
          now.appliedConfigHash === now.configRevisionHash
        );
      });
    };
    // As in e2e/not-run.spec.ts, a model bound to a missing account fails before it can run.
    const { providerPort } = instancePorts(openInstance(env.instance));
    await patch({ models: { providers: { acme: accountProviders(providerPort).acme } } });
    onTestFinished(() =>
      patch({ models: { providers: { acme: null } } }, ["models.providers.acme.models"]),
    );
    const missing = "acme/dev-1@acme:missing";
    const { agentId } = await admin.request<{ agentId: string }>("agents.create", {
      name: "Wren",
      workspace: workspaceFor("resend-wren"),
      model: missing,
    });
    onTestFinished(() =>
      admin.request("agents.delete", { agentId, deleteFiles: true }).then(() => {}),
    );
    const setModel = (primary: string) =>
      patch({ agents: { entries: { [agentId]: { model: { primary, fallbacks: [] } } } } });
    await setModel(missing);
    const { key } = await gatewayTask(agentId, "Resend check");
    onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
    // Open the recorded failure so a slow initial chat.send answer cannot change the phone's
    // view of the fixture. The phone still sends Try again and follows its reply live.
    const message = "#text";
    const { runId } = await admin.request<{ runId: string }>(
      "chat.send",
      { sessionKey: key, message, idempotencyKey: randomBytes(16).toString("hex") },
      180_000,
    );
    const raw = new RawTable();
    await until(
      "the gateway's pre-run failure in history",
      async () => {
        const { messages } = await admin.request<{ messages: unknown[] }>("chat.history", {
          sessionKey: key,
          limit: 20,
        });
        return runsFromHistory(messages, null, { raw, sessionKey: key, now: Date.now() }).some(
          (run) => run.id === runId && neverRan(run),
        );
      },
      180_000,
    );
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    await pairWritingPhone(front.url);

    // This task has just one prompt. Count both kinds of bubble in the same screen snapshot.
    const oneBubble = async () => {
      const screen = await layout();
      const bubbles = ["turn-user", "outgoing-accepted", "outgoing-waiting"].flatMap(
        (id) => screen.get(id) ?? [],
      );
      expect(bubbles).toHaveLength(1);
    };
    const prompt = { text: `${lit(message)}(?:, .*)?` };
    const failed = { id: "turn-error-title", text: lit("The gateway couldn't run this message") };
    await steps("resend-failed", [
      waitFor({ id: `bot-${agentId}` }, 120_000),
      ...openBotTasks(agentId),
      waitFor({ id: `task-${lit(key)}` }, 60_000),
      tap({ id: `task-${lit(key)}` }),
      waitFor(failed, 120_000),
      waitFor({ id: "turn-error-retry" }),
      see(prompt),
    ]);
    await oneBubble();
    await shoot("resend-before");

    await setModel("scripted/dev-1");
    const release = holdStreamCompletion(key);
    onTestFinished(release);
    const answer = "Here is a plain reply, streamed in small pieces with no reasoning first.";
    await steps("resend-going", [
      tap({ id: "turn-error-retry" }),
      waitGone(failed, 60_000),
      waitFor({ id: "stop" }, 120_000),
      see(prompt),
    ]);
    await oneBubble();
    release();
    await steps("resend-replied", [
      waitFor({ text: lit(answer) }, 120_000),
      waitGone({ id: "running" }, 60_000),
      waitGone({ id: "outgoing" }, 60_000),
      see({ id: "turn-user" }),
      see(prompt),
      notSee({ id: "turn-error" }),
    ]);
    await oneBubble();
    await shoot("resend-after");
  });

  it("F-119 F-121 F-122 F-123 F-124 F-125 F-440: on iPhone, a Messaged card opens to the exchange and collapses in place; touch and hold copies the message, and after reopening, Back from the recipient's task or its deletion returns to the open card", async ({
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
        scrollTo({ id: "task-line" }, "UP", TRANSCRIPT_SCROLL_MS),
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

  const dismissKeyboard = {
    swipe: { from: { id: "transcript" }, direction: "UP", duration: 400 },
  };

  it("F-675: try sample bots, send one message offline and return to the welcome screen", async () => {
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
      const connections = proxy.connections;
      launch({ fresh: true, devGateway: gateway, args: [`-${SAMPLE_ROW_PROOF_ARG}`, "1"] });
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
        see({ id: "leave-sample-bots", text: "Connect your gateway" }),
        see({ id: "bot-otto" }),
        see({ id: "bot-marlow" }),
        see({ id: "bot-pip" }),
        see({ id: "bot-otto", text: "Otto, .*Home server maintenance and backups, 10:27.PM" }),
        notSee(lit("No chat open")),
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
        see({ id: "bot-preview-pip", text: lit(SAMPLE_REPLY) }),
        see({ id: "bot-preview-otto", text: lit(SAMPLE_REPLY) }),
      ]);
      const homeAfter = await layout();
      expect(homeAfter.get("bot-pip")?.[0]?.y1).toBeLessThan(homeAfter.get("bot-otto")![0]!.y1);
      expect(homeAfter.get("bot-otto")?.[0]?.y1).toBeLessThan(homeAfter.get("bot-marlow")![0]!.y1);
      await take("home-after-send", true);
      await steps("sample-settings", [
        ...openSettings,
        see({ id: "gateway-details-open", text: "Sample bots" }),
        notSee({ id: "disconnect" }),
        notSee({ id: "t3-code-row" }),
      ]);
      await take("settings");
      await steps("sample-usage", [
        tap({ id: "usage-open" }),
        waitFor(lit("This gateway doesn't report usage.")),
      ]);
      launch({ devGateway: gateway });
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
      expect(proxy.connections).toBe(connections);
      expect(containerHits([sent, errandSent])).toEqual([0, 0]);
    } finally {
      textSize("large");
      if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
    }
  });

  it("F-684: iPhone first-run choices and empty panes make it clear what to do next", async () => {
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
    const alignSettingsHeader = (gateway: RegExp) => async () => {
      if (!duoTouchTool) return;
      const {
        entries: [title, close, card],
      } = await waitForDuoLabels(/^Settings$/, /^Close$/, gateway);
      expect(Math.abs(title!.frame.x - card!.frame.x)).toBeLessThanOrEqual(2);
      expect(
        Math.abs(close!.frame.x + close!.frame.width - card!.frame.x - card!.frame.width),
      ).toBeLessThanOrEqual(2);
    };
    const idleChat = /^Choose a bot or a task and its chat opens here\.$/;
    const welcome = { id: "welcome" };
    const footer = { id: "connect-foot", text: "^Clawtrate [^ ]+$" };
    try {
      launch({ fresh: true, devGateway: gateway });
      if (canUnfold) await duoPosture("folded");
      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      await open("welcome", [waitFor(welcome), see(footer), see({ id: "try-sample-bots" })]);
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
          see({ id: "settings-leave-sample-bots", text: "Connect your gateway" }),
        ],
        async (posture) => {
          await centerSettings(/^Connect your gateway$/)(posture);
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

      const front = await protectedFront(Number(new URL(env.gateway).port));
      onTestFinished(() => front.close());
      await steps("first-run-pair", [
        tap({ id: "setup-code-back" }),
        waitFor(welcome),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(front.url, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      await until("the app's pairing request", async () =>
        (await devices()).pending.find((request) => request.displayName === "Clawtrate iPhone"),
      );
      devGateway("approve");
      await open("home-idle", [waitFor({ id: "home" }, 120_000)], async () => {
        if (duoTouchTool) await waitForDuoLabels(/^No chat open$/, idleChat);
      });
      await open("search", [
        tap({ id: "search-button" }),
        waitFor({ id: "search-field" }),
        see(lit("Search bots, tasks, links and messages.")),
      ]);
      await open(
        "settings",
        [
          tap({ id: "search-cancel" }),
          ...openSettings,
          see({ id: "gateway-details-open", text: ".+, Connected" }),
          see({ id: "disconnect", text: "Disconnect" }),
          see({ id: "forget", text: "Use another gateway" }),
        ],
        async (posture) => {
          await centerSettings(/^Disconnect$/, /^Use another gateway$/)(posture);
          await alignSettingsHeader(/, Connected$/)();
        },
      );
      await open("add-gateway", [
        ...gatewayDetails,
        tap({ id: "gateways-open" }),
        waitFor({ id: "gateways" }),
        tap({ id: "add-gateway" }),
        waitFor({ id: "add-gateway-choices" }),
        see({ id: "add-gateway-back", text: "Back" }),
        see(footer),
      ]);

      const { key, title } = await gatewayTask(
        "pip",
        "Check the spare batteries and label every cable before packing the field notebook",
      );
      onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
      await inject(key, "The backup finished at noon.");
      const taskTitle = new RegExp(`^${lit(title)}`);
      await open(
        "bot-tasks",
        [
          tap({ id: "add-gateway-back" }),
          waitFor({ id: "gateways" }),
          tap({ id: "gateways-back" }),
          waitFor({ id: "home" }, 120_000),
          ...openBotTasks("pip"),
          waitFor({ id: "task-time-" + lit(key) }),
        ],
        async () => {
          if (duoTouchTool) await waitForDuoLabels(taskTitle, idleChat);
        },
      );
      await open(
        "new-task",
        [tap({ id: "new-task-button" }), waitFor({ id: "new-task" })],
        async () => {
          if (duoTouchTool) await waitForDuoLabels(taskTitle);
        },
      );
      await open("routines", [
        tap({ id: "back" }),
        waitFor({ id: "bot-tasks-pip" }),
        tap({ id: "bot-routines" }),
        waitFor({ id: "routines-screen" }),
        see(lit("No routines yet")),
        see(
          lit("A routine runs one of your bots on a schedule: a morning summary, a weekly check."),
        ),
      ]);
    } finally {
      if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
    }
  });

  it("F-685: iPhone values share a line when they fit and wrap under their names", async () => {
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

    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const waiting = await gatewayTask("pip", "Route question");
    onTestFinished(() =>
      gatewayCall("sessions.delete", { key: waiting.key, deleteTranscript: true }),
    );

    if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
    try {
      await pairWritingPhone(front.url);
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
      await steps("value-gateway-details", [
        tap({ id: "new-bot-close" }),
        waitFor({ id: "home" }),
        ...openSettings,
        ...gatewayDetails,
        waitFor({ id: "gateway-state-text", text: "Connected" }),
      ]);
      const version = { id: "gateway-version" };
      await steps("value-gateway-version", [scrollTo(version, "DOWN", SETTINGS_SCROLL_MS), still]);
      const boxes = await layout();
      const addressRow = boxes.get("gateway-address-row")![0]!;
      const label = boxes.get("gateway-address-label")![0]!;
      const value = boxes.get("gateway-address")![0]!;
      expect(value.y1).toBeLessThan(label.y2);
      expect(value.x1).toBeGreaterThan(addressRow.x1 + 16);
      expect(Math.abs(addressRow.x2 - 16 - value.x2)).toBeLessThanOrEqual(2);
      await take("settings-gateway", version, {
        check: async () => {
          const at = await layout();
          const software = at.get("gateway-version-label")![0]!;
          const reported = at.get("gateway-version")![0]!;
          expect(reported.y1).toBeGreaterThanOrEqual(software.y2 - 1);
          expect(Math.abs(reported.x1 - software.x1)).toBeLessThanOrEqual(2);
        },
      });

      const selected = { id: "saved-gateway-0", text: ".*Connected.*" };
      await steps("value-gateways", [
        scrollTo({ id: "gateways-open" }, "UP", SETTINGS_SCROLL_MS),
        tap({ id: "gateways-open" }),
        waitFor(selected),
      ]);
      await take("gateways", selected);
      await steps("value-open-tasks", [
        tap({ id: "gateways-back" }),
        waitFor({ id: "gateway-details" }),
        tap({ id: "gateway-details-back" }),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
        ...openBotTasks("pip"),
        waitFor({ id: "bot-tasks-pip" }),
      ]);
      const sender = await operator("Waiting task check", [
        "operator.read",
        "operator.write",
        "operator.questions",
      ]);
      onTestFinished(() => sender.close());
      const { runId } = await sender.request<{ runId: string }>(
        "chat.send",
        { sessionKey: waiting.key, message: "#ask-needs", idempotencyKey: waiting.key },
        180_000,
      );
      await sender.waitFor(
        "the gateway's question",
        ({ event, payload }) =>
          event === "question.requested" && (payload as { runId?: string })?.runId === runId,
        180_000,
      );
      const task = {
        id: `task-${lit(waiting.key)}`,
        text: lit(`${waiting.title}, needs you`) + ROW_TIME,
      };
      await steps("value-waiting", [waitFor(task, 120_000)]);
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
        waitFor({ id: "title-pill", text: "Pip" }),
        tap({ id: "title-pill", text: "Pip" }),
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
      const usage = { id: "usage-input" };
      const profileUsage = { id: "profile-usage" };
      await steps("value-bot-usage", [
        {
          scrollUntilVisible: {
            element: profileUsage,
            direction: "UP",
            timeout: SETTINGS_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
        ...tapUntilShown(profileUsage, { id: "usage-screen" }, "Open usage for Pip"),
        waitFor(usage, 120_000),
      ]);
      await take("usage-bot", usage);
    } finally {
      textSize("large");
      if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
    }
  });

  it("F-686: iPhone bot actions center and the Duo lists fill their pane", async () => {
    const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
    const pictures = await shoot();
    const canReadInner = canUnfold && duoTouchTool;
    if (canReadInner) onTestFinished(stopDuoTouch);
    const home = { id: "home" };
    const tasks = { id: "bot-tasks-pip" };
    const newTask = { id: "new-task-button" };
    const routines = { id: "bot-routines" };
    const front = await protectedFront(Number(new URL(env.gateway).port));
    onTestFinished(() => front.close());
    const { key, title } = await gatewayTask(
      "pip",
      "Check the spare batteries and label every cable before packing the field notebook",
    );
    onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
    await inject(key, "The spare batteries are ready.");

    const checkWide = async (row: RegExp) => {
      const { screen, entries } = await waitForDuoLabels(row, /^No chat open$/);
      const listRow = entries[0]!.frame;
      const idle = entries[1]!.frame;
      // The chat title is centered in the pane from the divider to the right edge.
      const divider = 2 * idle.x + idle.width - screen.width;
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
          if (canReadInner && posture === "wide") await checkWide(row);
        }
      } finally {
        await duoPosture("folded");
      }
    };

    if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
    try {
      await pairWritingPhone(front.url);
      await steps("lists-home", [waitFor(home, 120_000), waitFor({ id: "bot-pip" }), still]);
      await take("home-idle", /^Pip(?:,|$)/);
      await steps("lists-bot-tasks", [
        ...openBotTasks("pip"),
        waitFor(tasks),
        waitFor({ id: `task-${lit(key)}` }),
        still,
      ]);
      await take("bot-tasks", new RegExp(`^${lit(title)}`), async () => {
        const { entries } = await waitForDuoLabels(/^New task$/, /^Routines$/, /^Pip$/);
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
  });

  it("F-687: iPhone sent files keep the file name and size together", async () => {
    const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
    const pictures = await shoot();
    const picture = await gatewayTask("pip", "Sent picture");
    onTestFinished(() =>
      gatewayCall("sessions.delete", { key: picture.key, deleteTranscript: true }),
    );
    await gatewayCall("chat.send", {
      sessionKey: picture.key,
      message: "Here is the field map.",
      idempotencyKey: picture.key,
      attachments: [
        {
          type: "image",
          mimeType: "image/png",
          fileName: "field-map.png",
          content: scriptedPicture(360).toString("base64"),
        },
      ],
    });
    await until("the sent picture in history", async () => {
      const history = await gatewayCall("chat.history", { sessionKey: picture.key, limit: 10 });
      return JSON.stringify(history).includes("media://inbound/field-map");
    });

    if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
    try {
      launch({ fresh: true, devGateway: gateway });
      await steps("value-picture-pair", [
        waitFor({ id: "welcome" }),
        tap({ id: "connect-a-gateway" }),
        ...typeAddress(gateway, env.token),
        waitFor({ id: "pairing" }, 90_000),
      ]);
      devGateway("approve");
      const pictureRow = {
        id: "sent-picture",
        text: `${lit("field-map.png")}, [\\d.]+ (?:B|KB|MB)\\. ${lit(SENT_PICTURE_LINES["cannot-load"])}`,
      };
      await steps("value-blocked-picture", [
        waitFor({ id: "home" }, 120_000),
        ...openBotTasks("pip"),
        ...tapUntilShown(
          { id: `task-${lit(picture.key)}` },
          { id: "transcript" },
          "Open the sent picture task",
        ),
        ...scrollToChat(pictureRow, "DOWN", TRANSCRIPT_SCROLL_MS),
      ]);
      if (!pictures) return;
      await shoot(`chat-picture-blocked-${duo ? "folded" : "iphone"}`, "dark");
      if (canUnfold) {
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(900);
            await shoot(`chat-picture-blocked-${posture}`, "dark");
          }
        } finally {
          await duoPosture("folded");
        }
      }
      if (!duo) {
        textSize("accessibility-extra-extra-extra-large");
        const latest = { id: "jump-to-latest" };
        await steps("value-picture-ax5", [
          still,
          { runFlow: { when: { visible: latest }, commands: [tap(latest), still] } },
          ...scrollToChat(pictureRow, "UP", LARGEST_TEXT_SCROLL_MS),
        ]);
        // The name and size sit at the top of the attachment, above its explanation.
        // Bring that top below the pinned chat header before taking the picture.
        await until(
          "the sent file row below the chat header",
          async () => {
            const boxes = await layout();
            const card = boxes.get(pictureRow.id)?.[0];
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
            await steps("value-picture-ax5-row", [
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
          LARGEST_TEXT_SCROLL_MS,
        );
        await shoot("chat-picture-blocked-iphone-ax5", "dark");
      }
    } finally {
      if (pictures && !duo) textSize("large");
      if (pictures) simctlOnce(["ui", env.device, "appearance", "light"]);
    }
  });

  it(
    "F-678: iPhone frames center search and keep scroll bodies clear of the status items",
    // Every framed screen in turn, and on the Duo each posture, share this deadline.
    { timeout: 90 * 60_000 },
    async () => {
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
      const roster = [
        "Aster",
        "Birch",
        "Clover",
        "Dahlia",
        "Elm",
        "Fern",
        "Gorse",
        "Hazel",
        "Ivy",
        "Linden",
        "Maple",
        "Nettle",
        "Oak",
        "Rowan",
      ].map((name) => ({
        id: `frame-${name.toLowerCase()}`,
        name,
        identity: { name },
      }));
      const note = "memory/field-notes-for-the-december-equipment-check.md";
      const passage =
        "Before leaving the workshop, check the spare batteries, label the charger, and pack the field notebook with the equipment.";
      const content = Array.from({ length: 24 }, (_, i) => `${i + 1}. ${passage}`).join("\n\n");
      const file = { path: note, hash: createHash("sha256").update(content).digest("hex") };
      const proofGateway = await relay(env.gateway, {
        fromPhone: (frame) => {
          if (!frame.id || frame.params?.agentId !== "pip") return null;
          if (frame.method === "clawtrate-memory.list")
            return { type: "res", id: frame.id, ok: true, payload: { files: [file] } };
          if (frame.method === "clawtrate-memory.read" && frame.params.path === note)
            return {
              type: "res",
              id: frame.id,
              ok: true,
              payload: { ...file, agentId: "pip", content },
            };
          return null;
        },
        fromGateway: (frame, method) => {
          if (method === "agents.list" && Array.isArray(frame.payload?.agents))
            frame.payload.agents.push(...roster);
        },
      });
      onTestFinished(() => proofGateway.close());
      try {
        launch({ fresh: true, devGateway: gateway });
        const welcome = { id: "welcome" };
        await steps("frame-welcome", [waitFor(welcome)]);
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
        await open("address", [
          tap({ id: "setup-code-back" }),
          waitFor(welcome),
          tap({ id: "connect-a-gateway" }),
          waitFor({ id: "address-field" }),
        ]);
        const front = await protectedFront(Number(new URL(proofGateway.url).port));
        onTestFinished(() => front.close());
        await open("pairing", [
          ...typeAddress(front.url, env.token),
          waitFor({ id: "pairing" }, 90_000),
        ]);
        await until("the app's pairing request", async () =>
          (await devices()).pending.find((r) => r.displayName === "Clawtrate iPhone"),
        );
        devGateway("approve");
        await steps("frame-search", [
          waitFor({ id: "home" }, 120_000),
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
        for (const box of [body!, row!])
          expect(Math.abs(box.x1 + box.x2 - shape.width)).toBeLessThanOrEqual(2);
        const rail = shape.bar === "none" ? 0 : shape.safe[shape.bar];
        if (rail > 0) {
          expect(row!.x1).toBeGreaterThanOrEqual(rail - 2);
          expect(body!.x1).toBeLessThan(row!.x1);
        }
        await take("search");

        const { key } = await gatewayTask("pip", "Screen frame check");
        const answer = "The backup finished at noon.";
        await inject(key, [answer, ...Array(4).fill(passage)].join("\n\n"));
        const task = { id: `task-${lit(key)}` };
        onTestFinished(() => gatewayCall("sessions.delete", { key, deleteTranscript: true }));
        // Also capture the other screens that use the frame when pictures were requested.
        if (pictures) {
          await open("t3-code", [
            tap({ id: "search-cancel" }),
            ...openSettings,
            scrollTo({ id: "t3-code-row" }, "DOWN", SETTINGS_SCROLL_MS),
            waitFor({ id: "t3-code-status", text: lit("T3 Code, Update needed") }),
            tap({ id: "t3-code-status" }),
            waitFor({ id: "t3-code-setup-close" }),
          ]);
          await open("gateways", [
            // Switching between the rail and native Settings modal can dismiss its child sheet.
            {
              runFlow: {
                when: { visible: { id: "t3-code-setup-close" } },
                commands: [tap({ id: "t3-code-setup-close" })],
              },
            },
            scrollTo({ id: "gateway-details-open" }, "UP", SETTINGS_SCROLL_MS),
            ...gatewayDetails,
            tap({ id: "gateways-open" }),
            waitFor({ id: "gateways" }),
          ]);
          await open("gateway-name", [
            tap({ id: "saved-gateway-0" }),
            tap(lit("Rename gateway…")),
            waitFor({ id: "gateway-name-field" }),
          ]);
          await open("add-gateway", [
            // Changing the Settings presentation can already have dismissed the name editor.
            {
              runFlow: {
                when: { visible: { id: "gateway-name-field" } },
                commands: [tap({ id: "gateway-name-cancel" })],
              },
            },
            waitFor({ id: "gateways" }),
            tap({ id: "add-gateway" }),
            waitFor({ id: "add-gateway-choices" }),
          ]);
          await steps("frame-return-home", [
            tap({ id: "add-gateway-back" }),
            waitFor({ id: "gateways" }),
            tap({ id: "gateways-back" }),
            waitFor({ id: "home" }, 120_000),
          ]);
          await open("new-bot", [tap({ id: "new-bot-open" }), waitFor({ id: "new-bot" })]);
          await steps("frame-close-new-bot", [tap({ id: "new-bot-close" })]);
        } else {
          await steps("frame-close-search", [
            tap({ id: "search-cancel" }),
            waitFor({ id: "home" }),
          ]);
        }
        await steps("frame-bot-order", [
          tap({ id: "home-sort" }),
          tap("Edit order"),
          waitFor({ id: "order-editor" }),
        ]);
        const orderTop = await viewport("order-body", "order-editor");
        const before = (await layout()).get("order-handle-pip")?.[0];
        expect(before).toBeDefined();
        expect(orderTop.x2 - before!.x2).toBeLessThanOrEqual(22);
        await take("bot-order");
        await steps("frame-scroll-order", [
          { swipe: { start: "50%,81%", end: "50%,34%", duration: 450 } },
          still,
        ]);
        const after = (await layout()).get("order-handle-pip")?.[0];
        expect(after === undefined || after.y1 < before!.y1).toBe(true);
        expect(await viewport("order-body", "order-editor")).toMatchObject({ y1: orderTop.y1 });
        await take("bot-order-scrolled");
        await open("bot-section", [
          tap("Cancel"),
          waitFor({ id: "bot-pip" }),
          { longPressOn: { id: "bot-pip" } },
          tap(lit("Move to…")),
          waitFor({ id: "section-name" }),
        ]);
        await open("bot-tasks", [
          tap("Cancel"),
          ...openBotTasks("pip"),
          waitFor({ id: "bot-tasks-pip" }),
        ]);
        await open("new-task", [tap({ id: "new-task-button" }), waitFor({ id: "new-task" })]);
        await open("bot-profile", [
          tap({ id: "back" }),
          waitFor({ id: "bot-tasks-pip" }),
          tap({ id: "bot-name" }),
          waitFor({ id: "bot-profile" }),
        ]);
        const noteRow = { text: `${lit(note)}.*` };
        await steps("frame-profile-detail", [
          scrollTo(noteRow, "DOWN"),
          tap(noteRow),
          waitFor({ id: "profile-document" }),
        ]);
        await viewport("profile-detail-body", "profile-detail", "profile-document", 16, true);
        await take("profile-detail");
        await steps("frame-profile-back", [tap({ id: "back", text: "Back to profile" })]);
        if (pictures) {
          await open("profile-usage", [
            scrollTo({ id: "profile-usage" }, "UP", SETTINGS_SCROLL_MS),
            tap({ id: "profile-usage" }),
            waitFor({ id: "usage-screen" }),
          ]);
          await open("profile-files", [
            tap({ id: "back", text: "Back to profile" }),
            scrollTo({ id: "profile-files" }, "DOWN", SETTINGS_SCROLL_MS),
            tap({ id: "profile-files" }),
            waitFor({ id: "bot-files" }),
          ]);
          await steps("frame-profile-files-back", [tap({ id: "back", text: "Back to profile" })]);
        }
        await open("routines", [
          tap({ id: "back", text: lit("Back to Pip's tasks") }),
          scrollTo({ id: "bot-routines" }, "DOWN"),
          tap({ id: "bot-routines" }),
          waitFor({ id: "routines-screen" }),
        ]);
        await open("task-rename", [
          tap({ id: "back" }),
          waitFor({ id: "bot-tasks-pip" }),
          waitFor(task),
          { longPressOn: task },
          tap("Rename"),
          waitFor({ id: "rename-field" }),
        ]);
        await steps("frame-select-text", [
          tap({ id: "rename-cancel" }),
          ...tapUntilShown(task, { id: "transcript" }, "Open the frame check task"),
          waitFor({ id: "turn-bot" }),
          { longPressOn: { id: "turn-bot" } },
          tap("Select Text"),
          waitFor({ id: "select-text-field" }),
        ]);
        await viewport("select-text", "select-text-frame", "select-text-field", 16);
        await take("select-text");
        await steps("frame-close-selection", [tap({ id: "select-text-done" })]);
        if (pictures) {
          const parentId = await until("the message to show in the thread", async () => {
            const history = await gatewayCall<{
              messages?: Array<{ role?: string; content?: unknown; __openclaw?: { id?: string } }>;
            }>("chat.history", { sessionKey: key, limit: 20 });
            return history.messages?.find(
              (row) => row.role === "assistant" && JSON.stringify(row.content)?.includes(answer),
            )?.__openclaw?.id;
          });
          await gatewayCall("chat.send", {
            sessionKey: key,
            message: "Which backup?",
            replyToId: parentId,
            idempotencyKey: `${key}-reply`,
          });
          await open("reply-thread", [
            waitFor({ id: "thread-count-link" }, 120_000),
            tap({ id: "thread-count-link" }),
            waitFor({ id: "thread-close" }),
          ]);
          await open("task-info", [
            tap({ id: "thread-close" }),
            waitFor({ id: "chat-more" }),
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }),
          ]);
          await steps("frame-close-task-info", [
            tap({ id: "back", text: "Back to chat" }),
            waitFor({ id: "chat-more" }),
          ]);
        }
        const long = await gatewayTask("pip", "Full note check");
        onTestFinished(() =>
          gatewayCall("sessions.delete", { key: long.key, deleteTranscript: true }),
        );
        await inject(long.key, [passage, LONG_MESSAGE, "The long report ends here."].join("\n\n"));
        const longTask = { id: `task-${lit(long.key)}` };
        await steps("frame-select-whole-text", [
          tap({ id: "back" }),
          waitFor({ id: "bot-tasks-pip" }),
          waitFor(longTask),
          ...tapUntilShown(longTask, { id: "transcript" }, "Open the full note"),
          waitFor({ id: "jump-to-latest" }),
          tap({ id: "jump-to-latest" }),
          waitFor({ id: "reply-show-all" }),
          tap({ id: "reply-show-all" }),
          waitFor({ id: "select-text-field" }),
        ]);
        await viewport("select-text", "select-text-frame", "select-text-field", 16);
        await take("select-whole-text");
        await steps("frame-close-whole-selection", [tap({ id: "select-text-done" })]);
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
    "on the engine: F-646: on iPhone, the chat has a large bot face, a profile pill and a menu for its other actions",
    { tags: ["engine"] },
    async () => {
      const { otto } = await engineGarden();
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
      const chat = await layout();
      const pill = chat.get("title-pill")![0]!;
      expectFace(chat.get("chat-header")![0]!.x2, pill);
      expect(chat.get("back")![0]!.x2).toBeLessThan(pill.x1);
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
        await inBar("settings-button", "search-button");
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
    "on the engine: F-017: on iPhone, Home shows the latest interaction's preview and time beside the bot's name and avatar, and a working creature moves unless Reduce Motion is on",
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
        waitFor({ id: `bot-preview-${otto}`, text: `${lit(source!.slice(0, 20))}.*` }, 60_000),
      ]);
      await shoot("engine-home-interaction");
      const earliestClock = Date.now() - 30_000;
      const home = await layout();
      const preview = home.get(`bot-preview-${otto}`)![0]!;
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
      expect(Math.abs(home.get(`bot-${otto}`)![0]!.x2 - stamp.x2 - 10)).toBeLessThanOrEqual(2);

      // Map points inside the shared scene to the Home row's avatar.
      const side = TOUCH.avatarRow;
      const avatarBounds = (positions: Awaited<ReturnType<typeof layout>>, id: string) => {
        const row = positions.get(`bot-${id}`)![0]!;
        return [row.x1 + 10, (row.y1 + row.y2 - side) / 2] as const;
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
    "on the engine: F-015 F-017 F-019: on iPhone, Home lifts no bot, not one named Clawtrate Main Bot either, and lists the bots by latest activity with their avatar, name, label, preview and time",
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
          see({ id: `bot-preview-${bot.id}`, text: lit(bot.line) }),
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
        expect(positions.get(`bot-preview-${bot.id}`)?.[0]?.text).toBe(bot.line);
      }
      await shoot("engine-home");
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
        // Opened at its start: the title is in view without scrolling.
        see({ id: "stamp", text: stampOf(askedFrom, askedTo), below: { id: "task-line" } }),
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
        see({ id: "stamp", text: stampOf(askedFrom, askedTo) }),
        // Jump to latest goes to the end, and goes.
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
    "on the engine: hidden controls: a task has no Computer row, Settings no T3 Code row or Home and chats, Usage only the limits, and the composer no skill to attach",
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
            tap({ id: `bot-${ada}` }),
            waitFor({ id: "composer-field" }, 60_000),
            typeInto("composer-field", "/"),
            notSee({ text: ".*Your skill.*" }),
            notSee({ id: "skill-line" }),
            typeInto("composer-field", "Water the beds"),
            notSee({ id: "token-chip" }),
          ]);
          await shoot(`engine-hidden-composer-${tag}`, "dark");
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
            notSee({ id: "t3-code-row" }),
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
          await steps(`engine-new-bot-job-ax5-${at}`, [{ inputText: more }]);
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
    "on the engine: F-043: fast mode on a model the agent no longer lists is refused, and the line in the switch's place says where a model is chosen",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const fern = (await engineBots(url, credential, ["Fern"]))[0]!;
      // The phone knows nothing of the model, so it offers the switch; the engine runs fast only on
      // a model its agent lists as fast.
      await engineModel(url, credential, fern, "garden-retired");
      const fast = { id: "bot-fast-mode" };
      const refused = { id: "bot-fast-mode-refused" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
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
        }
      } finally {
        textSize("large");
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
            scrollTo({ text: lit(SETUP_CODE_WORDS.hint) }, "DOWN"),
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
  /** A bot of `name` on the check's engine whose turns hold their replies, and a way to let them go on. */
  const holdingBot = async (name: string) => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const { url, credential } = engine;
    const [bot] = await engineBots(url, credential, [name], ENGINE_HOLDER);
    /** The task's status as the engine says it. */
    const status = async (key: string) =>
      (await engineTasks(url, credential, bot!, 2)).find((each) => each.key === key)?.status;
    /** Whether the engine says the bot works on the task. */
    const working = async (key: string) => (await status(key)) === "running";
    const task = async (text: string, title: string) => {
      const key = await engineTask(url, credential, bot!, text, title);
      // A check that fails leaves no held turn behind on the engine the checks share.
      // A turn that ends meanwhile has nothing left to stop.
      onTestFinished(async () => {
        if (await working(key)) await engineStop(url, credential, key).catch(() => {});
      });
      return key;
    };
    /** Each of the task's held replies goes on `times` stages, once the engine holds the reply. */
    const goOn = async (key: string, times = 1) => {
      await engineHeld(url, credential, key);
      for (let i = 0; i < times; i += 1) await engineGoOn(url, credential, bot!);
    };
    /** The engine says the task's turn finished: it runs no more, and it was not stopped or failed. */
    const finished = async (key: string) => expect(await status(key)).toBe("done");
    return { engine, bot: bot!, task, goOn, working, finished };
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
        // Text streams with no tool call: the bot is writing, not thinking.
        waitFor({ id: "jump-to-latest", text: "Writing\\. Jump to latest" }, 60_000),
        tap({ id: "jump-to-latest" }),
        waitFor({ id: "running-text", text: "Writing" }, 30_000),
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

/** From a failure on the address screen, or a step list, back to an empty form. */
function anotherGateway(): Step[] {
  return [
    {
      runFlow: {
        // On the step list it is under the error, below the foot of a short screen.
        when: { visible: { id: "setup" } },
        commands: [scrollTo({ id: "use-another" }, "DOWN"), tap({ id: "use-another" })],
      },
    },
  ];
}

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
