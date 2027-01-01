// The iOS app in the Simulator, driven by Maestro against a scripted engine
// instance of the run's own (`pnpm mobile:check`). One session with the app,
// in order: the first launch and its failures, pairing (expired, rejected,
// approved), Home, a bot's tasks, reading, a live run, a dropped connection,
// the largest text size, and Settings with the app switcher and a reinstall.
// Each title starts with the parity rows it proves on iOS.

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { connect as connectTcp, createServer as createTcpServer } from "node:net";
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
  pictureWithChoice,
  plainPreview,
  NEEDS_A_JOB,
  DRAFT_DISCARD_EMOJI,
  draftLength,
  draftLengthWords,
  splitDrafts,
  parseThreadLinkMarkdown,
  threadLinkMarkdown,
  THREAD_LINK_PREFIX,
  THREAD_LINK_WORDS,
  WHILE_OPEN,
  type AvatarChoice,
  type Task,
} from "@clawtrate/core";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";
import {
  CONNECT_WORDS,
  ENGINE_CODE_WORDS,
  ENGINE_CONNECT_WORDS,
  PRODUCT_NAME,
  SETUP_CODE_WORDS,
  SLOGAN,
} from "../src/presentation/connect-words.ts";
import { ENSEMBLE } from "../src/presentation/ensemble.ts";
import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { sentPictureAlt } from "../src/presentation/sent-files.ts";
import { BOT_FILE_WORDS } from "../src/presentation/bot-files.ts";
import {
  ATTACH_PDF_PATH,
  ATTACH_TEXT_PATH,
  reviewsDraftPdf,
} from "../../../tools/scripted-files.ts";
import { JOB_ROW, MADE_SETUP_ASK, NOT_SET_YET } from "../../../packages/ui/src/bots/setup-ask.ts";
import { conversationLine, MESSAGED_STATES } from "../../../packages/ui/src/cards/model.ts";
import { computerLabel, rowTime } from "../../../packages/ui/src/format.ts";
import { usesProfileLine } from "../../../packages/ui/src/memory/memory-groups.ts";
import { reactionName } from "../../../packages/ui/src/message-words.ts";
import { MACHINE_WORDS, SETTINGS_WORDS } from "../src/presentation/gateway-state.ts";
import { MESSAGED_WORDS } from "../src/presentation/messaged.ts";
import { panes } from "../src/presentation/panes.ts";
import { WebSocketServer } from "ws";
import { decodePng, encodePng } from "../../../tools/brand/src/png.ts";
import { beforePicture, capture, picturedSteps } from "./picture-steps.ts";
import { checkCreaturePreview } from "./creature-preview.ts";
import { ChoiceRows, dragUntil } from "./drag-reads.ts";
import { reset } from "./resets.ts";
import {
  duoEntries,
  duoPosture,
  duoTouchTool,
  foldTool,
  hasDuoLabel,
  holdDuo,
  scrollDuoUntilVisible,
  stopDuoTouch,
  swipeDuoRight,
  tapDuo,
  waitForDuoGone,
  waitForDuoLabels,
  type DuoTarget,
} from "./duo-posture.ts";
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
  backInFront,
  backWhereItWas,
  closeMenu,
  appContainer,
  containerHits,
  countAttempts,
  displays,
  env,
  frame,
  holdUntilShown,
  homeRow,
  keepFailedScreen,
  launch,
  layout,
  lookWords,
  leaving,
  lit,
  measuredWindows,
  moves,
  near,
  notSee,
  pasteboard,
  setPasteboard,
  simctlOnce,
  quit,
  reduceMotion,
  reinstall,
  retriedAtOnce,
  RETRY_AT_ONCE_MS,
  running,
  rgb,
  ROW_TIME,
  saveScreen,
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
  searchCancel,
  searchField,
  searchScope,
  backToBots,
  navBack,
  homeBar,
  chatAction,
  chatMore,
  chatTasks,
  openBotTasks,
  tapsTaken,
  tapUntilGone,
  tapUntilShown,
  textSize,
  transcriptLinkTap,
  typeInto,
  until,
  waitFor,
  watchForLogTokens,
  waitForLayout,
  waitGone,
  whereAre,
  withSetupCode,
  type LayoutBox,
  type LayoutMap,
  type ReportLine,
  type Selector,
  type Step,
} from "./harness.ts";
import { loadOrTryAgain, triedAgain } from "./load-or-try-again.ts";
import { endInView, readSheet, sheetNumbers } from "./forget-sheet.ts";
import { PROFILE_SECTION_IDS, sectionOrderProblems } from "./profile-sections.ts";
import { USAGE_PLAN } from "./usage-plan.ts";
import { MODEL_REFUSED_LINE } from "../../../packages/engine/src/turns/runner.ts";
import { cutOffLine } from "../../../packages/engine/src/remote.ts";
import { updatedByApp, UPDATE_THE_APP } from "../../../packages/engine/src/update-words.ts";
import { programNameOf } from "../../../packages/engine/src/wire/subscription-name.ts";
import { RUNS_ON_WORDS } from "../../../packages/ui/src/bots/runs-on-words.ts";
import { computersWords } from "../../../packages/ui/src/settings/computers-words.ts";
import { WORKS_ON_WORDS } from "../../../packages/ui/src/bots/works-on-words.ts";
import { DECIDES_WORDS } from "../../../packages/ui/src/bots/decides-itself.ts";
import { ASK_FIRST_LABEL } from "../../../packages/ui/src/bots/words.ts";
import {
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS,
  SIGN_IN_ACCOUNTS,
} from "../../../packages/ui/src/setup/first-run-words.ts";
import { EngineProxy } from "./engine-proxy.ts";
import {
  ENGINE_CHANGER,
  ENGINE_ASKER,
  ENGINE_COMPUTER,
  ENGINE_NEWEST,
  serveBehindEngine,
  serveFreeModelsEngine,
  serveJoinEngine,
  serveKiroEngine,
  KIRO_SIGN_IN,
  serveMachineEngine,
  serveSignedOutEngine,
  engineWithout,
  serveTwoEngines,
  TWO_ENGINES_COMPUTER,
  JOIN_COMMAND,
  ENGINE_MACHINE,
  MACHINE_SAYS,
  engineWorksOn,
  engineBotAgent,
  ENGINE_DRAFTER,
  ENGINE_DRAFT_REPLY,
  ENGINE_FILED,
  ENGINE_FILER,
  PAGE_PATH,
  engineShoppingList,
  PAGE_TITLE,
  ENGINE_LINKED,
  ENGINE_LINKER,
  ENGINE_LINK_UPDATE,
  ENGINE_LIMITED,
  ENGINE_NOTER,
  ENGINE_PONDERER,
  ENGINE_READER,
  ENGINE_LONG_ASKER,
  ENGINE_LONG_END,
  ENGINE_LONG_REPLY,
  ENGINE_REFUSER,
  ENGINE_REPLY,
  ENGINE_ROUTE,
  ENGINE_CHOOSER,
  ENGINE_KEY_ASKER,
  ENGINE_WEEK,
  ENGINE_WEEK_PLANS,
  ENGINE_TALKER,
  ENGINE_TRIP_NAME,
  ENGINE_WORKING,
  ENGINE_HAND_OVER,
  engineBotNamed,
  engineBots,
  engineBroughtOver,
  engineBotName,
  engineCommand,
  engineFile,
  engineHandedFiles,
  engineHandOver,
  engineInstruction,
  engineLateReply,
  engineLink,
  engineLinkExpiring,
  engineLearnedSkill,
  engineMadeLines,
  engineMessages,
  engineMovedLines,
  ENGINE_NEW_JOB,
  engineOwnSettingLines,
  engineRunSettingLines,
  engineQueuedRounds,
  ENGINE_ROUNDS,
  engineMessagedBot,
  ENGINE_PASSED,
  ENGINE_NAME_FROM,
  ENGINE_NEW_NAME,
  ENGINE_MADE,
  ENGINE_RENAMED,
  enginePicture,
  engineReactions,
  engineIdOf,
  engineRemoveBots,
  engineRemoveSubscription,
  engineSettled,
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
  ENGINE_PROPOSER,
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
  HELD_LONG,
  heldDone,
  engineBotSettings,
  engineBotClosedTo,
  engineBotRules,
  engineSetBotRules,
  ENGINE_RULER,
  ENGINE_RULER_TRIED,
  engineTaskPlace,
  engineTaskSettings,
  engineModel,
  engineNotes,
  engineSetPicture,
  engineStop,
  engineWorking,
  HANDED,
  OWN_SKILL,
  LEARNED_SKILL,
  SKILLS_IN_THE_WAY,
  refusedLink,
  revokeDevices,
  ENGINE_APPROVER,
  ENGINE_APPROVE_REASON,
  ENGINE_TO_APPROVE,
  ENGINE_BED,
  ENGINE_FOLDER,
  ENGINE_INSTRUCTIONS,
  ENGINE_LOOKED,
  ENGINE_LOOKER,
  ENGINE_MAIN_ONLY,
  ENGINE_MAKER,
  ENGINE_KEPT,
  ENGINE_REMEMBERED,
  ENGINE_REMEMBERER,
  ENGINE_FORGETTER,
  ENGINE_FORGOTTEN,
  ENGINE_LET_GO,
  ENGINE_CORRECTED,
  ENGINE_CORRECTOR,
  ENGINE_NOW,
  ENGINE_WAS,
  engineMemory,
  engineForgetInternship,
  ENGINE_WORK_ASKER,
  ENGINE_WORKED,
  ENGINE_WORKER,
  ENGINE_NARRATED,
  ENGINE_NARRATOR,
  ENGINE_NOTES,
  engineLeave,
  ENGINE_THINKER,
  ENGINE_THOUGHT,
  ENGINE_THOUGHT_REPLY,
  ENGINE_LATE_ASKER,
  engineQuestionOpen,
} from "./engine-fixture.ts";
import { linkOnSimulator, opensInSafari, SAFARI } from "./link-tap.ts";
import { makeHome } from "../../../packages/import/test/make-home.ts";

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

/**
 * The visible part of your bubble and of the bot's message in a chat, in screen points. The bot's
 * message has no bubble: its words go across the chat (#2874), and one line of them is shorter
 * than a bubble.
 */
function chatBubbles(at: Awaited<ReturnType<typeof layout>>) {
  const view = at.get("transcript")![0]!;
  const shown = (id: string, tall: number) => {
    const box = at.get(id)?.find((b) => Math.min(b.y2, view.y2) - Math.max(b.y1, view.y1) > tall);
    expect(box, `${id} in view`).toBeDefined();
    return { ...box!, y1: Math.max(box!.y1, view.y1), y2: Math.min(box!.y2, view.y2) };
  };
  const user = shown("turn-user", 30);
  const bot = shown("turn-bot", 12);
  const width = view.x2;
  expect(user.x2).toBeGreaterThan(width - 24);
  expect(user.x1).toBeGreaterThan(width * 0.2);
  expect(bot.x1).toBeLessThan(24);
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * How long a scroll in a chat's transcript may take (#570). What it looks for can be several
 * screens away, and on a hosted runner each look, swipe and settle takes about 16 s (#1050), so
 * `scrollTo`'s 30 s fits one swipe. 180 s fits ten, as for the largest text size. A scroll stops
 * once its target is in view, so a passing check takes no longer.
 */
const TRANSCRIPT_SCROLL_MS = 180_000;
/** A message whose words include these, as Maestro reads the bubble. */
const said = (words: string) => `(?s).*${lit(words)}.*`;

/** Maestro can see an element behind the floating header. Bring it down before pressing it. */
const scrollToChat = (selector: Selector, direction: "UP" | "DOWN", ms = 30_000): Step[] => [
  ...(direction === "DOWN" ? [scrollTo(selector, direction, ms)] : []),
  { scrollUntilVisible: { element: selector, direction: "UP", timeout: ms, centerElement: true } },
  still,
];
/** Which of `ids` Jump to latest sits on while it shows: none, by the design's rule (#5645). */
const underJump = (at: LayoutMap, ids: readonly string[]) => {
  const pill = at.get("jump-to-latest")?.[0];
  return pill
    ? ids.filter((id) =>
        (at.get(id) ?? []).some(
          (box) => box.y1 < pill.y2 && box.y2 > pill.y1 && box.x1 < pill.x2 && box.x2 > pill.x1,
        ),
      )
    : [];
};
/**
 * A swipe down that takes a page near its top to the top, where it only bounces. Scrolling up stops
 * once a row counts as in view, which it can do under the header.
 */
const pullDown: Step = { swipe: { start: "50%,35%", end: "50%,85%", duration: 400 } };
/**
 * Where the element `id` stands, from Maestro's `raw` hierarchy, and from where to where its list is
 * shown: what is around it as wide as the screen ends where that list does. Null when it isn't there.
 */
function inItsList(raw: string, id: string) {
  type Element = { attributes?: Record<string, string>; children?: Element[] };
  type Span = { top: number; bottom: number };
  let wide = 0;
  let found: { at: Span; list: Span } | null = null;
  const visit = (node: Element, list: Span) => {
    const bounds = node.attributes?.bounds?.match(/-?\d+/g)?.map(Number);
    if (bounds?.length === 4) {
      const [x1, top, x2, bottom] = bounds as [number, number, number, number];
      wide = Math.max(wide, x2 - x1);
      if (node.attributes!["resource-id"] === id) found ??= { at: { top, bottom }, list };
      // A wrapper that takes no room itself says nothing of the list.
      if (x2 - x1 >= wide && bottom > top)
        list = { top: Math.max(list.top, top), bottom: Math.min(list.bottom, bottom) };
    }
    for (const child of node.children ?? []) visit(child, list);
  };
  visit(JSON.parse(raw.slice(raw.indexOf("{"))) as Element, { top: -Infinity, bottom: Infinity });
  return found as { at: Span; list: Span } | null;
}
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

/**
 * Settings' Notifications row, brought to the middle: the list ends above the home indicator, so a
 * row at the edge counts as wholly on screen while a tap on its middle misses it.
 */
const toNotifications: Step = {
  scrollUntilVisible: {
    element: { id: "notifications" },
    direction: "DOWN",
    timeout: SETTINGS_SCROLL_MS,
    centerElement: true,
  },
};

// At the largest text size a swipe can skip the only position where a whole plan fits.
// Find part of the card, bring it to the middle, then check the full label without a read time.
function silentPlan(name: string): Step[] {
  const card = { text: `.*${lit(name)}\\. .* hasn.t shared this plan.s limits yet\\.` };
  return [
    {
      scrollUntilVisible: {
        element: card,
        direction: "DOWN",
        timeout: SETTINGS_SCROLL_MS,
        visibilityPercentage: 50,
        centerElement: true,
      },
    },
    still,
    see(card),
  ];
}

/** The welcome's line for someone with only the phone, as VoiceOver reads it, its link inside. */
const getMacLine = `${SETUP_CODE_WORDS.getMac}${SETUP_CODE_WORDS.macSite}.`;

const openSettings = [tap(homeBar.settings), waitFor({ id: "settings" }, 20_000)];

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

const started = Date.now();
const LATER_NOTE = "A later note from the check.";
const FAR_CELL = "Far corner";
const WIDE_TABLE = [
  `| ${Array.from({ length: 9 }, (_, i) => `Column ${i + 1} heading`).join(" | ")} |`,
  `| ${Array.from({ length: 9 }, () => "---").join(" | ")} |`,
  `| ${Array.from({ length: 9 }, (_, i) => (i === 8 ? "Last near" : `A long value in column ${i + 1}`)).join(" | ")} |`,
  `| ${Array.from({ length: 9 }, (_, i) => (i === 8 ? FAR_CELL : `Another long value ${i + 1}`)).join(" | ")} |`,
].join("\n");
const HIDDEN_LINK_TEXT = "the quarterly report on heating costs";
const HIDDEN_LINK = `[${HIDDEN_LINK_TEXT}](https://example.com/report)`;
/** A list of links, two to one site and one to another (#3398). */
const LINK_LIST = [
  "- [#3214](https://example.com/issues/3214)",
  "- [#3215](https://example.com/issues/3215)",
  "- [the guide](https://docs.example/guide)",
].join("\n");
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

afterAll(async () => {
  textSize("large");
  browser.closeAllConnections();
  await new Promise<void>((resolve) => browser.close(() => resolve()));
});

// Before the check's own `onTestFinished`, which removes its bots.
afterEach(async ({ task }) => {
  if (task.result?.state === "fail") await keepFailedScreen(task.name);
});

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
          see({ id: "get-mac", text: lit(getMacLine) }),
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
        const proxy = new EngineProxy(engine.url, "pair");
        onTestFinished(() => proxy.cut());
        const through = new URL(await proxy.start());
        // The joins check counts the devices it lets in: this one goes once the check ends.
        onTestFinished(async () => void (await revokeDevices(engine.url, engine.credential)));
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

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
      await reset(() => duoPosture("folded"));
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
      await picturedSteps("first-send", [
        waitFor({ id: "first-bot-name", text: "Juniper" }, 120_000),
        waitFor({ id: "composer-field" }),
        { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
        { inputText: words },
        see({ id: "composer-field", text: words }),
        see({ id: "first-bot-claude" }),
        see({ id: "first-bot-codex" }),
        capture("first-bot", "dark"),
        tap({ id: "first-bot-codex" }),
        waitFor({ id: "first-bot-plan", text: "Your ChatGPT plan" }),
        see({ id: "send", enabled: true }),
        capture("first-agent", "dark"),
        tap({ id: "first-bot-picture" }),
        waitFor({ id: "creature-shellfolk" }),
        capture("first-picture", "dark"),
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
      await picturedSteps("first-add", [
        { swipe: { start: "1%,50%", end: "80%,50%", duration: 400 } },
        waitFor({ id: "starter-scout" }),
        tap({ id: "starter-scout" }),
        scrollTo({ id: "starters-add", text: "Add 1 bot" }, "DOWN"),
        capture("first-starters", "dark"),
        tap({ id: "starters-add" }),
        waitFor(lit("Added"), 120_000),
      ]);
      await shoot("first-added", "dark");
      const scout = await engineBotNamed(url, credential, "Scout");
      expect(scout.subscription).toBe(first.subscription);
      const chat = (await engineTasks(url, credential, scout.id)).find((task) => task.isMain)!;
      expect(await engineSent(url, credential, chat.key)).toEqual([]);
    },
  );

  it(
    "on the engine: #5740: on iPhone, OpenCode's free models wait for the owner's press under the line on what they may do with chats, on a first bot, in Subscriptions and in New bot",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own, with no bots, whose only agent is OpenCode with no sign-in.
      const free = await serveFreeModelsEngine();
      onTestFinished(() => free.close());
      const open = (fresh: boolean) => {
        process.env.CLAWTRATE_IOS_ENGINE = free.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = free.credential;
        try {
          launch({ fresh, engine: true });
        } finally {
          process.env.CLAWTRATE_IOS_ENGINE = shared.url;
          process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
        }
      };
      simctlOnce(["ui", env.device, "appearance", "light"]);
      open(true);
      const line = lit(FIRST_RUN_WORDS.freeModelsLine);
      const use = (id: string) => ({ id, text: lit(FIRST_RUN_WORDS.useFreeModels) });
      await picturedSteps("free-models", [
        waitFor({ id: "first-bot-name" }, 120_000),
        { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
        waitFor(use("setup-free-models-use"), 60_000),
        see(line),
        still,
        capture("free-models-first-bot", "light"),
        ...openSettings,
        scrollTo({ id: "providers-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "providers-open" }),
        waitFor({ id: "providers" }, 20_000),
        scrollTo(use("provider-free-models-opencode:opencode-use"), "DOWN"),
        see(line),
        still,
        capture("free-models-providers", "light"),
      ]);
      // New bot is on Home's list, which a first bot isn't: one bot, on an agent not there.
      await engineBots(free.url, free.credential, ["Pip"]);
      open(false);
      const newBotUse = use("setup-free-models-use");
      await picturedSteps("free-models-new-bot", [
        waitFor({ id: "new-bot-open" }, 120_000),
        tap({ id: "new-bot-open" }),
        typeInto("new-bot-name", "Bea"),
        { pressKey: "Enter" },
        { inputText: "Keeps my reading list." },
        tap({ id: "new-bot-next" }),
        scrollTo(newBotUse, "DOWN"),
        see(line),
        still,
        capture("free-models-new-bot", "light"),
      ]);
      // Nothing chose them meanwhile; the press does, and the line and button go.
      expect(await free.freeModels()).toBe("offered");
      await steps("free-models-chosen", [
        tap(newBotUse),
        waitGone({ id: newBotUse.id }, 60_000),
        notSee(line),
      ]);
      expect(await free.freeModels("chosen")).toBe("chosen");
    },
  );

  // Search opens with the keyboard up and its field focused: text typed with no tap on the field
  // goes into it. A fresh device's first keyboard shows its tip about sliding to type, closed
  // once it has come.
  const openSearch: Step[] = [
    tap(homeBar.search),
    waitFor(searchField(), 20_000),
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

  it(
    "on the engine: #6366: Search lists unread tasks across bots and marks only the task opened",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      const names = ["Sorrel", "Marigold"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const [garden, kitchen] = await engineBots(url, credential, names);
      const reply = async (bot: string, title: string) => {
        // The usual createTask follows the chat and reads its first reply.
        const { made } = await engineCommand(url, credential, "task.create", {
          botId: bot,
          title,
          text: title,
        });
        const key = made[0]!;
        const place = () => engineTaskPlace(url, credential, bot, key);
        await until(title, async () => (await place()).status === "done", 120_000);
        return { key, place, row: { id: `search-option-task:${lit(key)}` } };
      };
      const beans = await reply(garden!, "Plant the beans");
      const done = await reply(garden!, "Order more seeds");
      const herbs = await reply(kitchen!, "Dry the herbs");
      await engineCommand(url, credential, "task.mark", { taskId: done.key, unread: false });
      await engineCommand(url, credential, "task.mark", { taskId: herbs.key, unread: true });
      expect((await beans.place()).unread).toBe(true);
      expect((await done.place()).unread).toBe(false);
      launchThrough();
      await steps("search-open-unread", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${kitchen}` }),
        ...openSearch,
      ]);
      await shootPostures("search-start");
      await steps("search-unread", [
        tap(searchScope("Unread")),
        waitFor(beans.row),
        see(herbs.row),
        notSee(done.row),
        still,
      ]);
      await shootPostures("search-unread");
      expect(link.sent.some((frame) => JSON.parse(frame).kind === "messages.search")).toBe(false);
      expect((await beans.place()).unread).toBe(true);
      expect((await herbs.place()).unread).toBe(true);
      if (canUnfold) {
        try {
          await duoPosture("wide");
          const result = { id: `search-option-task:${beans.key}` };
          await waitForDuoLabels(result);
          tapDuo(result);
          await waitForDuoLabels(/^Sorrel$/, /^Plant the beans$/);
        } finally {
          await reset(() => duoPosture("folded"), stopDuoTouch);
        }
      } else {
        await steps("search-read-one", [tap(beans.row), waitFor({ id: "transcript" }, 30_000)]);
      }
      await until("the selected task read", async () => (await beans.place()).unread === false);
      expect((await herbs.place()).unread).toBe(true);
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
    await steps("engine-search-home", [
      waitFor({ id: "home" }, 120_000),
      homeRow({ id: `bot-${marram}` }),
    ]);
    if (await shoot()) {
      const task = { id: "search-option-task:.*", text: `Task ${lit(title)},.*` };
      await steps("search-empty", openSearch);
      await shoot("search-empty");
      await steps("search-task-title", [
        tap(searchField()),
        { inputText: "full" },
        see(searchField("full")),
        waitFor(task),
      ]);
      const postures = canUnfold ? (["folded", "upright", "wide"] as const) : (["folded"] as const);
      try {
        for (const posture of postures) {
          if (canUnfold) await duoPosture(posture);
          const name = searchOnDuo ? `search-task-title-${posture}` : "search-task-title";
          if (posture === "folded") await steps(`${name}-visible`, [waitFor(task), still]);
          else await waitForDuoLabels(new RegExp(`^Task ${lit(title)},`));
          await shoot(name);
        }
      } finally {
        await reset(() => canUnfold && duoPosture("folded"));
      }
      // A long result list with the keyboard up (#2060), at its start and at its end. Dragging the
      // list puts the keyboard away, so the end is reached first and the field tapped after.
      await steps("search-long-list", [
        // The system field's clear button empties it and gives it the keyboard, folded or not.
        tap({ text: "Clear text" }),
        { inputText: "e" },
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
        tap(searchField()),
        still,
      ]);
      await shootPostures("search-keyboard-end");
      await steps("close-task-title-search", [tap(searchCancel), waitFor({ id: "home" })]);
    }
    // The person's message in the disk task, as VoiceOver reads its row.
    const message = {
      id: "search-option-message:.*",
      text: `Message in ${lit(title)}, from you to Marram, .*: ${lit(asked)}`,
    };
    const before = searches().length;
    await steps("search-find", [
      ...openSearch,
      see(searchScope("All")),
      // Typed into the field as it opened, with no tap first.
      { inputText: "transcode" },
      see(searchField("transcode")),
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
    await picturedSteps("search-open-and-back", [
      // Bots asks the engine nothing and shows no message; All shows it again.
      tap(searchScope("Bots")),
      notSee(message),
      capture("search-scope-bots"),
      tap(searchScope("All")),
      waitFor(message, 20_000),
      capture("search-results"),
      tap(message),
      waitFor({ id: "transcript" }, 30_000),
      see({ id: "title-pill", text: "Marram" }),
      // The task's own chat, which holds the message found, not the bot's main one.
      waitFor(lit(asked), 20_000),
      navBack("Search"),
      waitFor(message, 20_000),
      see(searchField("transcode")),
      tap(searchCancel),
      waitFor({ id: "home" }, 20_000),
      tap(homeBar.search),
      waitFor(searchField(), 20_000),
      still,
      notSee(searchField("transcode")),
      notSee(message),
      tap(searchCancel),
      waitFor({ id: "home" }, 20_000),
    ]);
  });

  it(
    'on the engine: F-732: on iPhone, a message found in a task with a long title keeps "You to" its bot and the time whole',
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Hyssop"]));
      const [hyssop] = await engineBots(url, credential, ["Hyssop"]);
      await engineTask(
        url,
        credential,
        hyssop!,
        "Yes, clear the transcode cache.",
        "Disk almost full in the potting shed",
      );
      if (await shoot()) {
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        onTestFinished(() => {
          simctlOnce(["ui", env.device, "appearance", "light"]);
        });
      }
      launch({ fresh: true, engine: true });
      const row = {
        id: "search-option-message:.*",
        text: "Message in Disk almost full in the potting shed, from you to Hyssop, .*",
      };
      await steps("search-long-title-sender", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `bot-${hyssop}` }, 60_000),
        tap(homeBar.search),
        waitFor(searchField(), 20_000),
        still,
        {
          runFlow: {
            when: { visible: { text: "Continue" } },
            commands: [tap({ text: "Continue" })],
          },
        },
        { inputText: "transcode" },
        waitFor(row, 30_000),
        still,
      ]);
      const boxes = await layout();
      const found = [...boxes].filter(
        ([id, [box]]) =>
          id.startsWith("search-option-message:") && box!.text.includes("from you to Hyssop"),
      );
      expect(found).toHaveLength(1);
      const [rowId, [rowBox]] = found[0]!;
      const sender = boxes.get(rowId.replace("search-option-", "search-sender-"))?.[0];
      // The title gives way: the sender and the time are drawn whole, inside the row.
      expect(sender?.text).toMatch(/· You to Hyssop · \S/);
      expect(sender!.x1).toBeGreaterThan(rowBox!.x1);
      expect(sender!.x2).toBeLessThanOrEqual(rowBox!.x2);
      const form = process.env.CLAWTRATE_IOS_FORM === "duo" ? "duo-folded" : "iphone";
      await shoot(`search-long-title-sender-${form}`, "dark");
    },
  );

  /**
   * A proxy to the check's engine, which the check cuts and restores, and the app launched on the
   * engine through it: `launch` reads the engine's address from the check's environment.
   */
  const cuttableEngine = async () => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const link = new EngineProxy(engine.url, "record");
    onTestFinished(() => link.cut());
    const url = await link.start();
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
      homeRow({ id: `bot-${bot}` }),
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
            // The inner display lists no frame for the transcript itself, so its first message stands in.
            const {
              entries: [, strip, message],
            } = await waitForDuoLabels(
              { id: "conversation-list-toggle" },
              { id: "status-strip-text" },
              { id: "turn-user" },
            );
            expect(strip!.frame.y + strip!.frame.height).toBeLessThanOrEqual(message!.frame.y);
            await shoot(`duo-chat-strip-${posture}`);
          }
        } finally {
          await reset(() => duoPosture("folded"));
        }
      }
    } finally {
      await reset(() => link.restore());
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
      await reset(() => link.restore());
    }
    await steps("task-info-restored", [
      waitGone({ id: "status-strip" }, 120_000),
      navBack(),
      waitFor(chatMore),
      navBack(),
      waitFor({ id: `bot-tasks-${bot}` }),
      ...backToBots(),
      waitFor({ id: "home" }),
    ]);
    // F-793: the bot's chevron shows its chats under its row, and one opens from there.
    if (!duo)
      await steps("home-inline-chats", [
        homeRow({ id: `chats-toggle-${bot}` }),
        tap({ id: `chats-toggle-${bot}` }),
        homeRow({ id: `home-chat-${lit(key)}` }),
        tap({ id: `home-chat-${lit(key)}` }),
        waitFor(lit(ENGINE_REPLY), 60_000),
        navBack(),
        homeRow({ id: `chats-toggle-${bot}` }),
        homeRow({ id: `home-chat-${lit(key)}` }),
        tap({ id: `chats-toggle-${bot}` }),
        waitGone({ id: `home-chat-${lit(key)}` }),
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
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Sorrel", "Tansy"]));
      const [sorrel, tansy] = await engineBots(engine.url, engine.credential, ["Sorrel", "Tansy"]);
      launchThrough();
      await steps("before-drop", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        see({ text: "Settings, Connected to .+" }),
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
        // Settings' words follow the strip: connecting while it tries by itself, can't reach after.
        see({ text: "Settings, .*" }),
        notSee({ text: "Settings, Connected to .+" }),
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
        waitFor({ text: "Settings, Connected to .+" }, 120_000),
        waitGone({ id: "status-strip" }, 60_000),
        see({ id: `bot-${sorrel}` }),
      ]);
    },
  );

  it(
    "on the engine: F-235: on iPhone, Settings names each limit by its plan and in the app's words, not the agent's own, a short window's reset as a time",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Yarrow"]));
      // Yarrow's agent reports its limits on its reply, by its windows' own ids: "five_hour" at 42%
      // and "seven_day" at 18% (`serveEngine`).
      const [yarrow] = await engineBots(url, credential, ["Yarrow"]);
      const key = await engineTask(url, credential, yarrow!, "Water the beds");
      await until("Yarrow's reply, which reports the limits", async () =>
        (await engineTasks(url, credential, yarrow!)).some(
          (task) => task.key === key && task.status === "done",
        ),
      );
      launch({ fresh: true, engine: true });
      await steps("engine-usage-limit-words", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${yarrow}` }),
        ...openSettings,
        waitFor({ id: "usage-open" }, 20_000),
        tap({ id: "usage-open" }),
        waitFor({ id: "usage-screen" }, 20_000),
        waitFor(USAGE_PLAN, 60_000),
        still,
      ]);
      // No window is named by the agent's own id, as a heading or in its sentence.
      expect(/five_hour|seven_day/i.test(await screenText())).toBe(false);
      await shoot("engine-usage-limit-words");
      await steps("engine-usage-limit-close", [
        navBack(),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
      ]);
    },
  );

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
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Sedge"]));
      const [sedge] = await engineBots(engine.url, engine.credential, ["Sedge"], ENGINE_NOTER);
      const key = await engineTask(engine.url, engine.credential, sedge!, "Picture check");
      await engineSendFiles(engine.url, engine.credential, key, words, [
        { name: "shot.png", type: "image/png", bytes: shot },
        { name: "plan.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4\n%%EOF\n") },
      ]);
      const checkLog = watchForLogTokens();
      launchThrough();
      await steps("picture-engine", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sedge}` }),
        ...openBotTasks(sedge!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor(lit(words), 60_000),
        // The message's picture above its words, read back from the engine and named once drawn.
        scrollTo({ id: "sent-picture", text: lit(alt) }, "UP"),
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
      // #4640: one message on its side: every file above the words in the order sent, the
      // picture and then the PDF, with the words directly beneath them.
      const drawn = await layout();
      const picture = drawn.get("sent-picture")?.find((each) => each.text === alt);
      const pdf = drawn.get("bot-file-info")?.find((each) => each.text.startsWith("plan.pdf"));
      const bubble = drawn.get("turn-user")?.find((each) => each.text.includes(words));
      expect(picture && pdf && bubble, "the picture, the PDF and the words on screen").toBeTruthy();
      expect(picture!.y2, "the picture's bottom against the PDF's top").toBeLessThanOrEqual(
        pdf!.y1,
      );
      expect(pdf!.y2, "the PDF's bottom against the words' top").toBeLessThanOrEqual(bubble!.y1);
      expect(Math.abs(picture!.x2 - bubble!.x2), "their right edges apart").toBeLessThanOrEqual(2);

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
      // #5878: a double tap zooms the picture in past the screen's edges, a drag pans it, and
      // another double tap fits it again. A pinch can't be driven here; iOS zooms it the same way.
      const viewed = { id: "picture-viewer-picture" };
      let shown: LayoutBox | null = null;
      const viewedAt = (fits: (box: LayoutBox) => boolean) => async () => {
        shown = (await layout()).get(viewed.id)?.[0] ?? null;
        return shown && fits(shown) ? shown : null;
      };
      const wide = (box: LayoutBox) => box.x2 - box.x1;
      const at = () => (shown ? `${shown.x1},${shown.y1} to ${shown.x2},${shown.y2}` : "nothing");
      const fitted = await until(
        "the picture in the viewer",
        viewedAt(() => true),
        20_000,
      );
      await steps("picture-zoomed", [{ doubleTapOn: viewed }]);
      const zoomed = await until(
        () => `the picture over twice as wide; last seen ${at()}`,
        viewedAt((box) => wide(box) > wide(fitted) * 2),
        20_000,
      );
      await shoot("picture-viewer-zoomed");
      await steps("picture-panned", [
        { swipe: { start: "70%,50%", end: "30%,50%", duration: 600 } },
      ]);
      await until(
        () => `the picture moved left; last seen ${at()}`,
        viewedAt((box) => box.x1 < zoomed.x1 - 40),
        20_000,
      );
      await steps("picture-fitted", [{ doubleTapOn: viewed }]);
      await until(
        () => `the picture fitted again; last seen ${at()}`,
        viewedAt((box) => Math.abs(wide(box) - wide(fitted)) <= 2),
        20_000,
      );
      await steps("picture-larger-closed", [
        tap({ id: "picture-viewer-close" }),
        waitGone({ id: "picture-viewer-close" }, 20_000),
        see({ id: "sent-picture", text: lit(alt) }),
      ]);
      // The credential is nowhere on screen, nor in the app's log since it launched.
      expect((await screenText()).includes(engine.credential)).toBe(false);
      checkLog(engine.credential);
    },
  );

  const routineGarden = async () => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const { url, credential } = engine;
    const names = ["Fern", "Basil"];
    onTestFinished(() => engineRemoveBots(url, credential, names));
    const bots = await engineBots(url, credential, names);
    const rows = [];
    for (const [index, name] of ["Morning notes", "Check the garden"].entries()) {
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: bots[index],
        name,
        text: "Read the latest notes.",
        schedule: { kind: "every", ms: (index + 1) * 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const checkInId = made[0]!;
      rows.push({ id: `routine-${checkInId}` });
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId });
      });
    }
    launch({ fresh: true, engine: true });
    await steps("routine-home", [
      waitFor({ id: "home" }, 120_000),
      homeRow({ id: `bot-${bots[0]}` }),
    ]);
    return { bot: { id: `bot-${bots[0]}` }, first: rows[0]!, second: rows[1]! };
  };

  it(
    "#3369: on the engine: Home opens All bots and a routine on the phone",
    { tags: ["engine"] },
    async () => {
      const { first, second } = await routineGarden();
      const link = { id: "home-routines" };
      await picturedSteps("routine-all-bots", [
        scrollTo(link, "DOWN"),
        see(link),
        capture(`routine-home-${phonePosture}`),
        tap(link),
        waitFor({ ...first, text: "Fern, Morning notes, .+" }, 60_000),
        see({ ...second, text: "Basil, Check the garden, .+" }),
        see({ text: "New routine" }),
      ]);
      await shoot(`routine-list-${phonePosture}`);
      const active = { text: "Morning notes, Fern" };
      await picturedSteps("routine-editor-cancel", [
        tap(active),
        waitFor({ ...first, text: "Fern, Morning notes, Paused, .+" }),
        tap(active),
        waitFor({ ...first, text: "Fern, Morning notes, Every hour, Next run, .+" }),
        tap(first),
        waitFor({ id: "routine-active" }),
        see({ text: "Morning notes" }),
        tap({ text: "More" }),
        tap("Edit"),
        waitFor({ id: "routine-name" }, 30_000),
        see("Edit routine"),
        see("Cancel"),
        see({ text: "Save", enabled: true }),
        capture(`routine-editor-${phonePosture}`),
        tap("Cancel"),
        waitGone({ id: "routine-name" }),
        navBack("Routines"),
        waitFor(second),
        navBack("Home"),
        waitFor(link),
      ]);
    },
  );

  it(
    "#3369: on the engine: open Duo switches sections and keeps the routine through a fold",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const { bot, first, second } = await routineGarden();
      const bots = { tab: "Bots" };
      const apps = { tab: "Apps" };
      try {
        await duoPosture("wide");
        const bar = await waitForDuoLabels(
          bot,
          { ...bots, selected: true },
          { ...apps, selected: false },
        );
        await shoot("routine-bots-wide");
        expect(bar.entries[1]!.frame.y).toBeGreaterThan(bar.screen.height / 2);
        expect(bar.entries[2]!.frame.y).toBeGreaterThan(bar.entries[1]!.frame.y);
        tapDuo({ id: "home-routines" });
        await waitForDuoLabels(first, second, /^All bots$/, { ...bots, selected: true });
        await shoot("routine-routines-wide");
        tapDuo(first);
        const detail = { id: "routine-active" };
        const { entries } = await waitForDuoLabels(second, detail, /^Morning notes$/);
        expect(entries[0]!.frame.x).toBeLessThan(entries[1]!.frame.x);
        await shoot("routine-detail-wide");
        // Edit opens the routine editor as a system sheet over both panes; Cancel closes it.
        tapDuo({ label: "Edit" });
        // The sheet's bar reads as one group named for its title, without its buttons, so
        // Cancel is tapped where it sits: at the bar's height, over the left edge of the fields.
        const {
          entries: [sheetBar, name],
        } = await waitForDuoLabels({ id: "Edit routine" }, { id: "routine-name" });
        await shoot("routine-editor-wide");
        tapDuo({
          point: { x: name!.frame.x + 20, y: sheetBar!.frame.y + sheetBar!.frame.height / 2 },
        });
        await waitForDuoGone({ id: "routine-name" });
        await duoPosture("folded");
        await steps("routine-folded", [waitFor(detail), see({ text: "Morning notes" })]);
        await duoPosture("wide");
        await waitForDuoLabels(first, detail, { ...bots, selected: true });
        tapDuo(bots);
        await waitForDuoLabels(bot, { ...bots, selected: true });
        await waitForDuoGone(first);

        // Settings fills the vertical bar with its one Close; the bar keeps no other screen's items.
        const settingsClose = { id: "settings-close" };
        tapDuo({ id: "settings-button" });
        await waitForDuoLabels(settingsClose);
        await shoot("settings-bar-wide");
        const { screen, entries: closes } = duoEntries(settingsClose);
        expect(closes).toHaveLength(1);
        expect(closes[0]!.frame.x).toBeGreaterThan(screen.width / 2);
        expect(hasDuoLabel({ id: "back" })).toBe(false);
        expect(hasDuoLabel({ id: "settings-button" })).toBe(false);
        tapDuo(settingsClose);
        await waitForDuoGone(settingsClose);
        await waitForDuoLabels(bot, { ...bots, selected: true });
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#6634: an app keeps a half-typed item and the one saved through a fold",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Fennel"]));
      const [bot] = await engineBots(url, credential, ["Fennel"], ENGINE_FILER);
      const id = await engineShoppingList(url, credential, bot!);
      launch({ fresh: true, engine: true });
      const field = { text: "Item|Add an item" };
      await steps("apps-folded", [
        waitFor({ id: "home-apps" }, 120_000),
        tap({ id: "home-apps" }),
        waitFor({ id: `app-${id}` }),
        tap({ id: `app-${id}` }),
        waitFor(field),
        tap(field),
        { inputText: "Pears" },
        tap({ text: "Add" }),
        waitFor({ text: "Remove Pears" }),
        tap(field),
        { inputText: "Blueber" },
        see({ text: "Blueber" }),
      ]);
      try {
        await duoPosture("wide");
        const item = /^Remove Pears$/;
        await waitForDuoLabels({ tab: "Apps", selected: true }, item);
        await duoPosture("folded");
        await steps("apps-refolded", [waitFor({ text: "Blueber" }), see({ text: "Remove Pears" })]);
        await duoPosture("upright");
        await waitForDuoLabels({ id: `app-${id}` }, item);
        expect(duoEntries(item).entries).toHaveLength(1);
        await shoot("apps-upright");
        await duoPosture("folded");
        await steps("apps-draft", [waitFor({ text: "Blueber" })]);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "on the engine: F-252: on iPhone, a bot's routines show the schedule, next run and live run history",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Thistle"]));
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
        homeRow({ id: `bot-${thistle}` }),
        ...openBotTasks(thistle!),
        tap({ text: "Routines" }),
        waitFor(row, 60_000),
        tap(row),
        still,
        see({ text: lit(name) }),
        see({ id: "routine-active" }),
        see({ text: "Run now" }),
        // A labelled row reads as one: its label, then its value.
        see("Schedule, Every hour"),
        see("Next run, .+, Your time"),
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
      await picturedSteps("engine-routine-back", [
        scrollTo({ id: "routine-run-.*", text: ".*, Done" }, "DOWN", 60_000),
        notSee(lit("No runs yet.")),
        capture("engine-routine-history"),
        navBack("Routines"),
        waitFor(row),
        navBack(),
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
      // The navigation bar's New routine, not the empty list's own: folded, the bar stands at the
      // display's side.
      const newRoutine = duo
        ? { text: "New routine", rightOf: { id: "routines-empty", text: "No routines yet" } }
        : { text: "New routine", above: { id: "routines-empty" } };
      // A menu held open in dark, then opened again in light: a change of appearance closes it.
      const shootOpen = async (name: string, open: Step[], shown: string) => {
        if (!(await shoot(name, "dark"))) return;
        simctlOnce(["ui", env.device, "appearance", "light"]);
        await pause(1500);
        await steps(`${name}-light`, [
          { runFlow: { when: { notVisible: shown }, commands: open } },
          waitFor(shown),
          still,
        ]);
        await shoot(name, "light");
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        await pause(1500);
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-routine-empty", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${alder}` }),
          ...openBotTasks(alder!),
          tap({ text: "Routines" }),
          waitFor({ id: "routines-empty" }, 60_000),
          see(newRoutine),
          still,
        ]);
        await shoot(`engine-routine-empty-${form}`, "dark");

        // A drag up on the form, above the keyboard, scrolls it and puts the keyboard away. Taps
        // wait for that: on the folded Duo the system lifts the sheet over the keyboard, its bar
        // off the screen, and a tap lands below what it aimed at.
        const dismissKeyboard: Step[] = [
          { swipe: { start: "50%,45%", end: "50%,30%", duration: 400 } },
          still,
        ];
        const pickWhen = (words: string): Step[] => [
          scrollTo({ id: "routine-when" }, "DOWN"),
          tap({ id: "routine-when" }),
          tap({ text: words }),
          still,
        ];
        const floor = lit("Routines run at least 5 minutes apart.");
        const preview = "Runs every 15 minutes\\. Next: .+, then .+:\\d{2}.*, .+:\\d{2}.*\\.";

        // New routine opens as a system sheet: its title in its own bar, with Cancel and a Save
        // that waits for a name and an instruction.
        await steps("engine-routine-every", [
          tap(newRoutine),
          waitFor({ id: "routine-name" }, 30_000),
          see("New routine"),
          see("Cancel"),
          see({ text: "Save", enabled: false }),
          see({ id: "routine-bot-picker" }),
          ...pickWhen("Every few hours or minutes"),
          scrollTo({ id: "routine-count" }, "DOWN"),
        ]);

        // The 5-minute floor refuses a 2-minute interval, and Save waits for a fix.
        await steps("engine-routine-floor", [
          typeInto("routine-count", "2"),
          ...dismissKeyboard,
          scrollTo({ text: floor }, "DOWN"),
          see({ text: "Save", enabled: false }),
        ]);
        await shoot(`engine-routine-floor-${form}`, "dark");

        // Fix the schedule to 15 minutes, name the routine and say what it does, then save.
        await steps("engine-routine-editor", [
          scrollTo({ id: "routine-count" }, "UP"),
          typeInto("routine-count", "15"),
          ...dismissKeyboard,
          scrollTo({ text: preview }, "DOWN"),
          notSee({ text: floor }),
          scrollTo({ id: "routine-name" }, "UP"),
          typeInto("routine-name", initialName),
          ...dismissKeyboard,
          scrollTo({ id: "routine-instruction" }, "UP"),
          typeInto("routine-instruction", instruction),
          ...dismissKeyboard,
          see({ text: "Save", enabled: true }),
          still,
        ]);
        await shoot(`engine-routine-editor-${form}`, "dark");

        await steps("engine-routine-created", [
          tap({ text: "Save" }),
          waitGone({ id: "routine-name" }, 30_000),
          waitFor({ text: lit(initialName) }, 60_000),
          // The navigation bar holds Run now and a menu of Edit and Delete; folded, at the side.
          see({ text: "Run now" }),
          see({ text: "More" }),
          see("Schedule, Every 15 minutes"),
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

        // #3540: the menu's icons in the system's colours, as its words are.
        await steps("engine-routine-more", [tap({ text: "More" }), waitFor("Edit"), still]);
        await shootOpen(`engine-routine-more-${form}`, [tap({ text: "More" })], "Edit");
        await steps("engine-routine-edit", [
          { runFlow: { when: { notVisible: "Edit" }, commands: [tap({ text: "More" })] } },
          tap("Edit"),
          waitFor({ id: "routine-name" }, 30_000),
          see("Edit routine"),
          see({ id: "routine-name", text: lit(initialName) }),
          ...pickWhen("Weekdays"),
          scrollTo({ id: "routine-time-scale" }, "DOWN"),
          // A tap at the centre selects noon at any screen width. The picker's time is the text
          // of the element inside it: its own label is "At".
          tap({ id: "routine-time-scale" }),
          waitFor({ text: "12:00.*", childOf: { id: "routine-time" } }),
        ]);
        // Putting the keyboard away keeps the Time zone page and what was searched there.
        await steps("engine-routine-zone-search", [
          scrollTo({ id: "routine-tz-picker" }, "DOWN"),
          tap({ id: "routine-tz-picker" }),
          waitFor({ id: "routine-tz-list" }),
          // A search field on the iPhone; on the folded Duo, a Search button on the system's side bar.
          tap({ text: "Filter city or zone|Search" }),
          // The Simulator's zone list holds Auto-detect and this device's zone, GMT.
          { inputText: "GMT" },
          { pressKey: "Enter" },
          waitGone({ id: "inputView" }),
          see({ id: "routine-tz-list" }),
          see({ text: "GMT \\(GMT\\)" }),
          // On the folded Duo search closes with the keyboard; opened again, it still holds the query.
          tap({ text: "Search" }),
          see({ text: "GMT" }),
          // While search is open, its close takes the place of Back.
          tap({ text: "close|Cancel" }),
          navBack(),
          // On the folded Duo the new stack opens the form at its top.
          scrollTo({ id: "routine-tz-picker" }, "DOWN"),
        ]);
        await picturedSteps("engine-routine-edited", [
          ...scrollToChat({ id: "routine-name" }, "UP"),
          typeInto("routine-name", editedName),
          ...dismissKeyboard,
          capture(`engine-routine-edit-${form}`, "dark"),
          tap({ text: "Save" }),
          waitGone({ id: "routine-name" }, 30_000),
          waitFor({ text: lit(editedName) }, 60_000),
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
        expect(edited).toMatchObject({
          name: editedName,
          schedule: { kind: "cron", expression: "0 12 * * 1-5" },
        });

        // A bot's own list offers only Delete from a routine's menu (#3396).
        const row = { id: `routine-${lit(created.id)}` };
        const hold = (label: string) => holdUntilShown(row, "Delete", label);
        await steps("engine-routine-list-menu", [
          navBack("Routines"),
          waitFor(row, 30_000),
          ...hold("the routine's menu"),
          still,
        ]);
        await shootOpen(
          `engine-routine-list-menu-${form}`,
          hold("the routine's menu, in light"),
          "Delete",
        );
        await steps("engine-routine-reopen", [
          { runFlow: { when: { visible: "Delete" }, commands: [{ tapOn: { point: "50%,8%" } }] } },
          waitGone("Delete"),
          tap(row),
          waitFor({ text: "Run now" }, 30_000),
        ]);

        await steps("engine-routine-deleted", [
          tap({ text: "More" }),
          tap("Delete"),
          waitFor({ id: "routines-empty" }, 60_000),
          see({ id: "task-notice-text", text: lit(`Deleted “${editedName}” for Alder`) }),
          see({ id: "task-notice-restore" }),
          see({ id: "task-notice-dismiss" }),
          still,
        ]);
        await shoot(`engine-routine-deleted-${form}`, "dark");
        await until(
          "the engine's removal of the routine",
          async () => {
            const list = await engineBotRoutines(url, credential, alder!);
            return list.length === 0 ? true : null;
          },
          30_000,
        );
        await picturedSteps("engine-routine-restored", [
          tap({ id: "task-notice-restore" }),
          waitFor(row, 30_000),
          see({ id: "task-notice-text", text: lit(`Put back “${editedName}” for Alder`) }),
          still,
          capture(`engine-routine-restored-${form}`, "dark"),
        ]);
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
          homeRow({ id: `bot-${samphire}` }),
          ...openBotTasks(samphire!),
          tap({ text: "Routines" }),
          waitFor(routineRow, 60_000),
          tap(routineRow),
          waitFor({ text: "Run now" }, 60_000),
          tap({ text: "Run now" }),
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
        await picturedSteps("engine-routine-row-closed", [
          navBack("Routines"),
          waitFor(routineRow),
          navBack(),
          waitFor({ id: `bot-tasks-${samphire}` }, 20_000),
          ...open(),
          see(label),
          see({ id: "messaged-first", text: lit(instruction) }),
          see(lit(ENGINE_REPLY)),
          notSee({ id: "messaged-body" }),
          capture("engine-routine-row", "dark"),

          // Open: the instruction, with no sender above it, and the run's note.
          tap(card),
          waitFor({ id: "messaged-body" }, 10_000),
          see({ id: "messaged-sent", text: lit(instruction) }),
          see({ id: "messaged-note", text: lit("This run has finished.") }),
          notSee({ id: "messaged-open" }),
          still,
          capture("engine-routine-row-open", "dark"),
          tap(card),
          waitGone({ id: "messaged-body" }),
        ]);
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-routine-row-ax5", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${samphire}` }),
          ...openBotTasks(samphire!),
          ...open(true),
        ]);
        await shoot("engine-routine-row-ax5", "dark");
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
          homeRow({ id: `bot-${purslane}` }),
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
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Burnet"]));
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
      const run = { text: "Run once now", enabled: true };
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-routine-run-once", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${burnet}` }),
        ...openBotTasks(burnet!),
        tap({ text: "Routines" }),
        waitFor(row, 60_000),
        tap(row),
        waitFor({ text: lit(name) }),
        waitFor({ id: "routine-active" }, 60_000),
        see(run),
        capture("engine-routine-paused"),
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
      // A skipped run opens no task: its row is not a button, and its id sits on its inner line.
      const skipped = { text: `.*${lit(", Skipped: Its last run has not finished.")}` };
      await steps("engine-routine-run-again", [
        // The engine holds the run's turn: the page says so, with the routine still paused.
        scrollTo({ text: lit("Running once. It stays paused.") }, "UP"),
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
      // The same at the largest text size, where the skipped run's reason wraps.
      textSize("accessibility-extra-extra-extra-large");
      try {
        await picturedSteps("engine-routine-largest", [
          scrollTo(run, "UP", LARGEST_TEXT_SCROLL_MS),
          capture("engine-routine-largest-run"),
          scrollTo(skipped, "DOWN", LARGEST_TEXT_SCROLL_MS),
          scrollTo({ id: "routine-run-.*", text: ".*, Running" }, "DOWN", LARGEST_TEXT_SCROLL_MS),
          capture("engine-routine-largest-skipped"),
        ]);
      } finally {
        await reset(() => textSize("large"));
      }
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
      await steps("engine-routine-now-active", [waitFor({ text: "Run now" }, 60_000)]);
    },
  );

  it(
    "on the engine: F-115: on iPhone, a file a bot attaches shows under its message with its name and size, and Save opens the share sheet for it at once, from a file of the app's own that is gone once the sheet closes",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Teasel"]));
      // Teasel writes a two-page PDF and a text note in its own folder and hands both over.
      const [teasel] = await engineBots(engine.url, engine.credential, ["Teasel"], ENGINE_FILER);
      const key = await engineTask(engine.url, engine.credential, teasel!, "File check");
      await engineHandOver(engine.url, engine.credential, key, [ATTACH_PDF_PATH, ATTACH_TEXT_PATH]);
      // A line the PDF holds, and nothing else the app keeps: where the shared file is.
      const inPdf = "Lake loop review";
      launch({ fresh: true, engine: true });
      const pdf = {
        id: "bot-file-info",
        text: lit(`reviews-draft.pdf, ${reviewsDraftPdf().length} B`),
      };
      const save = { id: "bot-file-save", text: lit("Save reviews-draft.pdf") };
      await steps("file-row", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${teasel}` }),
        ...openBotTasks(teasel!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor(lit(ENGINE_FILED), 60_000),
        scrollTo({ id: "bot-file-info", text: lit("reviews.txt, 55 B") }, "DOWN"),
        see(pdf),
        see({ id: "bot-file-info", text: lit("reviews.txt, 55 B") }),
        see(save),
        see({ id: "bot-file-save", text: lit("Save reviews.txt") }),
        notSee({ id: "bot-file-note" }),
      ]);
      await shoot("bot-files-ready");
      const data = appContainer();
      expect(sharedFolders(data)).toEqual([]);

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
      expect(containerHits([inPdf], data)[0]).toBeGreaterThan(0);
      // One folder of the share step's own, holding the file the sheet offers.
      const [folder, ...others] = sharedFolders(data);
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
      await until("the shared file deleted", async () => containerHits([inPdf], data)[0] === 0);
      expect(sharedFolders(data)).not.toContain(folder);

      // Ready again: Save opens the sheet a second time, for a folder of its own. Save to Files
      // picked there and ended without saving, the sheet is done with, the row is ready, and that
      // folder is gone too: nothing waits for an answer that doesn't come.
      await steps("file-sheet-again", [
        tap(save),
        waitFor("Save to Files", SHARE_SHEET_MS),
        waitFor(lit(`PDF Document · ${reviewsDraftPdf().length} bytes`), SHARE_SHEET_MS),
        notSee({ id: "bot-file-note" }),
      ]);
      const [again, ...more] = sharedFolders(data);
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
      await until(
        "the second shared file deleted",
        async () => !sharedFolders(data).includes(again!),
      );
      expect(containerHits([inPdf], data)).toEqual([0]);
    },
  );

  it(
    "on the engine: #3227: on iPhone, a page a bot publishes runs in the chat; its controls answer a tap, and Expand and Close keep its state",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Fennel"]));
      // Fennel publishes a page with a switch and a count, with render_page (F-065).
      const [fennel] = await engineBots(engine.url, engine.credential, ["Fennel"], ENGINE_FILER);
      const key = await engineTask(engine.url, engine.credential, fennel!, "Page check");
      await engineHandOver(engine.url, engine.credential, key, [PAGE_PATH]);
      launch({ fresh: true, engine: true });
      // The page's own buttons, as VoiceOver reads them in the web view.
      const count = (n: number) => ({ text: `Count ${n}` });
      await steps("page-inline", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${fennel}` }),
        ...openBotTasks(fennel!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        // Until it loads, the page takes a tall place that pushes the bot's sentence off the screen.
        waitFor(count(0), 120_000),
        waitFor(lit(ENGINE_FILED), 60_000),
        scrollTo({ id: "interactive-page-expand" }, "DOWN"),
        waitFor(count(0), 60_000),
        see({ id: "interactive-page-save", text: lit(`Save ${PAGE_TITLE}.html`) }),
        tap({ text: "Reminders off" }),
        waitFor({ text: "Reminders on" }),
        tap(count(0)),
        waitFor(count(1)),
        tap(count(1)),
        waitFor(count(2)),
      ]);
      await shoot("interactive-page-inline");
      await picturedSteps("page-restarted", [
        tap({ id: "interactive-page-expand", text: lit(`Expand ${PAGE_TITLE}`) }),
        waitFor({ id: "interactive-page-full" }),
        waitFor(count(2)),
        see({ text: "Reminders on" }),
        tap(count(2)),
        waitFor(count(3)),
        capture("interactive-page-expanded"),
        tap({ id: "interactive-page-close", text: lit(`Close ${PAGE_TITLE}`) }),
        notSee({ id: "interactive-page-full" }),
        waitFor(count(3)),
        see({ text: "Reminders on" }),
        notSee({ id: "interactive-page-failed" }),
        capture("interactive-page-returned"),

        // Restart starts it over.
        tap({ id: "interactive-page-restart", text: lit(`Restart ${PAGE_TITLE}`) }),
        waitFor(count(0)),
        see({ text: "Reminders off" }),
      ]);
    },
  );

  it(
    "on the engine: F-115: on iPhone, tapping a PDF: chat and Task details open the reader with file information, and Close returns to its opener",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Bryony"]));
      const [bryony] = await engineBots(engine.url, engine.credential, ["Bryony"], ENGINE_FILER);
      // Bryony writes the PDF and note in its own folder and hands them over while the chat is open.
      const key = await engineTask(engine.url, engine.credential, bryony!, "Preview check");
      const pdf = { id: "bot-file-info", text: "reviews-draft\\.pdf.*" };
      const close = { id: "document-preview-close" };
      const info = { id: "document-preview-info" };
      launch({ fresh: true, engine: true });
      await steps("preview-open-chat", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bryony}` }),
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
      // #1384: the page is drawn, not only laid out: the line's box holds the white paper and the
      // black ink of its letters.
      let shades = "";
      await until(
        () => `the PDF's first line drawn, its box holding ${shades}`,
        async () => {
          const pixel = screen(width);
          let ink = 0;
          let paper = 0;
          for (let y = line.y1; y <= line.y2; y += 1)
            for (let x = line.x1; x <= line.x2; x += 1) {
              const [r, g, b] = pixel(x, y);
              if (Math.max(r, g, b) < 64) ink += 1;
              if (Math.min(r, g, b) > 224) paper += 1;
            }
          shades = `${ink} points of ink and ${paper} of paper`;
          return (ink > 20 && paper > 20) || null;
        },
        20_000,
      );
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
        see("Sent in chat"),
        scrollTo(pdf, "DOWN"),
        tap(pdf),
        waitFor(close),
        see("PDF.*"),
        tap(close),
        waitFor({ id: "task-handed-over-files" }),
        see("Sent in chat"),
        waitFor(pdf, 30_000),
      ]);
      await until(
        "the preview copy deleted after Close",
        async () => containerHits([reviewsDraftPdf()])[0] === 0,
      );
      await shoot("handed-over-files");
    },
  );

  it(
    "on the engine: F-115: on iPhone, a reply's link to a file the bot handed opens that file in the reader, as its card does",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Yarrow"]));
      // Yarrow writes the PDF in its own folder and links it by its path; the engine hands it over.
      const [yarrow] = await engineBots(engine.url, engine.credential, ["Yarrow"], ENGINE_LINKER);
      const key = await engineTask(engine.url, engine.credential, yarrow!, "Link check");
      const link = lit(ENGINE_LINKED);
      const close = { id: "document-preview-close" };
      launch({ fresh: true, engine: true });
      await steps("reply-file-link", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${yarrow}` }),
        ...openBotTasks(yarrow!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 60_000),
        waitFor(link, 60_000),
        waitFor({ id: "bot-file-info", text: "reviews-draft\\.pdf.*" }, 60_000),
      ]);
      await shoot("reply-file-link");
      await steps("reply-file-link-open", [
        // The link's own words: a link in text is its own element on iOS.
        await transcriptLinkTap(new RegExp(`^${lit(ENGINE_LINKED)}$`)),
        waitFor(close, 60_000),
        waitFor("PDF.*"),
        waitFor("Lake loop review"),
      ]);
      await shoot("reply-file-link-open");
      await steps("reply-file-link-closed", [tap(close), waitFor(link, 30_000)]);
      await engineSend(engine.url, engine.credential, key, ENGINE_LINK_UPDATE);
      await steps("reply-file-updated", [
        waitFor({ id: "bot-file-info", text: "reviews-draft\\.pdf, Updated, .*" }, 60_000),
      ]);
      await shoot("reply-file-updated");
    },
  );

  async function switchPoint(id: string): Promise<Selector> {
    const boxes = (await layout()).get(id);
    expect(boxes).toHaveLength(1);
    const { x2, y1, y2 } = boxes![0]!;
    // The switch ends its box: a switch's own box, or a system toggle's whole row.
    return { point: `${Math.round(x2 - 25)},${Math.round((y1 + y2) / 2)}` };
  }

  it(
    "on the engine: F-322 F-450: on iPhone, task info lists changed files, sorts them from a menu, opens a workspace file with share actions, and Back restores the chat; with no files it shows no sort or Refresh",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Heath"]));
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
        homeRow({ id: `bot-${heath}` }),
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
      await picturedSteps("task-files-sort-name", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${heath}` }),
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
        capture("task-files"),
        tap({ text: "Sort: Modified.*" }),
        waitFor("Modified, newest first"),
        see("Cancel"),
        capture("task-files-sort-sheet"),
        tap("Name"),
        waitFor({ text: "Sort: Name" }),
        see(file),
      ]);
      await shoot("task-files-sort-name");
      await picturedSteps("task-files-open", [
        scrollTo({ id: "task-folder-row", text: "Heath's workspace, .*" }, "DOWN"),
        tap({ id: "task-folder-row", text: "Heath's workspace, .*" }),
        waitFor(folder, 60_000),
        tap(folder),
        waitFor(file, 60_000),
        see({ text: "Sort: Name" }),
        capture("task-folder"),
        tap(file),
        waitFor({ id: "task-file-text" }, 60_000),
        still,
        see("Cleared transcode cache"),
        see("Share"),
        see("Save to Files"),
        navBack("changes"),
        navBack("Heath's workspace"),
        navBack("this task's files"),
        navBack(),
        see({ id: "transcript" }),
        navBack("Tasks"),
        ...backToBots(),
        waitFor({ id: "home" }),
      ]);
    },
  );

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
        homeRow({ id: `bot-${plover}` }),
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
        await picturedSteps("engine-message-from-reclose", [
          tap(card),
          waitFor(body, 10_000),
          see(sentText),
          see({ id: "messaged-note", text: lit("This run has finished.") }),
          still,
          capture("engine-message-from-open", "dark"),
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
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
      // The engine keeps no message text or reply on the call. Tern's reply comes back to this task
      // as its own line, so the card says Replied (#2850), and nothing more.
      const card = {
        id: "messaged-toggle",
        text: lit(`${MESSAGED_WORDS.messaged} Tern. ${MESSAGED_STATES.replied[1]}.`),
      };
      const body = { id: "messaged-body" };
      const line = { id: "messaged-note", text: lit(conversationLine("Tern")) };
      // Once Tern's task is deleted, the card says so as the engine does of a gone task (#2742).
      const gone = { id: "messaged-note", text: lit(conversationLine("Tern", "gone")) };
      const openIn = { id: "messaged-open", text: lit("Open this message in Tern's task") };
      const received = {
        id: "messaged-toggle",
        text: lit(`Message from Bunting: ${first} Completed.`),
      };
      // Tern's reply, its own card under Bunting's card: what the chat has under the card, under
      // its line and under Open in.
      const reply = { id: "messaged-toggle", text: `${lit(`${MESSAGED_WORDS.from} Tern`)}.*` };
      const runLine = { id: "run-line", text: ".*actions?.*" };
      // The bot's words under the run's line, while its details are closed.
      const runWords = { id: "turn-bot", below: runLine };
      const transcript = { id: "transcript" };
      const composer = { id: "composer" };
      const pill = { id: "jump-to-latest" };
      /**
       * Steps that bring `target` wholly between the header and the composer, in the flow of what
       * comes after them: Maestro counts a row behind either in view, and at the largest size a tap
       * on it lands on them. Maestro's `below` and `above` compare tops, and the transcript starts
       * where the header ends: a target `below` it has its top in view, and `next`, what the chat
       * has under the target, `above` the composer (and above the jump pill while it shows) has
       * the target's foot in view. Each search is a loop inside this one flow, as every flow costs
       * a minute; a drag at the right edge moves the chat a set way, never on a row's button.
       */
      const inView = (
        target: Selector,
        next: Selector,
        from: "above" | "below" | "either",
      ): Step[] => {
        const drag = (start: number, end: number) => ({
          swipe: { start: `97%,${start}%`, end: `97%,${end}%`, duration: 1000 },
        });
        const find = (move: Step) => ({
          repeat: { times: 12, while: { notVisible: target }, commands: [move, still] },
        });
        const top = { ...target, below: transcript };
        const foot = (over: Selector) => ({ ...next, above: over });
        return [
          ...(from === "below" ? [] : [find(drag(34, 64))]),
          ...(from === "above" ? [] : [find(drag(64, 34))]),
          // Its top behind the header: the chat down a short way at a time.
          { repeat: { times: 8, while: { notVisible: top }, commands: [drag(45, 52), still] } },
          // Its foot behind the jump pill or the composer: the chat up a short way at a time.
          {
            repeat: {
              times: 8,
              while: { visible: pill, notVisible: foot(pill) },
              commands: [drag(55, 41), still],
            },
          },
          {
            repeat: {
              times: 8,
              while: { notVisible: foot(composer) },
              commands: [drag(55, 41), still],
            },
          },
          see(top),
          see(foot(composer)),
          { runFlow: { when: { visible: pill }, commands: [see(foot(pill))] } },
        ];
      };
      const toTask: Step[] = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bunting}` }),
        ...openBotTasks(bunting!),
        waitFor({ id: `task-${lit(sent.key)}` }, 60_000),
        tap({ id: `task-${lit(sent.key)}` }),
        waitFor(transcript, 60_000),
      ];
      // Bunting's task, its run's details open and the card in view, closed. The chat opens on its
      // latest line, under the run.
      const toCard: Step[] = [
        ...toTask,
        ...inView(runLine, runWords, "above"),
        tap(runLine),
        ...inView(card, reply, "below"),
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
        // placeholder, read back first, makes a Copy that did nothing fail the check. Then the card
        // opens, in place.
        setPasteboard("engine-messaged-hold", "Clawtrate engine check: before Copy raw");
        await steps("engine-messaged-hold", [
          { longPressOn: card },
          waitFor(MESSAGED_WORDS.copyRaw, 10_000),
          notSee(MESSAGED_WORDS.copyMessage),
          tap(MESSAGED_WORDS.copyRaw),
          waitGone(MESSAGED_WORDS.copyRaw, 10_000),
          still,
          tap(card),
          waitFor(body, 10_000),
          see(line),
          see(openIn),
          notSee({ id: "messaged-sent" }),
          notSee(lit(MESSAGED_WORDS.noTextHere)),
          still,
        ]);
        const raw = pasteboard();
        expect(raw).toContain("clawtrate: message_bot");
        expect(raw).toContain(`Recipient task: ${sent.there}`);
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
        await picturedSteps("engine-messaged-back", [
          tap(card),
          waitFor(line, 10_000),
          ...inView(openIn, reply, "below"),
          tap(openIn),
          // Tern's task the message started, at its Message from Bunting row.
          waitFor(received, 60_000),
          still,
          capture("engine-messaged-recipient", "dark"),
          navBack(),
          // Bunting's task, the card still open.
          waitFor(line, 20_000),
          see(card),
          ...inView(openIn, reply, "either"),
          still,
        ]);
        await shoot("engine-messaged-back", "dark");
        // The opened card at the largest text size: taller than the room between the header and
        // the composer, its top as it opens, then its foot, and Open in from there.
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await picturedSteps("engine-messaged-recipient-again", [
          ...toCard,
          tap(card),
          waitFor(body, 10_000),
          still,
          capture("engine-messaged-open-ax5-top", "dark"),
          ...inView(openIn, reply, "below"),
          see(line),
          capture("engine-messaged-open-ax5", "dark"),
          tap(openIn),
          waitFor(received, 60_000),
          still,
        ]);
        // Tern's task deleted on the engine while it shows: the phone goes back to Bunting's task,
        // the card still open, saying only that the task is no longer there: no line that points to
        // it and no Open in.
        await engineCommand(url, credential, "task.delete", { taskId: sent.there });
        await steps("engine-messaged-gone-ax5", [
          waitGone(received, 60_000),
          { extendedWaitUntil: { visible: gone, timeout: 20_000, optional: true } },
          ...inView(gone, reply, "either"),
          notSee(line),
          notSee({ id: "messaged-open" }),
        ]);
        await shoot("engine-messaged-gone-ax5", "dark");
        // The same at the default text size, in place.
        textSize("large");
        await steps("engine-messaged-gone", [
          still,
          ...inView(gone, reply, "either"),
          see(card),
          notSee(received),
          notSee(line),
          notSee({ id: "messaged-open" }),
        ]);
        await shoot("engine-messaged-gone", "dark");
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
          await reset(
            () => canUnfold && duoPosture("folded"),
            () => both && simctlOnce(["ui", env.device, "appearance", "dark"]),
          );
        }
      };
      try {
        if (canUnfold) await duoPosture("folded");
        if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
        quit();
        // No engine session is saved, so the app opens on the welcome and dials nothing.
        launch({ fresh: true, engine: "joined", args: [`-${SAMPLE_ROW_PROOF_ARG}`, "1"] });
        await steps("sample-welcome", [waitFor({ id: "welcome" }), see(entry), see(hint)]);
        await take("welcome", true);
        if (pictures && !duo) {
          textSize("accessibility-extra-extra-extra-large");
          await steps("sample-welcome-ax5", [still, scrollTo({ text: hint }, "DOWN"), see(entry)]);
          await shoot("sample-welcome-iphone-ax5", "dark");
          textSize("large");
        }
        const made = Date.now();
        await steps("sample-home", [
          tap(entry),
          waitFor({ id: "home" }),
          see(lit("Sample bots. Nothing here is real.")),
          see({ id: "leave-sample-bots", text: "Connect to your computer" }),
          see({ id: "bot-otto" }),
          see({ id: "bot-marlow" }),
          see({ id: "bot-pip" }),
          see({ id: "bot-otto", text: "Otto, .*Home server maintenance and backups" + ROW_TIME }),
          notSee(lit(CONVERSATION_WORDS.noChat)),
          notSee({ id: "new-bot-open" }),
        ]);
        // The sample puts Otto's main task at 10:27 PM on the day it is made. Home's clock can
        // pass midnight after that, and then the row names the day instead (#1901).
        const ottoAt = new Date(made).setHours(22, 27, 0, 0);
        const ottoTimes = [made, Date.now()].map((now) =>
          rowTime(ottoAt, now).replace(/\s+/g, " "),
        );
        const ottoRow = (await layout()).get("bot-otto")?.[0]?.text.replace(/\s+/g, " ");
        expect(ottoTimes, `Otto's row: ${ottoRow}`).toContain(ottoRow?.split(", ").at(-1));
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
          navBack("Home"),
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
          navBack("Tasks"),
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
          waitFor(lit("No limits reported on your computer.")),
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
          navBack("Home"),
          waitFor({ id: "home" }),
          tap({ id: "leave-sample-bots" }),
          waitFor(entry),
          notSee({ id: "connect-gateways" }),
        ]);
        expect(containerHits([sent, errandSent])).toEqual([0, 0]);
      } finally {
        await reset(
          () => textSize("large"),
          () => pictures && simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "#1893: on the engine: after a sample bot's chat, a phone pairs with a code and sends, and opened again it is still paired with the message kept once",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const sampleSent = "Could you check the fan?";
      const sent = "Water the beds after the sample";
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Sweetbriar"]));
      const [bot] = await engineBots(engine.url, engine.credential, ["Sweetbriar"]);
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(engine.url, engine.credential)));
      launch({ fresh: true, engine: "joined" });
      await steps("1893-sample", [
        waitFor({ id: "welcome" }, 120_000),
        tap({ id: "try-sample-bots" }),
        waitFor({ id: "home" }),
        tap({ id: "bot-otto" }),
        waitFor({ id: "composer-field" }),
        typeInto("composer-field", sampleSent),
        dismissKeyboard,
        still,
        tap({ id: "send" }),
        waitGone({ id: "send" }),
        waitFor(lit(SAMPLE_REPLY)),
        navBack("Home"),
        waitFor({ id: "home" }),
        tap({ id: "leave-sample-bots" }),
        waitFor({ id: "welcome" }),
        tap({ id: "paste-setup-code" }),
        waitFor({ id: "setup-code-field" }),
      ]);
      // Made just before it is pasted: a code lasts five minutes.
      const link = await engineLink(engine.url, engine.credential);
      await withSetupCode("1893-join", link, () =>
        steps("1893-join", [
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${bot}` }),
          notSee({ id: "bot-otto" }),
        ]),
      );
      await steps("1893-send", [
        tap({ id: `bot-${bot}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", sent),
        tap({ id: "send" }),
        waitFor(lit(ENGINE_REPLY), 120_000),
      ]);
      launch({ engine: "joined" });
      await steps("1893-relaunch", [
        waitFor({ id: "home" }, 120_000),
        notSee({ id: "welcome" }),
        notSee(lit("Sample bots. Nothing here is real.")),
        ...openSettings,
        see({
          id: "gateway-details-open",
          text: `.*${lit(MACHINE_WORDS.line(ENGINE_COMPUTER, true))}`,
        }),
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }, 20_000),
        homeRow({ id: `bot-${bot}` }),
        tap({ id: `bot-${bot}` }),
        waitFor(lit(sent), 60_000),
        see(lit(ENGINE_REPLY)),
        notSee(lit(sampleSent)),
      ]);
      const main = (await engineTasks(engine.url, engine.credential, bot!)).find(
        (task) => task.isMain,
      )!;
      expect(
        (await engineSent(engine.url, engine.credential, main.key)).map((each) => each.text),
      ).toEqual([sent]);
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
          await reset(() => duoPosture("folded"));
        }
      };
      const open = async (name: string, flow: Step[], check?: Parameters<typeof take>[1]) => {
        await steps(`first-run-${name}`, flow);
        await take(name, check);
      };
      // Wide, the list's rows end before the vertical bar that holds Settings' Close.
      const clearOfBar = (row: RegExp) => async (posture: "upright" | "wide") => {
        if (posture !== "wide" || !duoTouchTool) return;
        const {
          entries: [line, close],
        } = await waitForDuoLabels(row, { id: "settings-close" });
        expect(line!.frame.x + line!.frame.width).toBeLessThanOrEqual(close!.frame.x);
      };
      // The system's bar holds the title over the list, and Close after it or on the vertical bar.
      const settingsHeader = (row: RegExp) => async () => {
        if (!duoTouchTool) return;
        const {
          entries: [title, close, card],
        } = await waitForDuoLabels(/^Settings$/, { id: "settings-close" }, row);
        expect(title!.frame.y + title!.frame.height).toBeLessThanOrEqual(card!.frame.y);
        expect(close!.frame.x).toBeGreaterThan(title!.frame.x + title!.frame.width);
      };
      const welcome = { id: "welcome" };
      const footer = { id: "connect-foot", text: "^Clawtrate [^ ]+$" };
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Linnet"]));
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
          see({ id: "get-mac", text: lit(getMacLine) }),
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
            await reset(
              () => simctlOnce(["ui", env.device, "appearance", "dark"]),
              () => canUnfold && duoPosture("folded"),
            );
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
            await clearOfBar(/^Recent on Home$/)(posture);
            await settingsHeader(/^Sample bots$/)();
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
          [waitFor({ id: "home" }, 120_000), homeRow({ id: `bot-${linnet}` })],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(idleChat);
          },
        );
        await open("search", [
          tap(homeBar.search),
          waitFor(searchField()),
          see(lit("Search bots, tasks, messages, files, links and routines.")),
        ]);
        // The machine's state beside its name; its one action, Forget, is on its own page.
        const machine = new RegExp(`^${lit(MACHINE_WORDS.machines)}`);
        await open(
          "settings",
          [
            tap(searchCancel),
            ...openSettings,
            see({
              id: "gateway-details-open",
              text: `.*${lit(MACHINE_WORDS.line(ENGINE_COMPUTER, true))}`,
            }),
            notSee({ id: "disconnect" }),
            notSee({ id: "forget" }),
          ],
          settingsHeader(machine),
        );

        const taskTitle = new RegExp(`^${lit(title)}`);
        const updatedAt = (await engineTasks(engine.url, engine.credential, linnet!, 2)).find(
          (task) => task.key === key,
        )!.updatedAt;
        const timeIds = [`bot-tasks-${linnet}`, `task-title-${key}`, `task-time-${key}`];
        // The row's label names its time whether or not the time is drawn (#1939), so read the
        // drawn time: the engine's, inside the list, after the title on the title's line. The
        // title's height, which `sized` takes, says when a new text size has taken effect.
        const timeBeside = (size: string, sized: (height: number) => boolean) => {
          const earliest = Date.now() - 30_000;
          return waitForLayout(
            `the task's time beside its title at ${size}`,
            (at) => {
              const [list, name, time] = timeIds.map((id) => at.get(id)?.[0]);
              if (!list || !name || !time || !sized(name.y2 - name.y1)) return null;
              const times = [earliest, Date.now()].map((now) =>
                rowTime(updatedAt, now).replace(/\s+/g, " "),
              );
              const drawn =
                times.includes(time.text.replace(/\s+/g, " ")) &&
                time.x1 >= name.x2 &&
                time.y1 < name.y2 &&
                time.y2 > name.y1 &&
                time.x2 <= list.x2 &&
                time.y1 >= list.y1 &&
                time.y2 <= list.y2;
              return drawn ? name.y2 - name.y1 : null;
            },
            { describe: (at) => JSON.stringify(timeIds.map((id) => at.get(id)?.[0] ?? id)) },
          );
        };
        // Also at the largest size before rows stack, where the title leaves the time least room.
        const drawnTime = async () => {
          const large = await timeBeside("large", () => true);
          let larger = 0;
          textSize("extra-extra-large");
          try {
            larger = await timeBeside("extra-extra-large", (height) => height > large);
          } finally {
            await reset(() => textSize("large"));
          }
          await timeBeside("large again", (height) => height < larger);
        };
        await open(
          "bot-tasks",
          [
            tap({ id: "settings-close" }),
            waitFor({ id: "home" }, 20_000),
            homeRow({ id: `bot-${linnet}` }),
            ...openBotTasks(linnet!),
            waitFor({ id: "task-time-" + lit(key) }),
          ],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(taskTitle, emptyChat);
            await drawnTime();
          },
        );
        await drawnTime();
        await open(
          "new-task",
          [
            // Folding back with nothing changed returns to the same Tasks page (#3328).
            tap({ text: "New task" }),
            waitFor({ id: "new-task" }),
          ],
          async () => {
            if (duoTouchTool) await waitForDuoLabels(taskTitle);
          },
        );
        await open("routines", [
          navBack("Tasks"),
          waitFor({ id: `bot-tasks-${linnet}` }),
          tap({ text: "Routines" }),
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
        await reset(() => pictures && simctlOnce(["ui", env.device, "appearance", "light"]));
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
      // Orache's turns say nothing until let go on: its run shows Thinking.
      const [orache] = await engineBots(url, credential, ["Orache"], ENGINE_PONDERER);
      const key = await engineNewTask(url, credential, orache!, "Seed order");
      const status = async () =>
        (await engineTasks(url, credential, orache!, 2)).find((task) => task.key === key)?.status;
      // A check that fails leaves no turn open.
      onTestFinished(async () => {
        if ((await status()) !== "running") return;
        await engineGoOn(url, credential, orache!);
        await until("Orache's turn to end", async () => (await status()) !== "running");
      });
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
        homeRow({ id: `bot-${orache}` }),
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
        // Hold the message, but keep the connection live while Maestro reads the screen.
        link.holdFrom("message.send");
        const persons = async () =>
          (await engineMessages(url, credential, key))
            .filter((message) => message.role === "person")
            .map((message) => message.text);
        const notYet = async () =>
          expect(await persons(), "The engine got the message before it was let go").toEqual(sent);
        try {
          await steps(`sending-${size}`, [
            tap({ id: "send" }),
            // After five seconds only the bubble changes. The status line must still say Sending.
            waitFor(
              { id: "outgoing-waiting", text: `${lit(text)}, (Sending|Still sending…)` },
              30_000,
            ),
            // Once, by what the app knows: "Sending", nothing of the bot.
            see({ id: "running", text: "Sending" }),
            see({ id: "running-text", text: "Sending" }),
          ]);
        } catch (error) {
          // A message that went through is why, and said first.
          await notYet();
          throw error;
        }
        expect(link.holding, "The message wasn't held on its way to the engine").toBe(true);
        await notYet();
        await shoot(`sending-${size}`, "dark");
        link.release();
        // Orache stays thinking, but after two minutes the line also says how long it's been quiet.
        const quiet = " · nothing new for (?:[2-9]|[1-9]\\d+) min";
        await picturedSteps(`sending-answered-${size}`, [
          waitFor({ id: "running", text: `Orache, thinking(?:: Thinking${quiet})?\\.` }, 60_000),
          // Acceptance refocuses the composer. Put the keyboard away so the whole line fits at AX5.
          ...(size === "large" ? [] : [tap({ id: "running" }), still]),
          see({ id: "running-text", text: `Thinking(?:${quiet})?` }),
          notSee({ id: "outgoing-waiting" }),
          capture(`sending-thinking-${size}`, "dark"),
        ]);
        // Thinking was seen, so the turn may answer now.
        await engineGoOn(url, credential, orache!);
        await steps(`sending-done-${size}`, [waitGone({ id: "running" }, 240_000)]);
        expect(await status(), "Orache's turn ended without the check's go on").toBe("done");
        // The engine's own record holds each message once.
        sent.push(text);
        expect(await persons()).toEqual(sent);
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
              if (name === "bot-profile" && duoTouchTool)
                scrollDuoUntilVisible("How hard it thinks", "DOWN");
              await pause(900);
              await shoot(`${name}-${posture}`, "dark");
            }
          } finally {
            await reset(() => duoPosture("folded"));
          }
        }
        if (duo) return;
        textSize(largest);
        try {
          if (atLargest?.reveal) await atLargest.reveal();
          else
            await steps(`value-${name}-ax5`, [scrollTo(anchor, "DOWN", SETTINGS_SCROLL_MS), still]);
          await atLargest?.check?.();
          await shoot(`${name}-iphone-ax5`, "dark");
        } finally {
          await reset(() => textSize("large"));
        }
      };

      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Mallow"]));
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
              // Mallow's question can fill Home at this size, with New bot below it.
              scrollTo({ id: "new-bot-open" }, "DOWN", LARGEST_TEXT_SCROLL_MS),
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
        const label = boxes.get("gateway-address-label")![0]!;
        const value = boxes.get("gateway-address")![0]!;
        expect(value.y1).toBeLessThan(label.y2);
        expect(value.x1).toBeGreaterThan(label.x2);
        await take("settings-machine", version, {
          check: async () => {
            const at = await layout();
            const software = at.get("gateway-version-label")![0]!;
            const reported = at.get("gateway-version")![0]!;
            // A selectable system text's box reaches 16 points past its words on each side.
            expect(reported.y1 + 16).toBeGreaterThanOrEqual(software.y2 - 1);
            expect(Math.abs(reported.x1 + 16 - software.x1)).toBeLessThanOrEqual(2);
          },
        });

        await steps("value-open-tasks", [
          navBack(),
          waitFor({ id: "machines" }),
          navBack(),
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }),
          homeRow({ id: `bot-${mallow}` }),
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
        const effort = { id: "profile-effort" };
        await steps("value-bot-profile", [
          navBack(),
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
        await reset(
          () => textSize("large"),
          () => pictures && simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: F-686: iPhone bot actions are the navigation bar's buttons and the Duo lists fill their pane",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      const canReadInner = canUnfold && duoTouchTool;
      if (canReadInner) onTestFinished(stopDuoTouch);
      const home = { id: "home" };
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Clary"]));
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
          await reset(() => duoPosture("folded"));
        }
      };

      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("lists-home", [waitFor(home, 120_000), homeRow({ id: `bot-${clary}` }), still]);
        await take("home-idle", /^Clary(?:,|$)/);
        await steps("lists-bot-tasks", [
          ...openBotTasks(clary!),
          waitFor(tasks),
          waitFor({ id: `task-${lit(key)}` }),
          still,
        ]);
        await take("bot-tasks", new RegExp(`^${lit(title)}`), async () => {
          // The chat beside the list has its own "Clary" in its header.
          const { entries } = await waitForDuoLabels(/^New task$/, /^Routines$/, {
            id: "bot-name",
          });
          const first = entries[0]!.frame;
          const second = entries[1]!.frame;
          const header = entries[2]!.frame;
          expect(first.x + first.width).toBeLessThan(second.x);
          expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(2);
          expect(
            Math.abs(first.x + second.x + second.width - 2 * header.x - header.width),
          ).toBeLessThanOrEqual(2);
        });
        // Folded and on iPhone, New task and Routines are the navigation bar's, not the page's.
        await steps("lists-bot-tasks-bar", [
          see({ text: "New task" }),
          see({ text: "Routines" }),
          notSee(newTask),
          notSee(routines),
        ]);
      } finally {
        await reset(() => pictures && simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-687: iPhone sent files keep the file name, its size and Save together",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const duo = process.env.CLAWTRATE_IOS_FORM === "duo";
      const pictures = await shoot();
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Vetch"]));
      const [vetch] = await engineBots(engine.url, engine.credential, ["Vetch"], ENGINE_NOTER);
      const key = await engineTask(engine.url, engine.credential, vetch!, "Sent file");
      // A file sent from the owner's other client, above the words of the message that carried it.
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
          id: "bot-file-info",
          text: `${lit("field-notes.md")}, [\\d.]+ (?:B|KB|MB)`,
        };
        await steps("value-sent-file", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${vetch}` }),
          ...openBotTasks(vetch!),
          ...tapUntilShown(
            { id: `task-${lit(key)}` },
            { id: "transcript" },
            "Open the sent file task",
          ),
          ...scrollToChat(fileRow, "DOWN", TRANSCRIPT_SCROLL_MS),
        ]);
        const at = await layout();
        const [row, file, save] = ["bot-file", fileRow.id, "bot-file-save"].map(
          (id) => at.get(id)?.[0],
        );
        if (!row || !file || !save)
          throw new Error(
            `The sent file's row, name and Save: ${JSON.stringify([row, file, save])}`,
          );
        expect(file.x1).toBeGreaterThanOrEqual(row.x1);
        expect(save.x1).toBeGreaterThanOrEqual(file.x2);
        expect(save.x2).toBeLessThanOrEqual(row.x2);
        expect(Math.max(file.y2, save.y2)).toBeLessThanOrEqual(row.y2);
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
            await reset(() => duoPosture("folded"));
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
          // The name and size stand above Save in the file's row.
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
        await reset(
          () => pictures && !duo && textSize("large"),
          () => pictures && simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
      if (canUnfold && duoTouchTool) onTestFinished(stopDuoTouch);
      const take = async (name: string, check?: () => Promise<void>) => {
        if (pictures) await shoot(`frame-${name}-${duo ? "folded" : "iphone"}`, "dark");
        if (!canUnfold || (!pictures && !check)) return;
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await pause(1200);
            if (pictures) await shoot(`frame-${name}-${posture}`, "dark");
            await check?.();
          }
        } finally {
          await reset(() => duoPosture("folded"));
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Agrimony"]));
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
      // An added subscription, which Subscriptions can rename.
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
          homeRow({ id: `bot-${agrimony}` }),
          tap(homeBar.search),
          waitFor(searchField()),
          { pressKey: "Enter" },
        ]);
        const boxes = await layout();
        const body = boxes.get("search-results")?.[0];
        const row = boxes.get("search-scope-row")?.[0];
        expect(body).toBeDefined();
        expect(row).toBeDefined();
        const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        expect(shape).toBeDefined();
        // The body is centred and as wide as the window less the inset away from the rail; the scope
        // row runs from the body's edge to the rail.
        expect(Math.abs(body!.x1 + body!.x2 - shape.width)).toBeLessThanOrEqual(2);
        const side =
          shape.bar === "left"
            ? shape.safe.right
            : shape.bar === "right"
              ? shape.safe.left
              : Math.max(shape.safe.left, shape.safe.right);
        expect(Math.abs(body!.x1 - side)).toBeLessThanOrEqual(2);
        const rail = shape.bar === "none" ? 0 : shape.safe[shape.bar];
        expect(Math.abs(row!.x1 - (shape.bar === "left" ? rail : body!.x1))).toBeLessThanOrEqual(2);
        expect(
          Math.abs(row!.x2 - (shape.bar === "right" ? shape.width - rail : body!.x2)),
        ).toBeLessThanOrEqual(2);
        await take("search", async () => {
          if (!duoTouchTool) return;
          // Open, Search is the list beside the chat, whose prompt centres on the rest of the window.
          const {
            screen,
            entries: [scopes, prompt],
          } = await waitForDuoLabels({ id: "search-scopes" }, idleChat);
          const divider = 2 * prompt!.frame.x + prompt!.frame.width - screen.width;
          const open = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
          const start = scopes!.frame.x - (open.bar === "left" ? open.safe.left : 0);
          const end = divider - scopes!.frame.x - scopes!.frame.width;
          expect(Math.abs(start - end), JSON.stringify({ start, end })).toBeLessThanOrEqual(2);
          expect(start).toBeLessThanOrEqual(18);
        });

        // The field stays clear of the scopes when the text size changes mid-search (#8180).
        const close = /^close$/i;
        try {
          textSize("accessibility-extra-extra-extra-large");
          await steps("frame-search-largest", [still]);
          const largest = await layout(close);
          const x = largest.get(String(close))?.[0];
          const scopes = largest.get("search-scope-row")?.[0];
          expect(x).toBeDefined();
          expect(scopes).toBeDefined();
          expect(scopes!.y1).toBeGreaterThanOrEqual(x!.y2);
        } finally {
          await reset(() => textSize("large"));
        }
        // Close leaves Search with the keyboard up, and below with words typed and the keyboard down.
        await steps("frame-search-typed", [
          still,
          tap(searchCancel),
          waitFor({ id: "home" }),
          tap(homeBar.search),
          waitFor(searchField()),
          { inputText: "frame" },
          { pressKey: "Enter" },
          waitFor(searchField("frame")),
        ]);

        // Also capture the other screens that use the frame when pictures were requested.
        if (pictures) {
          await open("machines", [
            tap(searchCancel),
            ...openSettings,
            tap({ id: "gateway-details-open" }),
            waitFor({ id: "machines" }),
          ]);
          await open("machine", [tap({ id: "machine-open" }), waitFor({ id: "gateway-details" })]);
          await steps("frame-return-home", [
            navBack(),
            waitFor({ id: "machines" }),
            navBack(),
            tap({ id: "settings-close" }),
            waitFor({ id: "home" }),
          ]);
          await open("new-bot", [tap({ id: "new-bot-open" }), waitFor({ id: "new-bot" })]);
          await steps("frame-close-new-bot", [tap({ id: "new-bot-close" })]);
        } else {
          await steps("frame-close-search", [tap(searchCancel), waitFor({ id: "home" })]);
        }
        const bot = { id: `bot-${agrimony}` };
        await steps("frame-duplicate", [
          homeRow(bot),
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
          navBack(),
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }),
        ]);
        // The engine keeps no arrangement of the bots, so Home has no Sort and a bot no Move to…:
        // the order editor and the section sheet are a gateway's.
        await open("bot-tasks", [
          homeRow({ id: `bot-${agrimony}` }),
          ...openBotTasks(agrimony!),
          waitFor(tasksPage),
        ]);
        await open("new-task", [tap({ text: "New task" }), waitFor({ id: "new-task" })]);
        await open("bot-profile", [
          navBack("Tasks"),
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
        await steps("frame-profile-back", [navBack("Profile")]);
        if (pictures) {
          await open("profile-files", [
            scrollTo({ id: "profile-files" }, "UP", SETTINGS_SCROLL_MS),
            tap({ id: "profile-files" }),
            waitFor({ id: "bot-files" }),
          ]);
          await steps("frame-profile-files-back", [navBack("Profile")]);
        }
        await open("routines", [
          navBack(),
          waitFor(tasksPage),
          tap({ text: "Routines" }),
          waitFor({ id: "routines-screen" }),
        ]);
        await steps("frame-task-rename", [
          navBack(),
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
          tap({ id: "message-actions" }),
          tap("Select Text"),
          waitFor({ id: "select-text-field" }),
        ]);
        await viewport("select-text", "select-text-frame", "select-text-field", 16);
        await take("select-text");
        await steps("frame-close-selection", [tap({ id: "select-text-done" })]);
        await steps("frame-reply-thread", [
          waitFor({ id: "turn-bot" }, 60_000),
          tap({ id: "message-actions" }),
          waitFor("Reply", 10_000),
          tap("Reply"),
          waitFor({ id: "reply-bar" }, 10_000),
          typeInto("composer-field", "And the logs"),
          // The cover's keyboard can move Send after Maestro reads its position.
          dismissKeyboard,
          still,
          tap({ id: "send" }),
          waitFor(lit("Noted: And the logs"), 120_000),
          // Not the quote: on the folded Duo, with the keyboard up, it is under the header.
          waitFor({ id: "bot-reply-thread" }, 60_000),
          tap({ id: "bot-reply-thread" }),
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
            waitFor(chatMore),
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }),
          ]);
      } finally {
        await reset(() => pictures && simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: on iPhone, Home lists the engine's bots, a chat shows the reply to a message, and Stop stops a running reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada", "Otto"]));
      const [ada, otto] = await engineBots(engine.url, engine.credential, ["Ada", "Otto"]);
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-stop", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${ada}`, text: ".*Ada.*" }),
        homeRow({ id: `bot-${otto}`, text: ".*Otto.*" }),
        capture("engine-home"),
        tap({ id: `bot-${ada}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", "Water the beds"),
        waitFor({ id: "send" }),
        tap({ id: "send" }),
        waitFor(lit(ENGINE_REPLY), 120_000),
        waitGone({ id: "stop" }, 60_000),
        capture("engine-reply"),
        typeInto("composer-field", "And the next one?"),
        tap({ id: "send" }),
        waitFor(lit(ENGINE_WORKING), 120_000),
        waitFor({ id: "stop", text: "Stop Ada" }, 60_000),
        tap({ id: "stop" }),
        waitFor({ text: "Stopped.*Completed actions are not undone\\." }, 120_000),
        notSee({ id: "stop" }),
      ]);
      await shoot("engine-stopped");
    },
  );

  it(
    "#5625: on the engine: on iPhone, a Stop no answer came to says the bot may still be working, and Try again stops that run",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto"]));
      const [otto] = await engineBots(url, credential, ["Otto"]);
      const key = await engineWorking(url, credential, otto!);
      onTestFinished(() => link.release());
      launchThrough();
      await steps("stop-unconfirmed-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto!),
        waitFor({ id: `task-${lit(key)}` }, 30_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "stop", text: "Stop Otto" }, 60_000),
      ]);
      // The Stop never reaches the engine: it is lost with its connection, sent once more on the
      // next one and lost again, and then the app has had no answer to it.
      link.holdFrom("turn.stop");
      await steps("stop-unconfirmed-press", [tap({ id: "stop" })]);
      for (const time of ["first", "again"] as const) {
        await until(`the Stop held, ${time}`, async () => link.holding, 60_000);
        await link.cut();
        link.release();
        if (time === "first") link.holdFrom("turn.stop");
        await link.restore();
      }
      await steps("stop-unconfirmed", [
        waitFor({ text: `.*${lit("Otto may still be working.")}.*` }, 120_000),
        see({ text: `.*${lit("Clawtrate couldn't confirm that it stopped.")}.*` }),
        see({ id: "stop-notice-retry" }),
        see({ id: "stop", text: "Stop Otto" }),
      ]);
      await shoot(`stop-unconfirmed-${phonePosture}`);
      await steps("stop-unconfirmed-again", [
        tap({ id: "stop-notice-retry" }),
        waitFor({ text: "Stopped.*Completed actions are not undone\\." }, 120_000),
        notSee({ id: "stop-notice" }),
        notSee({ id: "stop" }),
      ]);
    },
  );

  it(
    "on the engine: F-011: on iPhone, the system asks for notifications at the first message sent, not at launch, and a second message asks nothing",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Juniper"]));
      const [juniper] = await engineBots(engine.url, engine.credential, ["Juniper"]);
      const push = await standInSender();
      // iOS keeps the answer until the app is deleted.
      reinstall();
      launch({ fresh: true, engine: true, push });
      await steps("notifications-launch", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${juniper}` }),
        tap({ id: `bot-${juniper}` }),
        waitFor({ id: "composer-field" }, 60_000),
        notSee(ASKING),
      ]);
      await picturedSteps("notifications-allowed", [
        typeInto("composer-field", "Water the beds"),
        waitFor({ id: "send" }),
        tap({ id: "send" }),
        waitFor(ASKING, 30_000),
        capture("notifications-ask"),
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
          toNotifications,
          see(lit("Turn on notifications")),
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
        notSee(lit("Turn on notifications")),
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

  // Only a build made with notifications' briefs offers the switch (config/with-briefs.mjs): the
  // iOS workflow makes one for a run started by hand for this check.
  it.skipIf(process.env.EXPO_PUBLIC_CLAWTRATE_BRIEFS !== "1")(
    "on the engine: F-724: on iPhone, Settings offers Show what bots say under Notifications, off until turned on",
    { tags: ["engine"] },
    async () => {
      if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const push = await standInSender();
      reinstall();
      launch({ fresh: true, engine: true, push });
      await steps("notifications-words-off", [
        waitFor({ id: "home" }, 120_000),
        ...openSettings,
        toNotifications,
        tap({ id: "notifications" }),
        waitFor(ASKING, 30_000),
        tap({ text: "Allow" }),
        waitGone(ASKING, 10_000),
        waitFor(lit("Notifications, On"), 20_000),
        tap({ id: "notifications" }),
        waitFor({ id: "notifications-settings" }, 20_000),
        see({ id: "notifications-words" }),
        see(
          lit(
            process.env.EXPO_PUBLIC_CLAWTRATE_WIDGETS === "1"
              ? "Turn on for notification previews, Lock Screen widgets, names in Live Activities and widget updates while the app is closed."
              : "Shows replies, questions and approval requests. Only this phone can read them.",
          ),
        ),
        still,
      ]);
      await shoot("notifications-words-off");
      // The flow's first tap, which on a hosted runner has at times changed nothing. A press the
      // switch took shows at once, so it is made again only when none showed.
      await steps("notifications-words-on", [
        ...tapUntilShown(
          await switchPoint("notifications-words"),
          { id: "notifications-words", checked: true },
          "Turn on Show what bots say",
        ),
        still,
      ]);
      await shoot("notifications-words-on");
    },
  );

  /** A fresh install that allows notifications from Settings, left on Settings. */
  const allowFromSettings = async (name: string) => {
    const push = await standInSender();
    reinstall();
    launch({ fresh: true, engine: true, push });
    await steps(name, [
      waitFor({ id: "home" }, 120_000),
      ...openSettings,
      toNotifications,
      tap({ id: "notifications" }),
      waitFor(ASKING, 30_000),
      tap({ text: "Allow" }),
      waitGone(ASKING, 10_000),
      waitFor(lit("Notifications, On"), 20_000),
    ]);
  };

  it(
    "on the engine: F-789: on iPhone, the Notifications page has a switch for each kind, all on until one is switched off",
    { tags: ["engine"] },
    async () => {
      if (!env.engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      await allowFromSettings("notification-kinds-allow");
      await picturedSteps("notification-kinds-back", [
        tap({ id: "notifications" }),
        waitFor({ id: "notifications-settings" }, 20_000),
        see({ id: "notifications-finished" }),
        see({ id: "notifications-question" }),
        see({ id: "notifications-approval" }),
        see({ id: "notifications-failed" }),
        scrollTo({ id: "notifications-routine" }, "DOWN", SETTINGS_SCROLL_MS),
        see(lit("When a routine's run ends with a reply.")),
        still,
        capture("notification-kinds-on"),
        scrollTo({ id: "notifications-finished" }, "UP", SETTINGS_SCROLL_MS),
        tap({ id: "notifications-finished" }),
        still,
        capture("notification-kinds-finished-off"),
        navBack(),
        waitFor(lit("Notifications, On"), 20_000),
      ]);
    },
  );

  it(
    "on the engine: F-795: on iPhone, a bot's profile has a Notifications switch once notifications are on, on until switched off",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Juniper"]));
      const [juniper] = await engineBots(engine.url, engine.credential, ["Juniper"]);
      await allowFromSettings("bot-notifications-allow");
      const toggle = { id: "bot-notifications" };
      await picturedSteps("bot-notifications-off", [
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }),
        homeRow({ id: `bot-${juniper}` }),
        ...openBotTasks(juniper!),
        waitFor({ id: `bot-tasks-${juniper}` }, 20_000),
        tap({ id: "bot-name", text: "Juniper" }),
        waitFor({ id: "bot-profile" }, 20_000),
        scrollTo(toggle, "DOWN", SETTINGS_SCROLL_MS),
        see(lit("On this iPhone.")),
        still,
        capture("bot-notifications-on"),
        tap(toggle),
        still,
      ]);
      await shoot("bot-notifications-off");
    },
  );

  it(
    "on the engine: #3599: on iPhone, a bot's profile has the Mac's settings sections in order, Instructions first, with each moved row once and in its own section",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Juniper"]));
      const [juniper] = await engineBots(engine.url, engine.credential, ["Juniper"]);
      // Notifications has its section only once iOS lets them. The Duo's iOS 27 Simulators don't
      // start the notification service (#2868): there the profile has every other section.
      const expected = isDuo
        ? PROFILE_SECTION_IDS.filter((id) => id !== "bot-notifications")
        : PROFILE_SECTION_IDS;
      if (isDuo) launch({ fresh: true, engine: true });
      else await allowFromSettings("3599-allow");
      await steps("3599-profile", [
        ...(isDuo ? [] : [tap({ id: "settings-close" })]),
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${juniper}` }),
        ...openBotTasks(juniper!),
        waitFor({ id: `bot-tasks-${juniper}` }, 20_000),
        tap({ id: "bot-name", text: "Juniper" }),
        waitFor({ id: "bot-profile" }, 20_000),
        scrollTo({ id: "profile-section-Instructions" }, "DOWN", SETTINGS_SCROLL_MS),
        // Below the folded Duo's screen, and there once the instructions are read.
        scrollTo({ id: "profile-AGENTS.md" }, "DOWN", SETTINGS_SCROLL_MS),
        still,
      ]);
      await shoot("3599-sections-top");
      // Screen by screen down the profile: each screen's marks and rows in order, each once.
      const seen = new Set<string>();
      for (let page = 0; page < 15 && seen.size < expected.length; page++) {
        if (page > 0)
          await steps(`3599-page-${page}`, [
            { swipe: { start: "50%,70%", end: "50%,40%", duration: 500 } },
            still,
          ]);
        const at = await layout();
        expect(sectionOrderProblems(at), `screen ${page}`).toEqual([]);
        for (const id of expected) if (at.has(id)) seen.add(id);
      }
      expect(expected.filter((id) => !seen.has(id))).toEqual([]);
      await shoot("3599-sections-end");
      if (!canUnfold) return;
      // The open Duo draws the same profile, in the same order, on its inner display.
      try {
        await duoPosture("upright");
        // Unfolding can move the scroll, so any two of the profile's marks and rows will do.
        const open = await until("the profile on the Duo's inner display", async () => {
          const { entries } = duoEntries(/^/);
          const at = new Map(
            PROFILE_SECTION_IDS.map((id) => [
              id,
              entries.filter((e) => e.uniqueId === id).map((e) => ({ y1: e.frame.y })),
            ]),
          );
          return [...at.values()].filter((boxes) => boxes.length > 0).length >= 2 ? at : null;
        });
        expect(sectionOrderProblems(open)).toEqual([]);
        await shoot("3599-sections-upright");
      } finally {
        await reset(() => duoPosture("folded"));
      }
    },
  );

  it(
    "on the engine: F-791: on iPhone, Settings offers Update engine when a newer engine is out, and an engine not installed from a release says why it didn't update",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own, whose update program offers a newer engine: the shared
      // one, run from source, offers none.
      const behind = await serveBehindEngine();
      onTestFinished(() => behind.close());
      await engineBots(behind.url, behind.credential, ["Pip"]);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      process.env.CLAWTRATE_IOS_ENGINE = behind.url;
      process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = behind.credential;
      try {
        launch({ fresh: true, engine: true });
      } finally {
        process.env.CLAWTRATE_IOS_ENGINE = shared.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
      }
      await picturedSteps("engine-update-running", [
        waitFor({ id: "home" }, 120_000),
        ...openSettings,
        waitFor(
          {
            id: "engine-update-open",
            text: `${lit("Update Clawtrate on ")}.*${lit(`, ${ENGINE_NEWEST}`)}`,
          },
          30_000,
        ),
        still,
        capture("engine-update-offer", "dark"),
        tap({ id: "engine-update-open" }),
        waitFor(
          {
            id: "engine-update-title",
            text: `${lit(`Clawtrate ${ENGINE_NEWEST} is available for `)}.*`,
          },
          20_000,
        ),
        see({
          id: "engine-update-line",
          text: lit(
            "This usually takes about a minute. With a long chat history it can take longer.",
          ),
        }),
        see({ id: "engine-update-start", text: `${lit("Update Clawtrate on ")}.*` }),
        still,
        capture("engine-update-ready", "dark"),

        // Hold the engine's answer until the in-progress sheet has been read, including
        // across a change of display. The app never gets an invented percentage or timeout.
        tap({ id: "engine-update-start" }),
        waitFor({ id: "engine-update-title", text: `${lit("Updating Clawtrate on ")}.*` }, 30_000),
        see({ id: "engine-update-line", text: lit("Downloading and checking the new version.") }),
        notSee({ id: "engine-update-start" }),
      ]);
      await shootPostures("engine-update-running");
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      behind.finishUpdate();
      // The stand-in refuses the update as an engine not installed from a release would.
      await picturedSteps("engine-update-seen", [
        waitFor(
          { id: "engine-update-title", text: `${lit("Couldn't update Clawtrate on ")}.*` },
          60_000,
        ),
        see({
          id: "engine-update-line",
          text: `${lit("Clawtrate on ")}.*${lit(" wasn't installed from a release, so update it the way it was installed.")}`,
        }),
        notSee({ id: "engine-update-again" }),
        still,
        capture("engine-update-not-packaged", "dark"),

        // Seen, the end is put away with the sheet, and with it the row.
        tap({ id: "engine-update-close" }),
        waitGone({ id: "engine-update-open" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: #4647: on iPhone, a phone that joins with a code from the engine's computer waits for a yes, and once in it lets a new device in",
    { tags: ["engine"] },
    async () => {
      // An engine of this check's own whose switch has a device wait: the shared one lets each in.
      const at = await serveJoinEngine();
      onTestFinished(() => at.close());
      launch({ fresh: true, engine: "joined" });
      await steps("join-wait-welcome", [
        waitFor({ id: "welcome" }, 120_000),
        tap({ id: "paste-setup-code" }),
        waitFor({ id: "setup-code-field" }),
      ]);
      const link = await at.link();
      await withSetupCode("join-wait", link, () =>
        picturedSteps("join-wait", [
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          waitFor({ id: "setup-code-waiting" }, 30_000),
          see(lit("Waiting for your yes on another device.")),
          see(lit("No other device? Run this in Terminal on your bots' computer:")),
          see({ id: "setup-code-command", text: lit(JOIN_COMMAND) }),
          see({ id: "setup-code-waiting-cancel" }),
          still,
          capture("join-waiting"),
        ]),
      );
      // The phone already in says yes, and this one is let in.
      await at.letIn();
      await steps("join-let-in", [waitFor({ id: "home" }, 120_000)]);

      // Now this phone is asked about the next device that waits, and lets it in.
      const joined = at.join("Studio laptop");
      await picturedSteps("join-asked", [
        waitFor({ text: lit("Let a new device in?") }, 60_000),
        see({
          text: `${lit("It calls itself “Studio laptop”. It asked on ")}.+${lit(". If that wasn't you, say no.")}`,
        }),
        see({ text: "No" }),
        still,
        capture("join-asked"),
        tap({ text: "Let it in" }),
        waitGone({ text: lit("Let a new device in?") }, 20_000),
      ]);
      expect(await joined).toBe(true);
    },
  );

  /** What the checks on a Mac's two engines share, their steps and pictures named `name`. */
  const twoEngines = (name: string) => {
    const step = (what: string, posture: string = phonePosture) => `${name}-${what}-${posture}`;
    const postures = canUnfold ? (["upright", "wide"] as const) : [];
    return {
      step,
      postures,
      /** Joins an engine by a code, `through` another address if one is given. */
      join: async (
        tag: string,
        { url, credential, through }: { url: string; credential: string; through?: string },
      ) => {
        // The code is good for five minutes, so it's made once the screen for it is up.
        await steps(`${name}-paste-${tag}`, [
          waitFor({ id: "paste-setup-code" }, 120_000),
          tap({ id: "paste-setup-code" }),
          waitFor({ id: "setup-code-field" }),
        ]);
        const link = await engineLink(url, credential, through);
        await withSetupCode(`${name}-join-${tag}`, link, () =>
          steps(`${name}-join-${tag}`, [
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
            waitFor({ id: "home" }, 120_000),
          ]),
        );
      },
      /** The screen in view, on the open Duo too, once `seen` is there, then folded again. */
      everywhere: async (what: string, ...seen: DuoTarget[]) => {
        await shoot(step(what), "dark");
        for (const posture of postures) {
          await duoPosture(posture);
          await waitForDuoLabels(...seen);
          await shoot(step(what, posture), "dark");
        }
        if (postures.length > 0) await duoPosture("folded");
      },
    };
  };

  it(
    "#6407: on the engine: on iPhone and iPhone Duo, Software update says that the Clawtrate app on a Mac updates the Mac's own engine, with the Mac alone or beside its other engine, also while it is away, and in the sheet from a line that says it is too old",
    { tags: ["engine"], timeout: 60 * 60_000 },
    async () => {
      const at = await serveTwoEngines();
      onTestFinished(() => at.close());
      // As an engine from before the run time limit would, so that its page offers Update.
      const old = await engineWithout(at.app.url, "turnLimitMinutes");
      onTestFinished(() => old.close());
      const name = TWO_ENGINES_COMPUTER;
      const open = `${name}, ${WHILE_OPEN}`;
      const { join, step, everywhere } = twoEngines("app-updates");
      const said = updatedByApp(` on ${name}`);
      const line = { id: "engine-update-row-line", text: lit(said) };
      const computers = { id: "gateway-details-open" };
      const limit = { id: "turn-limit-open" };
      const then = { id: "engine-update-line", text: lit(UPDATE_THE_APP) };
      const largest = "accessibility-extra-extra-extra-large";
      // At the largest text size a row can be taller than the space for it, so it is found by a
      // part of it and brought to the middle.
      let atLargest = false;
      const down = (to: Selector): Step =>
        atLargest
          ? {
              scrollUntilVisible: {
                element: to,
                direction: "DOWN",
                timeout: LARGEST_TEXT_SCROLL_MS,
                visibilityPercentage: 10,
                centerElement: true,
              },
            }
          : scrollTo(to, "DOWN", SETTINGS_SCROLL_MS);
      /** A computer's row by its whole name, so that one engine is never taken for the other. */
      const row = (label: string) => ({
        id: "machine-open.*",
        text: `[\\s\\S]*${lit(label)}(?!, ${lit(WHILE_OPEN)})[\\s\\S]*`,
      });
      /** From a fresh start of the app, the page of the computer called `label`. */
      const openPage = (label: string) => {
        launch({ engine: "joined" });
        return [
          waitFor({ id: "home" }, 120_000),
          ...openSettings,
          down(computers),
          still,
          tap(computers),
          waitFor({ id: "add-machine" }, 20_000),
          down(row(label)),
          still,
          tap(row(label)),
          waitFor({ id: "gateway-details" }, 20_000),
          still,
        ];
      };
      const saysSo = () => [down(line), notSee({ id: "engine-update-open" }), still];
      /** The sheet from the run time limit's page, for the one computer paired. */
      const openSheet = () => {
        launch({ engine: "joined" });
        return [
          waitFor({ id: "home" }, 120_000),
          ...openSettings,
          down(limit),
          still,
          tap(limit),
          down({ id: "engine-update-here" }),
          still,
          tap({ id: "engine-update-here" }),
          waitFor({ id: "engine-update-title", text: lit(said) }, 20_000),
          see({ id: "engine-update-close" }),
          notSee({ id: "engine-update-check" }),
          still,
        ];
      };

      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        // The app's own engine alone: the Mac's name has no addition.
        launch({ fresh: true, engine: "joined" });
        await join("app", { ...at.app, through: old.host });
        await steps(step("alone"), [...openPage(name), ...saysSo()]);
        await everywhere("alone", computers);
        await steps(step("sheet"), [...openSheet(), see(then)]);
        await everywhere("sheet", new RegExp(`^${lit(said)}$`));

        // Beside the Mac's other engine, which is still asked and keeps its button.
        launch({ engine: "joined" });
        await steps(step("add"), [
          waitFor({ id: "home" }, 120_000),
          ...openSettings,
          down(computers),
          still,
          tap(computers),
          waitFor({ id: "add-machine" }, 20_000),
          tap({ id: "add-machine" }),
        ]);
        await join("background", at.background);
        await steps(step("beside"), [...openPage(open), ...saysSo()]);
        await everywhere("beside", computers);
        await steps(step("background"), [
          ...openPage(name),
          down({ id: "engine-update-open" }),
          notSee(line),
          still,
        ]);
        await everywhere("background", computers);

        // Clawtrate closes on the Mac, and the iPhone app starts afresh.
        await old.close();
        await steps(step("away"), [...openPage(open), ...saysSo()]);
        await everywhere("away", computers);

        // Last, the app's own engine alone again, at the largest text size.
        const again = await engineWithout(at.app.url, "turnLimitMinutes");
        onTestFinished(() => again.close());
        launch({ fresh: true, engine: "joined" });
        await join("again", { ...at.app, through: again.host });
        textSize(largest);
        atLargest = true;
        await steps(step("alone-largest"), [...openPage(name), ...saysSo()]);
        await shoot(step("alone-largest"), "dark");
        await steps(step("sheet-largest"), openSheet());
        await shoot(step("sheet-largest"), "dark");
        // The sheet's second sentence is under its lower edge there.
        await steps(step("sheet-largest-end"), [down(then), still]);
        await shoot(step("sheet-largest-end"), "dark");
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
          ...(canUnfold ? [() => duoPosture("folded"), stopDuoTouch] : []),
        );
      }
    },
  );

  it(
    "#4280: on the engine: on iPhone and iPhone Duo, a Mac's two engines with one long name are told apart beside a bot, in its chat's title, where a new bot lives, in Settings' computer menu and on each one's page",
    { tags: ["engine"], timeout: 60 * 60_000 },
    async () => {
      const at = await serveTwoEngines();
      onTestFinished(() => at.close());
      const name = TWO_ENGINES_COMPUTER;
      const open = `${name}, ${WHILE_OPEN}`;
      const newBotTitle = "Where should the new bot live?";
      const computers = { id: "gateway-details-open" };
      const menu = { id: "settings-computer" };
      const page = { id: "gateway-details" };
      const fullName = { id: "machine-full-name" };
      const forget = { id: "forget-computer" };
      const forgetTitle = MACHINE_WORDS.forgetTitle(`${name} (${WHILE_OPEN})`);
      const engines = [
        { ...at.background, tag: "background", bot: "Fern", label: name },
        { ...at.app, tag: "app", bot: "Moss", label: open },
      ];
      /** A computer's row: its name, then more, and never the other engine's. */
      const row = (label: string) => ({
        id: "machine-open-.*",
        text: `[\\s\\S]*${lit(label)}(?!, ${lit(WHILE_OPEN)})[\\s\\S]*`,
      });
      const whole = (text: string) => new RegExp(`^(?:${text})$`);
      const { join, step, postures, everywhere } = twoEngines("two-engines");
      const home = [waitFor({ id: "home" }, 120_000), still];
      const choices = [{ text: lit(name) }, { text: lit(open) }];
      /** Presses the first of `targets` that the open Duo shows, where it is. */
      const pressDuo = async (...targets: DuoTarget[]) => {
        const { x, y, width, height } = await until("what to press on the open Duo", async () => {
          const [entry] = targets.flatMap((target) => duoEntries(target).entries);
          return entry?.frame ?? null;
        });
        tapDuo({ point: { x: Math.round(x + width / 2), y: Math.round(y + height / 2) } });
      };

      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: "joined" });
        await join("background", engines[0]!);
        await steps("two-engines-add", [
          still,
          ...openSettings,
          scrollTo(computers, "DOWN", SETTINGS_SCROLL_MS),
          tap(computers),
          waitFor({ id: "add-machine" }, 20_000),
          tap({ id: "add-machine" }),
        ]);
        await join("app", engines[1]!);

        const bots = await Promise.all(
          engines.map(async (engine) => {
            const [id] = await engineBots(engine.url, engine.credential, [engine.bot]);
            const [main] = await engineTasks(engine.url, engine.credential, id!);
            return { ...engine, at: { id: `bot-${id}` }, key: main!.key };
          }),
        );
        launch({ engine: "joined" });
        await steps(step("home"), [...home, ...bots.map((bot) => homeRow(bot.at)), still]);
        await everywhere("rows", ...bots.map((bot) => bot.at));

        // The system's sheet: each engine is one of its buttons.
        await steps(step("choose"), [
          tap({ id: "new-bot-open" }),
          waitFor(lit(newBotTitle), 20_000),
          ...choices.map((choice) => see(choice)),
          still,
        ]);
        await shoot(step("choose"), "dark");
        await steps(step("choose-cancel"), [
          tap("Cancel"),
          waitGone(lit(newBotTitle), 10_000),
          ...openSettings,
          // Settings opens at its top, where the menu is.
          waitFor(menu, 20_000),
          still,
          tap(menu),
          ...choices.map((choice) => waitFor(choice, 10_000)),
          still,
        ]);
        await shoot(step("menu"), "dark");
        // On the open Duo each is opened there, and goes with the app: nothing there is put away.
        for (const posture of postures) {
          launch({ engine: "joined" });
          await steps(step("choose-home", posture), home);
          await duoPosture(posture);
          await pressDuo({ id: "new-bot-open" }, /^New bot$/);
          await waitForDuoLabels(
            whole(lit(newBotTitle)),
            ...choices.map(({ text }) => whole(text)),
          );
          await shoot(step("choose", posture), "dark");
          await duoPosture("folded");
          launch({ engine: "joined" });
          await steps(step("menu-settings", posture), [
            ...home,
            ...openSettings,
            waitFor(menu),
            still,
          ]);
          await duoPosture(posture);
          await pressDuo(menu, /^Settings for\b/);
          await waitForDuoLabels(...choices.map(({ text }) => whole(text)));
          await shoot(step("menu", posture), "dark");
          await duoPosture("folded");
        }

        launch({ engine: "joined" });
        await steps(step("computers"), [
          ...home,
          ...openSettings,
          scrollTo(computers, "DOWN", SETTINGS_SCROLL_MS),
          still,
          tap(computers),
          ...engines.map(({ label }) => waitFor(row(label), 20_000)),
          still,
        ]);
        await everywhere("computers", ...engines.map(({ label }) => whole(row(label).text)));
        // The open Duo has the list beside the page: it goes back only once folded.
        await steps(step("page-background"), [
          still,
          tap(row(name)),
          waitFor(page, 20_000),
          notSee(fullName),
          still,
        ]);
        await everywhere("page-background", computers);
        await steps(step("page-app"), [
          still,
          navBack(),
          waitFor(row(open), 20_000),
          still,
          tap(row(open)),
          waitFor(page, 20_000),
          see({ id: fullName.id, text: lit(open) }),
          still,
        ]);
        await everywhere("page-app", computers, fullName);
        // Forget asks first, and says which engine. Cancel keeps it: its bot's chat opens below.
        // The page can end with the button half under the screen's bottom edge, where Maestro counts it
        // as wholly on screen but a tap misses it. One more swipe brings it up.
        await steps(step("forget-row"), [
          scrollTo(forget, "DOWN", SETTINGS_SCROLL_MS),
          still,
          { swipe: { start: "50%,70%", end: "50%,40%", duration: 500 } },
          still,
        ]);
        await shoot(step("forget-row"), "dark");
        await steps(step("forget"), [
          tap(forget),
          waitFor(lit(forgetTitle), 20_000),
          see({ text: "Cancel", enabled: true }),
          still,
        ]);
        await shoot(step("forget"), "dark");
        await steps(step("forget-cancel"), [
          tap("Cancel"),
          waitGone(lit(forgetTitle), 10_000),
          see(forget),
        ]);

        for (const bot of bots) {
          const title = lit(`${bot.bot}, ${bot.label}`);
          launch({ engine: "joined" });
          await steps(step(`title-${bot.tag}`), [
            ...home,
            homeRow(bot.at),
            still,
            tap(bot.at),
            waitFor({ id: "title-pill", text: title }, 30_000),
            still,
          ]);
          // A chat's title is tall only until its first message.
          await everywhere(`title-${bot.tag}`, whole(title));
          await engineSend(bot.url, bot.credential, bot.key, "Water the beds");
          await steps(step(`title-compact-${bot.tag}`), [
            waitFor(said(ENGINE_REPLY), 60_000),
            still,
          ]);
          await everywhere(`title-compact-${bot.tag}`, whole(title));
        }
      } finally {
        await reset(
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
          ...(canUnfold ? [() => duoPosture("folded"), stopDuoTouch] : []),
        );
      }
    },
  );

  it(
    "on the engine: F-046: on iPhone, a bot moves to a machine from Where it works, its chat says while that machine is away and a run cut off there, and back from a removed machine it chooses a subscription here",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own with a machine joined: the shared one runs no turns on another.
      const at = await serveMachineEngine();
      onTestFinished(() => at.close());
      const [pip] = (await engineBots(at.url, at.credential, ["Pip"])) as [string];
      const [main] = await engineTasks(at.url, at.credential, pip);
      const kept = () => engineWorksOn(at.url, at.credential, pip);
      const W = WORKS_ON_WORDS;
      // The app is the engine's owner, on another device: it names the engine's computer.
      const here = ENGINE_COMPUTER;
      const open = (fresh: boolean) => {
        process.env.CLAWTRATE_IOS_ENGINE = at.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = at.credential;
        try {
          launch({ fresh, engine: true });
        } finally {
          process.env.CLAWTRATE_IOS_ENGINE = shared.url;
          process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
        }
      };
      // The system's menu reads as one button: its name, then where the bot works.
      const worksOn = (machine: string) => ({ id: "works-on", text: `${W.row}, ${lit(machine)}` });
      const sheetChoice = (agent: string, name: string, where: string) => ({
        id: `move-bot-choice-${agent}`,
        text: `${name}${lit(`, ${W.signedInOn(where)}, Selected`)}`,
      });
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        open(true);
        await picturedSteps("engine-works-on-move", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${pip}` }),
          ...openBotTasks(pip),
          tap({ id: "bot-name", text: "Pip" }),
          waitFor({ id: "bot-profile" }, 20_000),
          // Runs on is the section's last row: both of its rows are in view once it is.
          scrollTo({ id: "profile-runs-on" }, "DOWN", SETTINGS_SCROLL_MS),
          see(worksOn(computerLabel(here))),
          // On this engine's computer it runs on a subscription here, by its name.
          see({ id: "profile-runs-on", text: `${lit(`${RUNS_ON_WORDS.row}, `)}[^,]+` }),
          tap({ id: "works-on" }),
          // The menu's items carry no id: each is a machine's name over its note, which iOS may
          // read with the name or on its own.
          waitFor({ text: `${lit(ENGINE_MACHINE)}[\\s\\S]*` }),
          see({ text: `(?:${lit(ENGINE_MACHINE)}[\\s\\S]*)?${lit(W.connected)}` }),
          see({ text: `(?:${lit(computerLabel(here))}[\\s\\S]*)?${lit(W.home)}` }),
          still,
          capture("engine-works-on-menu", "dark"),
          tap({ text: `${lit(ENGINE_MACHINE)}[\\s\\S]*` }),
          // Only Claude Code is signed in there, so it is chosen already; Codex here never is.
          waitFor({ id: "move-bot-title", text: lit(W.moveTitle("Pip", ENGINE_MACHINE)) }, 20_000),
          see(sheetChoice("claude", lit("Claude Code"), ENGINE_MACHINE)),
          notSee({ id: "move-bot-choice-codex" }),
          see({ id: "move-bot-confirm", text: lit(W.moveTo(ENGINE_MACHINE)), enabled: true }),
          still,
          capture("engine-works-on-sheet", "dark"),
        ]);
        expect(await kept()).toEqual({ worksOn: null, needsSubscription: false });
        await picturedSteps("engine-works-on-moved", [
          tap({ id: "move-bot-confirm" }),
          waitGone({ id: "move-bot" }, 30_000),
          waitFor(worksOn(ENGINE_MACHINE), 30_000),
          // The note is under Runs on, past the folded Duo's edge.
          scrollTo({ id: "moved-note", text: lit(W.movedNote("Pip", ENGINE_MACHINE)) }, "DOWN"),
          see({
            id: "profile-runs-on",
            text: lit(`${RUNS_ON_WORDS.row}, Claude Code, ${W.signedInOn(ENGINE_MACHINE)}`),
          }),
          still,
          capture("engine-works-on-moved", "dark"),
        ]);
        expect(await kept()).toEqual({ worksOn: at.machineId, needsSubscription: false });

        // A run there, cut off by its machine going: the engine's line, and nothing to press.
        open(false);
        await steps("engine-works-on-running", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${pip}` }),
          still,
          tap({ id: `bot-${pip}` }),
          waitFor({ id: "composer-field" }, 60_000),
          typeInto("composer-field", "Water the beds"),
          tap({ id: "send" }),
          waitFor(lit(MACHINE_SAYS), 120_000),
          waitFor({ id: "stop" }, 60_000),
        ]);
        await at.drop();
        await picturedSteps("engine-works-on-away", [
          waitFor({ id: "stop-note", text: lit(cutOffLine("Pip", ENGINE_MACHINE)) }, 120_000),
          notSee({ id: "stop" }),
          waitFor(
            {
              id: "status-strip-text",
              text: `${lit(`${W.notConnected(ENGINE_MACHINE)} · ${W.seen("")}`)}.+`,
            },
            60_000,
          ),
          notSee({ id: "status-strip-action" }),
          still,
          capture("engine-works-on-cut-off", "dark"),
          // A message sent now waits for the machine, and Home says the task waits.
          typeInto("composer-field", "And the roses?"),
          tap({ id: "send" }),
          // The message is read whole, its caption after its words.
          waitFor(
            {
              id: "outgoing-waiting",
              text: lit(`And the roses?, ${W.waitingFor(ENGINE_MACHINE)}`),
            },
            60_000,
          ),
          still,
          capture("engine-works-on-waiting", "dark"),
          navBack("Home"),
          homeRow({ id: `recent-${main!.key}`, text: `${lit(`Pip, ${W.waiting}`)}.*` }),
          still,
          capture("engine-works-on-home", "dark"),
        ]);

        // Its machine removed, the bot is back here with no subscription chosen: Send waits for one.
        await at.remove();
        await until("the bot back from its machine", async () => (await kept()).needsSubscription);
        await picturedSteps("engine-works-on-choose", [
          still,
          tap({ id: `recent-${main!.key}` }),
          waitFor({ text: lit(W.needsSubscription("Pip", here)) }, 60_000),
          waitFor({
            id: "outgoing-waiting",
            text: lit(
              "And the roses?, That computer is no longer in your list. Edit this message to send it where the bot works now, or cancel it.",
            ),
          }),
          typeInto("composer-field", "Now the beans"),
          see({ id: "send", enabled: false }),
          still,
          capture("engine-works-on-needs", "dark"),
          tap({ id: "needs-subscription-choose" }),
          waitFor({ id: "move-bot-title", text: lit(RUNS_ON_WORDS.sheetTitle("Pip")) }, 20_000),
          // Several subscriptions here, and the one it ran on there is none of them: nothing is
          // chosen until one is picked.
          see({ id: "move-bot-choice-codex", text: `[^,]+${lit(`, ${W.signedInOn(here)}`)}` }),
          see({ id: "move-bot-confirm", enabled: false }),
          still,
          capture("engine-works-on-choose-sheet", "dark"),
          tap({ id: "move-bot-choice-codex" }),
          waitFor(sheetChoice("codex", "[^,]+", here), 10_000),
          tap({ id: "move-bot-confirm", enabled: true }),
          waitGone({ id: "move-bot" }, 30_000),
          waitGone({ id: "needs-subscription-line" }, 30_000),
          see({ id: "send", enabled: true }),
        ]);
        expect(await kept()).toEqual({ worksOn: null, needsSubscription: false });
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: #5616: on iPhone, a bot that asks before changes moves to Kiro only after its question, and its profile then says Kiro decides this itself in the switch's place",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own with Kiro here, and a machine joined so Runs on shows.
      const at = await serveMachineEngine({ kiro: true });
      onTestFinished(() => at.close());
      const [pip] = (await engineBots(at.url, at.credential, ["Pip"])) as [string];
      const kept = () => engineBotAgent(at.url, at.credential, pip);
      expect(await kept()).toEqual({ agent: "codex", permissions: "ask" });
      const question = lit(DECIDES_WORDS.title("Pip", "Kiro"));
      process.env.CLAWTRATE_IOS_ENGINE = at.url;
      process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = at.credential;
      try {
        launch({ fresh: true, engine: true });
      } finally {
        process.env.CLAWTRATE_IOS_ENGINE = shared.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
      }
      await picturedSteps("engine-decides-itself-question", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${pip}` }),
        ...openBotTasks(pip),
        tap({ id: "bot-name", text: "Pip" }),
        waitFor({ id: "bot-profile" }, 20_000),
        scrollTo({ id: "bot-ask-first" }, "DOWN", SETTINGS_SCROLL_MS),
        scrollTo({ id: "profile-runs-on" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "profile-runs-on" }),
        waitFor({ id: "move-bot-title", text: lit(RUNS_ON_WORDS.sheetTitle("Pip")) }, 20_000),
        tap({ id: "move-bot-choice-kiro" }),
        tap({ id: "move-bot-confirm", enabled: true }),
        waitFor(question, 10_000),
        see(lit(DECIDES_WORDS.text("Kiro"))),
        still,
        capture("engine-decides-itself-question", "light"),
      ]);
      // Asked, and not yet answered: nothing changed.
      expect(await kept()).toEqual({ agent: "codex", permissions: "ask" });
      await picturedSteps("engine-decides-itself-row", [
        tap(lit(DECIDES_WORDS.change("Kiro"))),
        waitGone({ id: "move-bot" }, 30_000),
        scrollTo({ id: "bot-decides-itself", text: lit(DECIDES_WORDS.row("Kiro")) }, "UP"),
        see(lit(ASK_FIRST_LABEL)),
        notSee({ id: "bot-ask-first" }),
        still,
        capture("engine-decides-itself-row", "light"),
      ]);
      // The setting stays, to count again on an agent held to it.
      expect(await kept()).toEqual({ agent: "kiro", permissions: "ask" });
    },
  );

  it(
    "on the engine: F-017 jobs: on iPhone, a bot's job shows beside its name on Home only when it fits whole, and Recent shows the task's reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto", "Pip"]));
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
        // Otto's row, with the task, comes first, and Pip's under it.
        homeRow({ id: `bot-${pip}` }),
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
          homeRow({ id: `bot-label-${otto}`, text: "Tidies the media box and checks backups" }),
          // Recent is above the bots, and at this size a screen or more above them.
          scrollTo(
            { id: `recent-preview-${garden}`, text: lit(ENGINE_REPLY) },
            "UP",
            LARGEST_TEXT_SCROLL_MS,
          ),
        ]);
        await shoot(`engine-home-jobs-largest-${form}`, "dark");
      } finally {
        await reset(() => textSize("large"));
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Ada"]));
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
    onTestFinished(() => engineRemoveBots(url, credential, ["Otto", "Pip"]));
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
        await reset(() => shots && simctlOnce(["ui", env.device, "appearance", "light"]));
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
        homeRow({ id: `bot-${otto}` }),
        tap({ id: `bot-${otto}` }),
        waitFor(chatMore),
        see({ id: "title-pill", text: "Otto" }),
        notSee({ id: `bot-tasks-${otto}` }),
        waitFor(lit("Ask Otto anything, or to put work in a task.")),
        ...chatAction(lit("Other tasks (2)")),
        waitFor({ id: `bot-tasks-${otto}` }),
        notSee({ id: `task-${main.key}` }),
        navBack("Otto"),
        waitFor(chatMore),
        navBack("Home"),
        waitFor({ id: "home" }),
      ]);
      // Opening the bot made no other main conversation.
      const after = await engineTasks(engine.url, engine.credential, otto, 3);
      expect(after.filter((task) => task.isMain).map((task) => task.key)).toEqual([main.key]);
    },
  );

  it(
    "on the engine: F-717: on iPhone, the bot's name in its chat opens its profile with its tasks first, and a task opens from there",
    { tags: ["engine"] },
    async () => {
      const { otto, disk, backup } = await engineGarden();
      const pictures = await shoot();
      const profile = { id: "bot-profile" };
      const row = { id: `profile-task-${lit(disk)}` };
      if (pictures) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-profile-tasks", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${otto}` }),
          tap({ id: `bot-${otto}` }),
          waitFor({ id: "title-pill", text: "Otto" }),
          tap({ id: "title-pill", text: "Otto" }),
          waitFor(profile),
          still,
        ]);
        // Taken before the rows are checked, so the same check on main draws the old profile.
        if (pictures) await shoot(`profile-tasks-${phonePosture}`, "dark");
        await steps("engine-profile-tasks-rows", [
          waitFor(row),
          see({ id: `profile-task-${lit(backup)}` }),
          see({ id: "profile-new-task", text: "New task for Otto" }),
          // The rows under the tasks start with Files.
          see({ id: "profile-files" }),
          notSee({ id: "profile-all-tasks" }),
        ]);
        if (canUnfold) {
          // Unfolding and folding again keeps the profile and its rows.
          try {
            for (const posture of ["upright", "wide"] as const) {
              await duoPosture(posture);
              await steps(`engine-profile-tasks-${posture}`, [
                waitFor(profile),
                waitFor(row),
                still,
              ]);
              if (pictures) await shoot(`profile-tasks-${posture}`, "dark");
            }
          } finally {
            await reset(() => duoPosture("folded"));
          }
          await steps("engine-profile-tasks-folded", [waitFor(profile), waitFor(row)]);
        }
        await steps("engine-profile-task-opens", [
          tap(row),
          waitFor(lit("What is eating the space?"), 30_000),
          notSee(profile),
        ]);
      } finally {
        await reset(() => pictures && simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: on iPhone, a bot's Tasks list opens a task and Back returns to the list, with one task or many",
    { tags: ["engine"] },
    async () => {
      const { otto, pip, disk, backup, trip } = await engineGarden();
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-open-and-back", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        see({ id: "bot-name", text: "Otto" }),
        see({ id: `task-${disk}`, text: `${lit("Disk almost full on the media box")}.*` }),
        see({ id: `task-${backup}`, text: `${lit("Backup check")}.*` }),
        capture("engine-bot-tasks"),
        tap({ id: `task-${disk}` }),
        waitFor({ id: "transcript" }, 20_000),
        see({ id: "title-pill", text: "Otto" }),
        see({ id: "task-line", text: "Disk almost full on the media box" }),
        navBack("Tasks"),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
      // A bot with one task. Its row counts its main conversation too (#2807).
      await steps("engine-single-task", [
        homeRow({ id: `bot-${pip}`, text: "Pip, (.+, )?2 tasks(, .+)?" }),
        ...openBotTasks(pip),
        waitFor({ id: `bot-tasks-${pip}` }, 20_000),
        see({ id: `task-${trip}` }),
        tap({ id: `task-${trip}` }),
        waitFor({ id: "transcript" }, 20_000),
        see({ id: "title-pill", text: "Pip" }),
        navBack("Tasks"),
        waitFor({ id: `bot-tasks-${pip}` }, 20_000),
        see({ id: `task-${trip}` }),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: #5574: on iPhone, the Settled list ends with Show 3 more, which puts the three oldest under the newest 50 and leaves the list where it is",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto"]));
      const [otto] = await engineBots(url, credential, ["Otto"]);
      const keys = await engineSettled(url, credential, otto!, 53);
      const older = { id: "archived-older" };
      const row = (n: number) => ({ id: `archived-task-${keys[n]}` });
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-settled-older", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto!),
        scrollTo({ id: "archived-toggle" }, "DOWN"),
        tap({ id: "archived-toggle" }),
        waitFor(row(0), 20_000),
        scrollTo({ ...older, text: "Show 3 more" }, "DOWN", 60_000),
        see(row(49)),
        notSee({ text: "Showing the 50 most recent." }),
        still,
        capture("engine-settled-older"),
        tap(older),
        waitFor(row(50), 20_000),
        // The rows that were there stay where they were.
        see(row(49)),
        waitGone(older, 20_000),
        scrollTo(row(52), "DOWN"),
        still,
        capture("engine-settled-older-added"),
      ]);
      // At the largest text size the row still ends the list, whole.
      try {
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-settled-older-ax5", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${otto}` }),
          ...openBotTasks(otto!),
          scrollTo({ id: "archived-toggle" }, "DOWN", 120_000),
          tap({ id: "archived-toggle" }),
          waitFor(row(0), 20_000),
          scrollTo({ ...older, text: "Show 3 more" }, "DOWN", 180_000),
          still,
        ]);
        await shoot("engine-settled-older-ax5");
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  // The menu's Settle row, read with the note under it.
  const SETTLE_ROW = "Settle, .*";

  it(
    "on the engine: F-696: on iPhone, a left swipe on a task in a bot's Tasks list shows Archive, which archives it, the line after offers Restore, and the Archived group brings it back",
    { tags: ["engine"] },
    async () => {
      const { otto, backup } = await engineGarden();
      const row = { id: `task-${backup}` };
      const archive = { id: `swipe-settle-${backup}` };
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-task-swiped", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        { longPressOn: row },
        waitFor(SETTLE_ROW, 10_000),
        capture("engine-task-held"),
        closeMenu,
        waitGone("Rename", 10_000),
        { swipe: { from: row, direction: "RIGHT" } },
        waitFor({ ...archive, text: "Settle" }, 10_000),
      ]);
      await shoot("engine-task-swiped");
      // The line goes after the desktop's eight seconds, sooner than a picture in each appearance
      // or the end of a flow takes: it is drawn in dark from within the flow, and the task comes
      // back from the Settled group.
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        await steps("engine-task-archived", [
          tap(archive),
          waitGone(row, 20_000),
          waitFor({ id: "task-notice-restore" }, 20_000),
          see({ id: "task-notice-text", text: lit("Settled “Backup check”") }),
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
        await reset(() => shots && simctlOnce(["ui", env.device, "appearance", "light"]));
      }
      await steps("engine-task-restored", [
        tap({ id: "archived-toggle" }),
        waitFor({ id: `archived-task-${backup}` }, 20_000),
        // A tap on a settled row reopens it and opens its chat.
        tap({ id: `archived-task-${backup}` }),
        waitFor({ id: "transcript" }, 20_000),
        navBack(),
        waitFor(row, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: #3602: a task settles with the circle from Recent and from under its unfolded bot and Undo brings it back, a swipe right settles one from its bot's list, Settled reopens it, and on the open Duo the sidebar's circles settle too",
    { tags: ["engine"] },
    async () => {
      const { otto, disk, backup } = await engineGarden();
      const recent = { id: `recent-${backup}` };
      const circle = { id: `settle-${backup}` };
      const undo = { id: "task-notice-restore" };
      // Tapped, the circle checks; left alone it settles, and the line offers Undo. Drawn in each
      // appearance from a settle of its own: the line goes after eight seconds.
      const settleAndUndo = async (name: string) => {
        const shots = await shoot();
        for (const appearance of shots ? (["light", "dark"] as const) : (["light"] as const)) {
          if (shots) simctlOnce(["ui", env.device, "appearance", appearance]);
          await steps(`${name}-${appearance}`, [
            waitFor(recent, 60_000),
            see(circle),
            ...(shots ? [still] : []),
          ]);
          await shoot(`${name}-circles`, appearance);
          // One flow from the tap to Undo: a flow of its own takes longer to start than the line stays.
          const flow = `${name}-settled-${appearance}`;
          await steps(flow, [
            tap(circle),
            // Each hierarchy read spends part of the eight seconds available to press Undo.
            {
              extendedWaitUntil: {
                visible: { id: "task-notice-text", text: lit("Settled “Backup check”") },
                timeout: 20_000,
              },
            },
            notSee(recent),
            // Maestro writes it only within the flow's own output folder.
            ...(shots ? [{ takeScreenshot: "undo-line" }] : []),
            tap({ ...undo, text: lit("Reopen Backup check") }),
            waitFor(recent, 20_000),
          ]);
          if (shots) {
            const folder = join(import.meta.dirname, "../build/maestro", flow);
            const taken = readdirSync(folder, { recursive: true, encoding: "utf8" }).find((file) =>
              file.endsWith("undo-line.png"),
            );
            if (!taken) throw new Error(`No picture of the settle's line in ${folder}.`);
            await shoot(`${name}-undo`, appearance, join(folder, taken));
          }
        }
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      };
      launch({ fresh: true, engine: true });
      await steps("engine-settle-home", [waitFor({ id: "home" }, 120_000)]);
      await settleAndUndo("engine-settle-recent");

      const row = { id: `task-${disk}` };
      await picturedSteps("engine-settle-reopen", [
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }, 20_000),
        waitFor(row, 20_000),
        // How far the swipe goes depends on the screen's width: past most of the row it is a full
        // swipe, which settles as it lets go; short of that it opens Settle, which is tapped.
        { swipe: { from: row, direction: "RIGHT" } },
        { tapOn: { id: `swipe-settle-${disk}`, optional: true } },
        waitGone(row, 20_000),
        scrollTo({ id: "archived-toggle" }, "DOWN"),
        still,
        // The line with Undo stays for eight seconds, floating over the list's foot: the taps below
        // don't wait for it to go, and its going moves nothing they are on their way to (#4820).
        tap({ id: "archived-toggle" }),
        waitFor({ id: `archived-task-${disk}` }, 20_000),
        see({ id: "archived-count", text: "1" }),
        capture("engine-settled-group"),
        still,
        tap({ id: `archived-task-${disk}` }),
        // Evidence only: Maestro keeps a picture and its tree of an optional step that finds nothing,
        // and nothing has this id. A refusal's line is gone before the wait below ends.
        {
          extendedWaitUntil: {
            visible: { id: "screen-after-reopen-tap" },
            timeout: 1_000,
            optional: true,
            label: "Keep the screen a second after the tap",
          },
        },
        waitFor({ id: "transcript" }, 20_000),
        navBack(),
        scrollTo(row, "UP"),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ]);

      // Under its bot's chevron on Home, the task has a circle of its own.
      const toggle = { id: `chats-toggle-${otto}` };
      const unfolded = { id: `home-chat-${disk}` };
      const unfoldedCircle = { id: `home-settle-${disk}` };
      await picturedSteps("engine-settle-unfolded-complete", [
        homeRow(toggle),
        tap(toggle),
        homeRow(unfoldedCircle),
        still,
        capture("engine-settle-unfolded"),
        tap(unfoldedCircle),
        waitGone(unfolded, 20_000),
        waitFor(undo, 20_000),
        see({ id: "task-notice-text", text: lit("Settled “Disk almost full on the media box”") }),
        tap(undo),
        homeRow(unfolded),
        tap(toggle),
        waitGone(unfolded, 20_000),
      ]);

      if (!canUnfold) return;
      // Open, beside a chat: the sidebar is Home, and its Recent rows and an unfolded bot's have their
      // circles. The open Duo is read and touched through its posture tool.
      await openEngineDuoChat(otto);
      try {
        await duoPosture("upright");
        const shots = await shoot();
        for (const appearance of shots ? (["light", "dark"] as const) : (["light"] as const)) {
          if (shots) simctlOnce(["ui", env.device, "appearance", appearance]);
          await waitForDuoLabels(recent, circle);
          await shoot("engine-settle-duo-sidebar", appearance);
          tapDuo(circle);
          await waitForDuoGone(recent);
          await waitForDuoLabels(undo);
          await shoot("engine-settle-duo-undo", appearance);
          tapDuo(undo);
          await waitForDuoLabels(recent, circle);
          if (appearance === "light") tapDuo(toggle);
          await waitForDuoLabels(unfolded, unfoldedCircle);
          await shoot("engine-settle-duo-unfolded", appearance);
          tapDuo(unfoldedCircle);
          await waitForDuoGone(unfolded);
          await waitForDuoLabels(undo);
          tapDuo(undo);
          await waitForDuoLabels(unfolded, unfoldedCircle);
        }
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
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
        homeRow({ id: `bot-${otto}` }),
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
        waitFor(chatMore),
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
        // Drawn and centred; how wide its colour spreads depends on the bot's creature.
        expect(right - left).toBeGreaterThan(TOUCH.avatarRow);
        expect(Math.abs(left + right - box.x1 - box.x2)).toBeLessThanOrEqual(8);
      };
      launch({ fresh: true, engine: true });
      await steps("engine-chat-face", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        tap({ id: `bot-${otto}` }),
        waitFor(profile),
        see({ id: "BackButton", text: "Home" }),
        see(chatMore),
        notSee({ id: "conversation-tasks" }),
      ]);
      // A fresh engine's main conversation is empty: the large creature is its face, in the page
      // below the system navigation bar that holds Back, the pill and More (#3490).
      const chat = await layout();
      const pill = chat.get("title-pill")![0]!;
      const [face] = chat.get("chat-header-overlay")!;
      expect(chat.get("chat-header-overlay")).toHaveLength(1);
      expect(face!.y1).toBeGreaterThanOrEqual(pill.y2);
      expectFace(chat.get("chat-header")![0]!.x2, face!);
      const large = chat.get("chat-face")!.find((each) => each.y1 >= pill.y2)!;
      expect(large.x2 - large.x1).toBeGreaterThan(TOUCH.avatarRow * 1.25);
      // The folded Duo draws Back in its vertical bar.
      if (!isDuo) expect(chat.get("BackButton")![0]!.x2).toBeLessThan(pill.x1);
      await shoot("engine-chat-face");
      await steps("engine-chat-more", [
        tap(chatMore),
        waitFor("Other tasks \\(\\d+\\)"),
        see("Task details"),
        notSee("Cancel"),
        tap("Task details"),
        waitFor({ id: "task-info" }),
        navBack(),
        waitFor(profile),
      ]);
      await steps("engine-chat-profile", [
        tap(profile),
        waitFor({ id: "profile-name", text: "Otto" }),
        navBack("Otto"),
        waitFor(profile),
        navBack("Home"),
        homeRow({ id: `bot-${otto}` }),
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
      // The first message sits in the top quarter of the whole screen, read from a screenshot:
      // below the system navigation bar and the task's name, with nothing else above it (#3490).
      const shot = frame();
      const scale = shot.width / (shot.pointsWide ?? header.x2);
      const tall = shot.data.length / 4 / shot.width / scale;
      expect(history.get("turn-user")![0]!.y1).toBeLessThanOrEqual(tall / 4);
    },
  );

  it(
    "on the engine: F-646 MENU: More opens an anchored chat menu",
    { tags: ["engine"] },
    async () => {
      const { otto, disk, backup } = await engineGarden();
      const more = chatMore;
      const postures = canUnfold ? (["folded", "upright", "wide"] as const) : (["folded"] as const);
      if (canUnfold && !duoTouchTool)
        throw new Error("Set CLAWTRATE_IOS_SIM_USE to check the chat menu on the inner display.");
      launch({ fresh: true, engine: true });
      try {
        await steps("engine-chat-menu-start", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${otto}` }),
          tap({ id: `bot-${otto}` }),
          waitFor(more),
          notSee({ id: "conversation-tasks" }),
        ]);
        for (const [index, posture] of postures.entries()) {
          if (canUnfold) await duoPosture(posture);
          if (index > 0) {
            // More was left open on the previous posture's anchor: the turn closes its menu, and it
            // chose nothing, neither Task details nor Tasks.
            await waitForDuoGone(/^Task details$/);
            expect(hasDuoLabel(/^Back$/)).toBe(false);
          }
          if (posture !== "folded") {
            // The new anchor's choice works: Tasks opens Otto's other tasks in the list's pane.
            tapDuo({ id: "chat-more" });
            const {
              entries: [tasks],
            } = await waitForDuoLabels(/^Other tasks \(\d+\)$/);
            tapDuo({ label: tasks!.label });
            await waitForDuoLabels(
              { id: "back" },
              { id: `task-${disk}` },
              { id: `task-${backup}` },
            );
            tapDuo({ id: "back" });
            await waitForDuoLabels({ id: `bot-${otto}` });
          }
          for (const size of ["default", "ax5"] as const) {
            textSize(size === "default" ? "large" : "accessibility-extra-extra-extra-large");
            for (const appearance of ["light", "dark"] as const) {
              simctlOnce(["ui", env.device, "appearance", appearance]);
              const name = `engine-chat-menu-${isDuo ? posture : "iphone"}-${size}`;
              if (posture === "folded") {
                await steps(`${name}-${appearance}-open`, [
                  waitFor(more),
                  tap(more),
                  waitFor("Other tasks \\(\\d+\\)"),
                  see("Task details"),
                  notSee("Cancel"),
                ]);
              } else {
                // Open, the chat beside the list keeps its own header and More.
                tapDuo({ id: "chat-more" });
                await waitForDuoLabels(/^Other tasks \(\d+\)$/, /^Task details$/);
              }
              const tookPicture = await shoot(name, appearance);
              if (posture === "folded") {
                await steps(`${name}-${appearance}-close`, [
                  tap("Task details"),
                  waitFor({ id: "task-info" }),
                  navBack(),
                  waitFor(more),
                ]);
              } else {
                tapDuo({ label: "Task details" });
                // Beside the chat, Task info opens in the list's pane, whose Back says only Back.
                tapDuo({ label: "Back" });
              }
              if (!tookPicture) break;
            }
          }
          if (index === postures.length - 1) continue;
          // Turn the Duo with More open, at the default size: at AX5 the bot's header fills the
          // list's pane, and the tasks Tasks opens there are below the fold.
          textSize("large");
          if (posture === "folded") {
            await steps("engine-chat-menu-open-before-turning", [
              tap(more),
              waitFor("Other tasks \\(\\d+\\)"),
            ]);
          } else {
            tapDuo({ id: "chat-more" });
            await waitForDuoLabels(/^Task details$/);
          }
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
          () => canUnfold && duoPosture("folded"),
          () => canUnfold && stopDuoTouch(),
        );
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
    "on the engine: on iPhone at the largest text size, a bot's name and a task's title stay whole, and the time moves to a line of its own, also in the Settled list and the bot's profile",
    { tags: ["engine"] },
    async () => {
      const { engine, otto, disk } = await engineGarden();
      const { made } = await engineCommand(engine.url, engine.credential, "task.create", {
        botId: otto,
        title: "Old check 5",
      });
      const settled = (made as string[])[0]!;
      await engineCommand(engine.url, engine.credential, "task.archive", {
        taskId: settled,
        stop: false,
      });
      launch({ fresh: true, engine: true });
      await steps("engine-largest-start", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-time-${otto}` }),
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
        const row = `archived-task-${settled}`;
        const title = `archived-title-${settled}`;
        const time = `archived-time-${settled}`;
        await steps("engine-largest-settled", [
          scrollTo({ id: "archived-toggle" }, "DOWN", LARGEST_TEXT_SCROLL_MS),
          tap({ id: "archived-toggle" }),
          scrollTo({ id: time }, "DOWN", LARGEST_TEXT_SCROLL_MS),
          still,
        ]);
        // Taken before the row is checked, so the same check on main draws the old row.
        await shoot("engine-settled-largest");
        const at = await waitForLayout("the Settled row at the largest size", (boxes) =>
          boxes.has(row) && boxes.has(title) && boxes.has(time) ? boxes : null,
        );
        const [rowBox, titleBox, timeBox] = [row, title, time].map((id) => at.get(id)![0]!);
        // The title reaches the row's end, with nothing beside it, and the time starts under it.
        expect(titleBox!.x2).toBeGreaterThanOrEqual(rowBox!.x2 - SIZE_TOKENS["space-3"] - 1);
        expect(timeBox!.y1).toBeGreaterThanOrEqual(titleBox!.y2 - 1);
        expect(Math.abs(timeBox!.x1 - titleBox!.x1)).toBeLessThanOrEqual(1);
        const profileTitle = `profile-title-${disk}`;
        const profileTime = `profile-time-${disk}`;
        await steps("engine-largest-profile", [
          scrollTo({ id: "bot-name" }, "UP", LARGEST_TEXT_SCROLL_MS),
          tap({ id: "bot-name" }),
          waitFor({ id: "bot-profile" }, 20_000),
          scrollTo({ id: profileTime }, "DOWN", LARGEST_TEXT_SCROLL_MS),
          still,
        ]);
        await shoot("engine-profile-tasks-largest");
        const profile = await waitForLayout("the profile's task row at the largest size", (boxes) =>
          boxes.has(profileTitle) && boxes.has(profileTime) ? boxes : null,
        );
        const [profileTitleBox, profileTimeBox] = [profileTitle, profileTime].map(
          (id) => profile.get(id)![0]!,
        );
        expect(profileTimeBox!.y1).toBeGreaterThanOrEqual(profileTitleBox!.y2 - 1);
        expect(Math.abs(profileTimeBox!.x1 - profileTitleBox!.x1)).toBeLessThanOrEqual(1);
        await steps("engine-normal-size", [
          navBack(),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          ...backToBots(),
          waitFor({ id: "home" }, 20_000),
        ]);
      } finally {
        // Whatever happened, the checks after this one see the usual size.
        await reset(() => textSize("large"));
      }
    },
  );

  /** Opens Otto's main conversation on the engine with the phone folded. */
  const openEngineDuoChat = async (otto: string) => {
    launch({ fresh: true, engine: true });
    await steps("engine-open-a-chat-from-folded-home", [
      waitFor({ id: "home" }, 120_000),
      homeRow({ id: `bot-${otto}` }),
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
      // Beside a chat, the list is Home.
      const listed = { id: `bot-${otto}` };
      const composer = { id: "composer-field" };
      await openEngineDuoChat(otto);
      try {
        for (const posture of ["upright", "wide"] as const) {
          await duoPosture(posture);
          const shown = await waitForDuoLabels(/^Hide list$/, listed, composer);
          tapDuo(toggle);
          const hidden = await waitForDuoLabels(/^Show list$/, /^Otto$/, composer);
          await waitForDuoGone(listed);
          expect(hidden.entries[2]!.frame.width).toBeGreaterThan(shown.entries[2]!.frame.width);
          await shoot(`engine-chat-${posture}-list-hidden`);
          tapDuo(toggle);
          await waitForDuoLabels(/^Hide list$/, listed);
          await shoot(`engine-chat-${posture}-list-shown`);
        }
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#3383: folding the Duo after open leaves the bar with only the folded screen's items, and opening brings Bots and Apps back",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const { otto } = await engineGarden();
      const bots = { tab: "Bots" };
      const apps = { tab: "Apps" };
      const foldedBar = [
        see(chatMore),
        notSee({ text: "Bots" }),
        notSee({ text: "Apps" }),
        notSee({ text: "Hide list" }),
      ];
      await openEngineDuoChat(otto);
      await steps("engine-duo-bar-folded", foldedBar);
      try {
        await duoPosture("wide");
        await waitForDuoLabels(bots, apps, /^Hide list$/);
        await duoPosture("folded");
        await steps("engine-duo-bar-folded-after-open", [waitFor(chatMore), ...foldedBar]);
        await shoot("engine-duo-bar-folded-after-open");
        await duoPosture("wide");
        await waitForDuoLabels(bots, apps, /^Hide list$/);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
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
        // Beside a chat, the list is Home, whose Recent holds Pip's task.
        const otherTask = { id: `recent-${trip}` };
        await waitForDuoLabels(otherTask);
        tapDuo(otherTask);
        await waitForDuoLabels(/^Pip$/, /^Weekend trip$/);
        await shoot("engine-chat-from-another-bot");
        tapDuo({ id: "search-button" });
        await waitForDuoLabels({ id: "search-field" }, /^Pip$/);
        tapDuo({ id: "search-cancel" });
        await waitForDuoLabels({ id: `bot-${otto}` }, /^Pip$/);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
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
        const settle = { id: `swipe-settle-${backup}` };
        // Beside a chat, the list is Home. Its All tasks brings the grouped list beside the chat.
        const allTasks = { id: "home-all" };
        await waitForDuoLabels(allTasks);
        tapDuo(allTasks);
        await waitForDuoLabels(fold, row);
        await shoot("engine-duo-list-unfolded");
        tapDuo(fold);
        await waitForDuoGone(row);
        await waitForDuoLabels(fold);
        await shoot("engine-duo-list-folded");
        tapDuo(fold);
        await waitForDuoLabels(row);
        swipeDuoRight(row);
        const swiped = await waitForDuoLabels(settle);
        expect(swiped.entries[0]!.label).toBe("Settle");
        await shoot("engine-duo-list-swiped");
        // A tap on a row closes the one swiped open, and opens nothing.
        tapDuo(row);
        await waitForDuoGone(settle);
        holdDuo(row);
        const { screen } = await waitForDuoLabels(new RegExp(`^${SETTLE_ROW}`), /^Rename$/);
        await shoot("engine-duo-list-held");
        // In the chat's pane, away from the row and its menu.
        tapDuo({ point: { x: Math.round(screen.width * 0.75), y: Math.round(screen.height / 2) } });
        await waitForDuoGone(/^Rename$/);
        await waitForDuoLabels(row);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#4632: on the engine: on the open iPhone Duo, Settings keeps its list beside the plan or page chosen in it, with no blank pane and no Back over that page, through switching plans, Subscriptions, a page's Back, Close and folding mid-way, and a half-typed subscription name stays through opening and folding",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Yarrow"]));
      // Yarrow's reply reports the ChatGPT plan's limits, so Settings lists that plan and Claude's.
      const [yarrow] = await engineBots(url, credential, ["Yarrow"]);
      const key = await engineTask(url, credential, yarrow!, "Water the beds");
      await until("Yarrow's reply, which reports the limits", async () =>
        (await engineTasks(url, credential, yarrow!)).some(
          (task) => task.key === key && task.status === "done",
        ),
      );
      // An added subscription, which can be renamed, beside the agent's own.
      const folder = mkdtempSync(join(tmpdir(), "clawtrate-ios-glasshouse-"));
      onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
      const {
        made: [added],
      } = await engineSubscription(url, credential, "Cold frame", folder);
      let kept = true;
      onTestFinished(
        async () => void (kept && (await engineRemoveSubscription(url, credential, added!))),
      );
      const renameField = { id: "provider-rename-field" };
      const close = { id: "settings-close" };
      const subscriptions = { id: "providers-open" };
      const chatGpt = { id: "usage-plan-codex:codex" };
      const computers = { id: "gateway-details-open" };
      const machine = { id: "machine-open" };
      // The system's Back on a stack, or any Back of Settings' own.
      const backs = async () => {
        await pause(1000);
        return duoEntries(/.*/).entries.filter(
          ({ uniqueId }) => uniqueId === "BackButton" || uniqueId?.endsWith("-back"),
        );
      };
      type Box = { frame: { x: number; width: number } };
      const beside = (list: Box, page: Box) =>
        expect(list.frame.x + list.frame.width).toBeLessThanOrEqual(page.frame.x);
      // A row of the list keeps even margins in its pane, with no inset for the bar beyond it.
      const even = ({ frame: { x, width } }: Box) => {
        const seen = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        const split = panes({
          ...seen,
          hasHinge: true,
          sizeClass: "regular",
          verticalBarEdge: seen.bar,
          safeArea: seen.safe,
          regions: [],
        });
        if (split.kind !== "split") throw new Error(`No split in ${JSON.stringify(seen)}`);
        expect(
          Math.abs(x - (split.list.width - x - width)),
          JSON.stringify(seen),
        ).toBeLessThanOrEqual(2);
      };
      launch({ fresh: true, engine: true });
      await steps("duo-settings-pane-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${yarrow}` }),
        ...openSettings,
        waitFor({ id: "usage-open" }, 20_000),
      ]);
      try {
        // Opening and folding draw Subscriptions again in the other place; the typed name stays.
        await steps("duo-settings-rename-folded", [
          scrollTo(subscriptions, "DOWN", SETTINGS_SCROLL_MS),
          tap(subscriptions),
          waitFor({ id: "providers" }, 20_000),
          scrollTo({ id: `provider-rename-codex:${added}` }, "DOWN"),
          tap({ id: `provider-rename-codex:${added}` }),
          waitFor(renameField, 20_000),
          typeInto(renameField.id, "Glass"),
        ]);
        await duoPosture("wide");
        await waitForDuoLabels(renameField, { id: "provider-rename-cancel" });
        await shoot("duo-settings-rename-wide");
        await duoPosture("folded");
        await steps("duo-settings-rename-refolded", [
          waitFor({ ...renameField, text: "Glass" }, 20_000),
          tap({ id: "provider-rename-cancel" }),
          waitGone(renameField),
          navBack(),
          waitFor({ id: "usage-open" }, 20_000),
        ]);
        // Its plan row would push Computers past the open Duo's list.
        await engineRemoveSubscription(url, credential, added!);
        kept = false;
        await steps("duo-settings-rename-removed", [
          waitGone({ id: `usage-open-codex:${added}` }, 30_000),
        ]);
        await duoPosture("wide");
        await waitForDuoLabels({ id: "usage-open" }, close);
        tapDuo({ id: "usage-open" });
        const plan = await waitForDuoLabels(subscriptions, chatGpt, close);
        beside(plan.entries[0]!, plan.entries[1]!);
        even(plan.entries[0]!);
        expect(await backs()).toEqual([]);
        await shoot("duo-settings-plan-wide");
        // In dark mode the bar's area over the page is the app's background, not the stack's black.
        // The list's margin beside Subscriptions says when Settings is drawn in an appearance.
        const { frame } = plan.entries[0]!;
        const drawnOn = (bg: string) =>
          until(`Settings drawn on ${bg}`, async () => {
            const pixel = screen(plan.screen.width);
            return near(pixel(4, frame.y + frame.height / 2), rgb(bg)) ? pixel : null;
          });
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        try {
          const pixel = await drawnOn(DARK.bg);
          expect(near(pixel(plan.entries[1]!.frame.x + 4, 8), rgb(DARK.bg))).toBe(true);
        } finally {
          simctlOnce(["ui", env.device, "appearance", "light"]);
          await drawnOn(LIGHT.bg);
        }

        tapDuo({ id: "usage-open-claude:claude" });
        const switched = await waitForDuoLabels(subscriptions, chatGpt);
        beside(switched.entries[0]!, switched.entries[1]!);
        expect(await backs()).toEqual([]);

        tapDuo(subscriptions);
        const page = await waitForDuoLabels(subscriptions, { id: "provider-codex:codex" });
        await waitForDuoGone(chatGpt);
        beside(page.entries[0]!, page.entries[1]!);
        expect(await backs()).toEqual([]);
        // Without the vertical bar, Close is the page's, in its pane's own bar.
        await duoPosture("upright");
        const upright = await waitForDuoLabels(
          subscriptions,
          { id: "provider-codex:codex" },
          close,
        );
        beside(upright.entries[0]!, upright.entries[2]!);
        expect(await backs()).toEqual([]);
        await shoot("duo-settings-subscriptions-upright");
        await duoPosture("wide");

        // A page under the chosen one has one Back, its pane's, which goes back to the chosen page.
        tapDuo(computers);
        await waitForDuoLabels(computers, machine);
        tapDuo(machine);
        await waitForDuoGone(machine);
        const [back, ...more] = await backs();
        expect(more).toEqual([]);
        expect(back?.uniqueId).toBe("BackButton");
        beside((await waitForDuoLabels(computers)).entries[0]!, back!);
        await shoot("duo-settings-machine-wide");
        tapDuo({ id: "BackButton" });
        await waitForDuoLabels(computers, machine);
        expect(await backs()).toEqual([]);

        // Folded mid-way, the same pages are on Settings' one stack, with its own Back.
        tapDuo(machine);
        await waitForDuoGone(machine);
        await duoPosture("folded");
        await steps("duo-settings-pane-folded", [waitFor({ id: "gateway-details" }, 20_000)]);
        await shoot("duo-settings-machine-folded");
        await steps("duo-settings-pane-folded-back", [
          navBack(),
          waitFor(machine),
          tap(machine),
          waitFor({ id: "gateway-details" }),
        ]);
        await duoPosture("wide");
        await waitForDuoLabels(computers, close);
        await waitForDuoGone(machine);
        expect((await backs()).map(({ uniqueId }) => uniqueId)).toEqual(["BackButton"]);

        tapDuo(close);
        await waitForDuoGone(close);
        await waitForDuoLabels({ id: `bot-${yarrow}` });
        // Opened again, Settings starts at its list, across the window.
        tapDuo({ id: "settings-button" });
        await waitForDuoLabels(subscriptions, close);
        expect(hasDuoLabel(computers)).toBe(true);
        expect(hasDuoLabel(chatGpt)).toBe(false);
        expect(await backs()).toEqual([]);
        tapDuo(close);
        await waitForDuoGone(close);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#5767: on the engine: on the open iPhone Duo, Settings opened over a chat with the keyboard up puts the keyboard away, and Computers opens with it down, open and folded",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      const [sorrel] = await engineBots(url, credential, ["Sorrel"]);
      const composer = { id: "composer-field" };
      const computers = { id: "gateway-details-open" };
      const machine = { id: "machine-open" };
      const close = { id: "settings-close" };
      // The keyboard's space bar, as the inner display reads it.
      const keys = { id: "space" };
      // Maestro's view of the keyboard: its suggestions, or its keys without them.
      const keyboard = (at: Awaited<ReturnType<typeof layout>>) =>
        ["SystemInputAssistantView", "inputView"].flatMap((id) => at.get(id) ?? []);
      launch({ fresh: true, engine: true });
      await steps("settings-keyboard-chat", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        tap({ id: `bot-${sorrel}` }),
        waitFor(composer, 20_000),
      ]);
      try {
        await duoPosture("wide");
        await waitForDuoLabels(composer, { id: "settings-button" });
        tapDuo(composer);
        await waitForDuoLabels(keys);
        // A fresh device's first keyboard shows its tip about sliding to type.
        if (hasDuoLabel(/^Continue$/)) tapDuo({ label: "Continue" });
        tapDuo({ id: "settings-button" });
        await waitForDuoLabels(close);
        // Settings covers the chat: its field keeps no keyboard there, as a push leaves none on iPhone.
        await pause(1500);
        expect(hasDuoLabel(keys), "the chat's keyboard over Settings").toBe(false);
        tapDuo(computers);
        await waitForDuoLabels(computers, machine);
        await pause(1500);
        expect(hasDuoLabel(keys), "the keyboard beside Computers").toBe(false);
        await shoot("settings-keyboard-computers-wide");
        await duoPosture("folded");
        await steps("settings-keyboard-folded", [waitFor(machine, 20_000), still]);
        expect(keyboard(await layout()), "the keyboard on Computers folded").toEqual([]);
        await shoot("settings-keyboard-computers-folded");
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#5813: on the engine: on the iPhone Duo, Settings opened beside a chat keeps its own Close in the vertical bar after folding, without the chat's Back and More",
    { tags: ["engine"] },
    async ({ skip }) => {
      if (!canUnfold) return skip("The Simulator must be an iPhone Duo with a posture tool.");
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      const [sorrel] = await engineBots(url, credential, ["Sorrel"]);
      const close = { id: "settings-close" };
      launch({ fresh: true, engine: true });
      await steps("settings-fold-chat", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        tap({ id: `bot-${sorrel}` }),
        waitFor({ id: "composer-field" }, 20_000),
      ]);
      try {
        await duoPosture("wide");
        await waitForDuoLabels({ id: "chat-more" }, { id: "settings-button" });
        tapDuo({ id: "settings-button" });
        await waitForDuoLabels(close);
        await shoot("settings-fold-wide");
        await duoPosture("folded");
        await steps("settings-fold-folded", [
          waitFor(close, 20_000),
          still,
          notSee({ id: "BackButton" }),
          notSee(chatMore),
        ]);
        await shoot("settings-fold-folded");
        await steps("settings-fold-closed", [
          tap(close),
          waitFor(chatMore, 20_000),
          see({ id: "BackButton" }),
          see({ id: "composer-field" }),
        ]);
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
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
          homeRow({ id: `bot-${otto}` }),
          tap({ id: `bot-${otto}` }),
          waitFor({ id: "title-pill", text: "Otto" }),
          see({ id: "BackButton" }),
          see(chatMore),
        ]);
        // Folded, the system navigation bar's Back and More stand in the vertical bar (#3490).
        const boxes = await layout();
        for (const id of ["BackButton", "title-pill", "chat-header", "transcript"]) {
          expect(boxes.get(id), id).toHaveLength(1);
        }
        const [back] = boxes.get("BackButton")!;
        const [pill] = boxes.get("title-pill")!;
        const [header] = boxes.get("chat-header")!;
        const [transcript] = boxes.get("transcript")!;
        // The row below the bar holds the task name when present and the face in an empty chat.
        expect(Math.abs(transcript!.y1 - header!.y2)).toBeLessThanOrEqual(1);
        expect(boxes.has("conversation-tasks")).toBe(false);
        expect(back!.x2 < pill!.x1 || back!.x1 > pill!.x2).toBe(true);
        await shoot("engine-duo-chat-controls-folded");
        if (canUnfold) {
          // Open, the list toggle stands in Back's place.
          const middle = ({ frame }: { frame: { x: number; width: number } }) =>
            frame.x + frame.width / 2;
          try {
            await duoPosture("upright");
            const {
              entries: [toggle, menu, title],
            } = await waitForDuoLabels(/^Hide list$/, { id: "chat-more" }, /^Otto$/);
            expect(middle(toggle!)).toBeLessThan(middle(menu!));
            expect(Math.abs(toggle!.frame.y - menu!.frame.y)).toBeLessThanOrEqual(1);
            const between = (toggle!.frame.x + menu!.frame.x + menu!.frame.width) / 2;
            expect(Math.abs(middle(title!) - between)).toBeLessThanOrEqual(2);
            await shoot("engine-duo-chat-controls-upright");
            await duoPosture("wide");
            const {
              entries: [barToggle, barMenu],
            } = await waitForDuoLabels(/^Hide list$/, { id: "chat-more" });
            expect(Math.abs(middle(barToggle!) - middle(barMenu!))).toBeLessThanOrEqual(2);
            expect(barToggle!.frame.y).toBeLessThan(barMenu!.frame.y);
            await shoot("engine-duo-chat-controls-wide");
          } finally {
            await reset(() => duoPosture("folded"), stopDuoTouch);
          }
        }
        await steps("engine-duo-chat-controls-open-menu", [
          ...chatAction("Task details"),
          waitFor({ id: "task-info" }),
          navBack(),
          waitFor(chatMore),
          navBack(),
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
          homeRow({ id: `bot-${otto}` }),
        ]);
        const seen = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1);
        expect(seen?.bar === "left" || seen?.bar === "right").toBe(true);
        // By test id, or by the words of a system bar item, which has none.
        const inBar = async (...ids: Array<string | RegExp>) => {
          for (const id of ids) {
            const boxes = (await layout(id)).get(String(id));
            expect(boxes, String(id)).toHaveLength(1);
            const box = boxes![0]!;
            const center = (box.x1 + box.x2) / 2;
            if (seen!.bar === "left") expect(center, String(id)).toBeLessThan(seen!.safe.left);
            else expect(center, String(id)).toBeGreaterThan(seen!.width - seen!.safe.right);
          }
        };
        await inBar(/^Settings, Connected to .+$/, "Search", "New task");
        await steps("engine-duo-bar-new-task", [
          tap(homeBar.newTask),
          waitFor({ id: "new-task" }),
          waitFor({ id: "composer-field" }),
        ]);
        // New task's Back is the system navigation bar's, which iOS draws in the vertical bar.
        await inBar("BackButton");
        await shoot("engine-duo-bar-new-task");
        await picturedSteps("engine-duo-bar-settings", [
          navBack("Home"),
          waitFor({ id: "home" }),
          capture("engine-duo-bar-home"),
          tap(homeBar.settings),
          waitFor({ id: "settings" }, 20_000),
        ]);
        await inBar("settings-close");
        await steps("engine-duo-bar-conversation", [
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }, 20_000),
          tap({ id: `bot-${otto}` }),
          waitFor(chatMore, 20_000),
          see({ id: "title-pill", text: "Otto" }),
        ]);
        // The chat's Back and More are the system navigation bar's, in the vertical bar (#3490).
        await inBar("BackButton");
        await shoot("engine-duo-bar-conversation");
        await steps("engine-duo-bar-task-details", [
          ...chatAction("Task details"),
          waitFor({ id: "task-info" }),
          navBack(),
          waitFor(chatMore),
        ]);
        // The chat's Back and More are the system navigation bar's, in the vertical bar (#3490).
        await inBar("BackButton");
        await steps("engine-duo-bar-back-and-tasks", [
          ...chatTasks(),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          navBack(),
          waitFor(chatMore, 20_000),
          navBack(),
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
          homeRow({ id: `bot-${otto}` }),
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
          see({ id: "BackButton", text: "Tasks" }),
        ]);
        await fills("transcript");
        await shoot("engine-duo-folded-chat");
        await steps("engine-duo-folded-back", [
          navBack("Tasks"),
          waitFor({ id: `bot-tasks-${otto}` }, 20_000),
          ...backToBots(),
          waitFor({ id: "home" }, 20_000),
        ]);
      },
    );
  }

  it(
    "#3823: on the engine: Settings' groups keep even margins inside the safe area, on iPhone and on iPhone Duo up to the vertical bar's safe edge, opened folded, on the open Duo and folded while open, with Close in the bar",
    { tags: ["engine"] },
    async () => {
      await engineGarden();
      launch({ fresh: true, engine: true });
      await steps("settings-width-home", [waitFor({ id: "home" }, 120_000)]);
      type Span = { x1: number; x2: number };
      const spans = (row: Span, close: Span) => {
        const window = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        const start = window.safe.left;
        const end = window.width - window.safe.right;
        const seen = JSON.stringify({ window, row, close });
        // Before #3823 the list kept the bar's inset twice: 16 pt on the left, 100 on the right.
        expect(Math.abs(row.x1 - start - (end - row.x2)), seen).toBeLessThanOrEqual(2);
        expect(row.x1 - start, seen).toBeLessThanOrEqual(20);
        const center = (close.x1 + close.x2) / 2;
        if (window.bar === "left") expect(center, seen).toBeLessThan(start);
        if (window.bar === "right") expect(center, seen).toBeGreaterThan(end);
      };
      const onPhone = async (shot: string) => {
        await steps(shot, [waitFor({ id: "settings" }, 20_000)]);
        const row = (await layout()).get("providers-open")?.[0];
        const close = (await layout("settings-close")).get("settings-close")?.[0];
        expect(row, "providers-open").toBeDefined();
        expect(close, "settings-close").toBeDefined();
        await shoot(shot);
        spans(row!, close!);
      };
      const opened = async (shot: string) => {
        const {
          entries: [row, close],
        } = await waitForDuoLabels({ id: "providers-open" }, { id: "settings-close" });
        const span = ({ frame: { x, width } }: { frame: { x: number; width: number } }) => ({
          x1: x,
          x2: x + width,
        });
        await shoot(shot);
        spans(span(row!), span(close!));
      };
      await steps("settings-width-open", openSettings);
      await onPhone(`settings-width-${phonePosture}`);
      if (canUnfold) {
        try {
          await duoPosture("wide");
          await opened("settings-width-wide");
        } finally {
          await reset(() => duoPosture("folded"), stopDuoTouch);
        }
        await onPhone("settings-width-refolded");
      }
      await steps("settings-width-close", [
        tap({ id: "settings-close" }),
        waitFor({ id: "home" }, 20_000),
      ]);
    },
  );

  it(
    "on the engine: F-064: on iPhone, Appearance changes your sent bubbles to neutral, keeps them after relaunch and switches them back to accent",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Juno"]));
      const otto = (await engineBots(engine.url, engine.credential, ["Juno"]))[0]!;
      const disk = await engineTask(
        engine.url,
        engine.credential,
        otto,
        "What is eating the space?",
      );
      const openChat = [
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto),
        waitFor({ id: `bot-tasks-${otto}` }),
        tap({ id: `task-${disk}` }),
        waitFor({ id: "turn-bot" }, 120_000),
      ];
      const leaveChat = [
        navBack(),
        waitFor({ id: `bot-tasks-${otto}` }),
        ...backToBots(),
        waitFor({ id: "home" }),
      ];
      const openChooser = [
        tap(homeBar.settings),
        waitFor({ id: "settings" }),
        scrollTo({ id: "bubbles-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "bubbles-open" }),
        waitFor({ id: "messages-settings" }),
        see("Message color"),
        see({ id: "bubbles-accent" }),
      ];
      const closeChooser = [tap({ id: "settings-close" }), waitFor({ id: "home" })];

      async function checkChat(choice: "accent" | "neutral", shot: string) {
        await steps(shot, openChat);
        const { width, user } = chatBubbles(await layout());
        try {
          for (const [scheme, c] of [
            ["light", LIGHT],
            ["dark", DARK],
          ] as const) {
            simctlOnce(["ui", env.device, "appearance", scheme]);
            // Beside your bubble is the chat's background, which shows the scheme has drawn.
            const pixel = await until(`chat to draw in ${scheme}`, async () => {
              const read = screen(width);
              return near(read(user.x1 - 8, (user.y1 + user.y2) / 2), rgb(c.bg)) ? read : null;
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
          await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
            see("Message color"),
            see({ id: "bubbles-neutral" }),
          ]);
          await shoot("engine-your-messages-largest-iphone");
        } finally {
          await reset(() => textSize("large"));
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
    "on the engine: issue 3216: on iPhone, Home shows no Recent until Settings turns it on, with All tasks beside Bots, and keeps the choice after relaunch",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Juno"]));
      const juno = (await engineBots(engine.url, engine.credential, ["Juno"]))[0]!;
      const task = await engineTask(engine.url, engine.credential, juno, "Water the ferns");
      const recent = { id: "recent-on-home" };
      const flip = [
        ...openSettings,
        scrollTo(recent, "DOWN", SETTINGS_SCROLL_MS),
        still,
        // The system toggle can report its whole row. Tap the switch at the trailing end.
        tap({ ...recent, point: "90%,50%" }),
        still,
        notSee({ id: "recent-on-home-line", text: lit("This iPhone couldn't save this choice.") }),
      ];
      const close = [tap({ id: "settings-close" }), waitFor({ id: "home" })];
      launch({ fresh: true, engine: true, recent: false });
      await steps("engine-recent-off", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "home-bots", text: "Bots" }, 60_000),
        notSee({ id: "home-recent" }),
        notSee({ id: `recent-${task}` }),
        scrollTo({ id: "home-all" }, "DOWN"),
      ]);
      await shoot("engine-recent-off");
      await picturedSteps("engine-recent-on", [
        ...flip,
        capture("engine-recent-switch-on"),
        ...close,
        waitFor({ id: "home-recent", text: "Recent" }, 20_000),
        waitFor({ id: `recent-${task}` }),
      ]);
      await shoot("engine-recent-on");
      launch({ engine: true, recent: false });
      await steps("engine-recent-kept", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "home-recent", text: "Recent" }, 60_000),
      ]);
      await steps("engine-recent-off-again", [...flip, ...close, notSee({ id: "home-recent" })]);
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Wren", "Lark", "Moss", "Fern"]));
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
        homeRow({ id: `bot-name-${otto}`, text: "Wren" }),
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
        homeRow({ id: `bot-name-${pip}`, text: "Lark" }),
        homeRow({ id: `bot-name-${marlow}`, text: "Moss" }),
        homeRow({ id: `bot-name-${fern}`, text: "Fern" }),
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

      // While Lark works its Lantern types at its laptop; with Reduce Motion on
      // it holds the pose still, sat up behind the laptop with the lure upright.
      const run = await engineWorking(url, credential, pip!);
      onTestFinished(() => engineStop(url, credential, run));
      const working = async (name: string) => {
        await steps(name, [
          homeRow({ id: `bot-${pip}`, text: "Lark, working, .*" }),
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
      // The ball where it is at rest, 5 grid units higher: a working Lantern sits up (avatar.ts).
      const { fit } = avatarScene(lantern, "idle", avatarVariation(pip!));
      expectPaint(still.at, screen(still.wide), pip!, lantern, [
        [30.6, 10.2 - 5 / fit, AVATAR_BALL],
      ]);
    },
  );

  it(
    "on the engine: F-015 F-017 F-019: on iPhone, Home lifts no bot, not one named Clawtrate Main Bot either, and lists the bots by latest activity with their avatar, name, label, line and time, with previews in Recent",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const labels: Record<string, string> = {
        // The longest name: beside it a job shows only when it fits whole (`PriorityRow`'s `whole`).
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
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const ids = await engineBots(url, credential, names, ENGINE_NOTER);
      const mainBot = ids[0]!;
      expect(mainBot).toBe("clawtrate-main-bot");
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
        // Each row counts its main conversation among its tasks, says its job, and shows its line
        // (#2807). The job is drawn beside a shorter name; the longest's is checked below.
        ...order.flatMap((bot) => [
          homeRow({
            id: `bot-${bot.id}`,
            text: `${lit(bot.name)}, 2 tasks.*, ${lit(bot.label)}${ROW_TIME}`,
          }),
          notSee({ id: `bot-${bot.id}`, text: ".*, primary bot.*" }),
          ...(bot.id === mainBot ? [] : [see({ id: `bot-label-${bot.id}`, text: lit(bot.label) })]),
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
        // A job shows whole or not at all: beside the longest name, where it may not fit, it is
        // left out or drawn in full, and the row says it either way.
        const tag = positions.get(`bot-label-${bot.id}`)?.[0]?.text;
        if (bot.id === mainBot)
          expect([undefined, bot.label], `job for ${bot.name}`).toContain(tag);
        else expect(tag, `job for ${bot.name}`).toBe(bot.label);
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
        see(".*This device only.*"),
        see("Hide from sidebar.*"),
        see("Move to….*"),
        notSee("Pin"),
        notSee("Unpin"),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-arrange-home", [
          waitFor({ id: "home" }, 120_000),
          ...rows.map((each) => homeRow(each)),
          see({ id: "home-sort" }),
          notSee({ id: "hidden-toggle" }),
        ]);
        await picturedSteps("engine-arrange-swipe-closed", [
          { swipe: { from: row!, direction: "LEFT" } },
          waitFor({ id: `swipe-hide-${id}`, text: "Hide" }, 10_000),
          notSee({ id: `swipe-pin-${id}` }),
          notSee({ id: `swipe-unpin-${id}` }),
          capture("engine-arrange-swiped", "dark"),

          // A tap on the row closes it and opens nothing.
          tap(row!),
          waitGone({ id: `swipe-hide-${id}` }, 10_000),
        ]);
        await steps("engine-arrange-sheet", sheet());
        await shoot("engine-arrange-sheet", "dark");
        await steps("engine-arrange-hidden", [
          tap("Hide from sidebar.*"),
          waitGone(row!, 10_000),
          scrollTo({ id: "hidden-toggle" }, "DOWN"),
          // The rows below the hidden bot are still moving up, and a tap aimed at Hidden bots can
          // open the bot that moves under it (#2236).
          still,
          tap({ id: "hidden-toggle" }),
          waitFor({ id: `unhide-${id}` }, 10_000),
          homeRow(row!),
        ]);
        await shoot("engine-arrange-hidden", "dark");
        // At the largest text size: the sheet of the hidden bot, and Hidden bots open.
        textSize("accessibility-extra-extra-extra-large");
        await picturedSteps("engine-arrange-unhidden", [
          still,
          waitFor({ id: `unhide-${id}` }, 20_000),
          capture("engine-arrange-hidden-ax5", "dark"),
          ...holdUntilShown(row!, "Profile", `Hold ${names[0]}`),
          notSee("Pin"),
          // At this size Unhide is the menu's last row, below the screen: the menu scrolls to its
          // end. Maestro counts a row the menu clips as visible, so no wait can tell when it's there.
          ...Array.from({ length: 3 }, () => ({
            swipe: { start: "50%,55%", end: "50%,25%", duration: 600 },
          })),
          see(lit("Unhide, This device only")),
          notSee("Pin"),
          capture("engine-arrange-sheet-ax5", "dark"),
          tap(lit("Unhide, This device only")),
          waitGone({ id: "hidden-toggle" }, 10_000),
          // Back in the list, above where Hidden bots was.
          scrollTo(row!, "UP", LARGEST_TEXT_SCROLL_MS),
        ]);
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "#1753: on the engine: on iPhone at the largest text size, Edit order keeps each bot's handle on screen, a drag on a handle moves its bot up, and Done keeps that order on Home",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const names = ["Agrimony", "Alkanet"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const ids = await engineBots(url, credential, names);
      const form = process.env.CLAWTRATE_IOS_FORM === "duo" ? "duo-folded" : "iphone";
      /** The boxes of two ids once the first is above the second. */
      const inOrder = (what: string, top: string, below: string) =>
        waitForLayout(
          what,
          (at) => {
            const [a, b] = [at.get(top)?.[0], at.get(below)?.[0]];
            return a && b && a.y2 <= b.y1 ? { top: a, below: b } : null;
          },
          { describe: (at) => whereAre(at, top, below) },
        );
      const middle = ({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }) =>
        `${Math.round((x1 + x2) / 2)}, ${Math.round((y1 + y2) / 2)}`;
      const handle = (id: string) => `order-handle-${id}`;
      try {
        textSize("accessibility-extra-extra-extra-large");
        launch({ fresh: true, engine: true });
        await steps("1753-open", [
          waitFor({ id: "home" }, 120_000),
          ...ids.map((id) => homeRow({ id: `bot-${id}` }, LARGEST_TEXT_SCROLL_MS)),
          scrollTo({ id: "home-sort" }, "UP", LARGEST_TEXT_SCROLL_MS),
          tap({ id: "home-sort" }),
          waitFor("Edit order", 20_000),
          tap("Edit order"),
          ...ids.map((id) => waitFor({ id: handle(id) }, 20_000)),
          still,
        ]);
        // The editor opens in Home's order: whichever bot it shows second is dragged above the other.
        const shown = await layout();
        const [upper, lower] = [...ids].sort(
          (a, b) => shown.get(handle(a))![0]!.y1 - shown.get(handle(b))![0]!.y1,
        ) as [string, string];
        const before = await inOrder("Edit order's handles", handle(upper), handle(lower));
        const editor = shown.get("order-editor")![0]!;
        for (const box of [before.top, before.below]) {
          expect(box.x1).toBeGreaterThanOrEqual(editor.x1);
          expect(box.x2).toBeLessThanOrEqual(editor.x2);
          expect(box.x2 - box.x1).toBeGreaterThanOrEqual(TOUCH.roundButton - 1);
        }
        await shoot(`1753-order-ax5-${form}`);
        await steps("1753-drag", [
          { swipe: { start: middle(before.below), end: middle(before.top), duration: 650 } },
          still,
        ]);
        await inOrder("the handles after the drag", handle(lower), handle(upper));
        await shoot(`1753-order-dragged-ax5-${form}`);
        await steps("1753-done", [
          tap({ id: "order-done" }),
          waitGone({ id: "order-editor" }, 20_000),
          homeRow({ id: `bot-${upper}` }, LARGEST_TEXT_SCROLL_MS),
        ]);
        await inOrder("Home's rows after Done", `bot-${lower}`, `bot-${upper}`);
        await shoot(`1753-home-after-ax5-${form}`);
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  it(
    "on the engine: F-048 F-049 F-265: on iPhone, a held bot's Duplicate… keeps a refused name with its reason and opens the copy, Share… shows what the bot's file holds and its Share opens the share sheet with it, and New bot's Import a bot file… opens the import sheet",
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
          homeRow({ id: `bot-${orache}` }),
          homeRow(row),
        ]);
        await picturedSteps("bot-copy-made", [
          ...holdUntilShown(row, "Duplicate…", "Hold Vervain"),
          see("Share…"),
          capture("bot-copy-menu", "dark"),

          // Another bot's name: the engine's reason under the field, and the name kept.
          tap("Duplicate…"),
          waitFor({ id: "duplicate-name", text: "Vervain copy" }, 20_000),
          typeInto("duplicate-name", "Orache"),
          tap({ id: "duplicate-send" }),
          waitFor(
            { id: "duplicate-error", text: lit("Another bot is already called Orache.") },
            30_000,
          ),
          see({ id: "duplicate-name", text: "Orache" }),
          capture("bot-copy-duplicate-refused", "dark"),
          typeInto("duplicate-name", "Vervain two"),
          notSee({ id: "duplicate-error" }),
          tap({ id: "duplicate-send" }),
          waitFor({ id: "title-pill", text: "Vervain two" }, 60_000),
        ]);
        await shoot("bot-copy-opened", "dark");
        await steps("bot-copy-import", [
          navBack("Home"),
          waitFor({ id: "new-bot-open" }, 20_000),
          tap({ id: "new-bot-open" }),
          waitFor({ id: "new-bot-import" }, 20_000),
          tap({ id: "new-bot-import" }),
          waitFor({ id: "import-choose", text: lit("Choose file…") }, 20_000),
          see(lit("At most 5 MB. Reading it changes nothing here.")),
        ]);
        await shoot("bot-copy-import", "dark");
        await picturedSteps("bot-copy-share-closed", [
          tap({ id: "import-cancel" }),
          waitGone({ id: "import-choose" }),
          waitFor(row, 20_000),
          ...holdUntilShown(row, "Share…", "Hold Vervain to share"),
          tap("Share…"),
          waitFor({ id: "share-bot-name", text: "Vervain" }, 20_000),
          see({ id: "share-bot-job-text", text: lit("Vervain looks after the garden.") }),
          capture("bot-copy-share-preview", "dark"),
          tap({ id: "share-bot-send" }),
          waitFor("Save to Files", SHARE_SHEET_MS),
          capture("bot-copy-share-sheet", "dark"),

          // Last: on iOS 27 the tap that closes the sheet also reaches the sheet under it, whose
          // title, centred, does nothing.
          ...tapUntilGone({ point: "50%,11%" }, "Save to Files", "Tap outside the share sheet"),
        ]);
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-673: a bot's whole draft can be copied, discarded and brought back on iPhone",
    { tags: ["engine"] },
    async ({ annotate }) => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Quill", "Sorrel"]));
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
        homeRow({ id: `bot-${quill}` }),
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
      // Opened again, the chat shows the draft as the engine keeps it: discarded.
      await steps("engine-draft-reopen", [
        navBack(),
        waitFor({ id: `bot-tasks-${quill}` }),
        tap({ id: `task-${key}` }),
        waitFor(folded, 120_000),
        notSee({ id: "draft-card" }),
      ]);
      // On CI a tap here once left the folded line closed (#2237): tap again only while the card
      // hasn't opened, since a tap on the opened card's heading folds it again.
      const openFolded = tapUntilShown(folded, { id: "draft-card" }, "Open the discarded draft");
      const restoring = await steps("engine-draft-restore", [
        ...openFolded,
        see({ text: "Draft, Reply on X, Discarded" }),
        scrollTo({ id: "draft-bring-back" }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "draft-bring-back" }),
        waitFor(discard),
        notSee(folded),
      ]);
      const opened = tapsTaken(openFolded, restoring, "the discarded draft", "opened");
      await annotate(opened.message, opened.type);
      await until(
        "the reaction gone from the engine",
        async () => (await emoji()).length === 0 || null,
      );
      setPasteboard("engine-draft-copy-restored", "Before copying the restored draft");
      await steps("engine-draft-copy-restored", [
        scrollTo(copy, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap(copy),
      ]);
      expect(pasteboard()).toBe(body);

      await steps("engine-draft-user-stays-text", [
        navBack(),
        waitFor({ id: `bot-tasks-${quill}` }),
        ...backToBots(),
        homeRow({ id: `bot-${sorrel}` }),
        ...openBotTasks(sorrel!),
        waitFor({ id: `task-${own}` }),
        tap({ id: `task-${own}` }),
        waitFor({ id: "turn-user", text: "(?s).*A draft I typed\\..*End draft.*" }),
        notSee({ id: "draft-card" }),
      ]);
    },
  );

  it(
    "on the engine: #5848: on iPhone, a long draft tucks into one line and opens again on its blank, which typing fills",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Yarrow"]));
      const [yarrow] = await engineBots(url, credential, ["Yarrow"], ENGINE_NOTER);
      const start = "Write to the printer and confirm the paper and the binding. Ask for";
      const end = "copies on Thursday, and say the proof of the cover comes with me.";
      launch({ fresh: true, engine: true });
      await steps("engine-tuck", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${yarrow}` }),
        tap({ id: `bot-${yarrow}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", `${start} ___ ${end}`),
        waitFor({ id: "draft-tuck" }, 10_000),
        still,
      ]);
      await shoot("engine-tuck-open");
      await steps("engine-tuck-away", [
        tap({ id: "draft-tuck" }),
        waitFor({ id: "draft-tucked" }, 10_000),
        notSee({ id: "composer-field" }),
        still,
      ]);
      await shoot("engine-tuck-away");
      await steps("engine-tuck-back", [
        tap({ id: "draft-tucked" }),
        waitFor({ id: "composer-field" }, 10_000),
        still,
        // Into whatever has the focus: the field took it, with the blank selected.
        { inputText: "250" },
        waitFor({ id: "composer-field", text: lit(`${start} 250 ${end}`) }, 10_000),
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
        homeRow({ id: `bot-${aster}` }),
        tap({ id: `bot-${aster}` }),
        waitFor({ id: "composer-field" }, 60_000),
        typeInto("composer-field", note),
        tap({ id: "send" }),
        waitFor(lit(answer), 120_000),
        waitGone({ id: "stop" }, 60_000),
        tap({ id: "message-actions" }),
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
      // Open the bot message's system menu with its actions button.
      const holdAnswer = (name: string, choice: string) =>
        steps(name, [
          // The transcript's start above it: the message itself counts as in view under the header's band.
          scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
          tap({ id: "message-actions", index: 0 }),
          waitFor("Select Text", 10_000),
          tap(choice),
        ]);
      launch({ fresh: true, engine: true });
      await steps("engine-held-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${larkspur}` }),
        ...openBotTasks(larkspur!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "task-line", text: lit(title) }, 60_000),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ text: lit(answer) }, 60_000),
      ]);
      await picturedSteps("engine-held-menu-close", [
        tap({ id: "message-actions", index: 0 }),
        waitFor("Select Text", 10_000),
        see("React"),
        see("Copy"),
        capture("engine-held-menu"),

        // Copy: the message's text, as it was written. A placeholder, read back first, makes a
        // Copy that did nothing fail the check.
        closeMenu,
        waitGone("Select Text", 10_000),
      ]);
      await steps("engine-held-code", [
        ...scrollToChat({ text: lit(code) }, "DOWN", TRANSCRIPT_SCROLL_MS),
        tap({ id: "message-actions", index: 1 }),
        waitFor("Select Text", 10_000),
        closeMenu,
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
      await picturedSteps("engine-held-quoted", [
        waitFor({ id: "select-text-field" }, 10_000),
        see({ id: "add-to-chat" }),
        see({ id: "select-copy" }),
        capture("engine-held-select-text"),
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
    "on the engine: #3224: on iPhone, Quote in Select Text sends a bot's words with a comment, and the sent quote jumps back to them",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // The same word over several lines: a hold in the field's middle selects one of them, which
      // only its place tells apart from the others.
      const answer = Array.from({ length: 40 }, () => "ferns").join(" ");
      const comment = "Which pot?";
      const title = "Quote check";
      onTestFinished(() => engineRemoveBots(url, credential, ["Bugloss"]));
      const [bugloss] = await engineBots(url, credential, ["Bugloss"], ENGINE_READER);
      await engineFile(url, credential, bugloss!, "memory/answer.md", answer);
      await engineFile(url, credential, bugloss!, "memory/notes.md", "Noted.");
      const key = await engineTask(url, credential, bugloss!, "Read me answer.md", title);
      await until(
        "Bugloss's reply",
        async () =>
          (await engineReactions(url, credential, key)).some((each) => each.role === "bot") || null,
        120_000,
      );
      launch({ fresh: true, engine: true });
      await steps("quote-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bugloss}` }),
        ...openBotTasks(bugloss!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "task-line", text: lit(title) }, 60_000),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ text: lit(answer) }, 60_000),
      ]);
      await picturedSteps("quote-send", [
        tap({ id: "message-actions" }),
        waitFor("Select Text", 10_000),
        tap("Select Text"),
        waitFor({ id: "select-text-field" }, 10_000),
        notSee({ id: "select-quote" }),
        { longPressOn: { id: "select-text-field" } },
        waitFor({ id: "select-quote" }, 10_000),
        see({ id: "select-copy" }),
        capture("quote-selected"),
        tap({ id: "select-quote" }),
        waitFor({ id: "quote-sheet" }, 10_000),
        see({ id: "quote-excerpt", text: lit("Bugloss: ferns") }),
        see({ id: "quote-add" }),
        // The composer holds nothing else, so Send is offered.
        see({ id: "quote-send" }),
        tap({ id: "quote-comment" }),
        { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
        { inputText: comment },
        see({ id: "quote-comment", text: lit(comment) }),
        capture("quote-comment"),
        tap({ id: "quote-send" }),
        waitGone({ id: "quote-sheet" }, 30_000),
        waitFor({ id: "quoted-passage" }, 60_000),
        see({ id: "quoted-passage-comment", text: lit(comment) }),
      ]);
      const sent = await until("the quote on the engine", async () => {
        const messages = await engineSent(url, credential, key);
        return messages.length === 2 ? messages : null;
      });
      // One "ferns", by its own place, with nothing of the draft or the rest of the reply.
      expect(sent[1]).toEqual({
        text: "",
        files: [],
        links: [],
        quotes: [
          {
            messageId: expect.any(String),
            at: expect.any(Number),
            text: "ferns",
            comment,
            cut: false,
            from: "Bugloss",
          },
        ],
      });
      const at = sent[1]!.quotes![0]!.at;
      expect(answer.slice(at, at + 5)).toBe("ferns");
      expect(at).toBeGreaterThan(0);
      await shoot("quote-sent");
      await picturedSteps("quote-back", [
        tap({ id: "quoted-passage" }),
        // Its row is marked while the passage is lit.
        waitFor({ id: "turn-bot-quoted" }, 10_000),
        see({ id: "quote-back" }),
        notSee({ id: "quoted-passage-status" }),
        capture("quote-jumped"),
        tap({ id: "quote-back" }),
        waitGone({ id: "quote-back" }, 10_000),
      ]);
    },
  );

  it(
    "on the engine: #5845: on iPhone, long-pressing a word in a bot reply selects it in place with Quote beside Copy, opens an inline comment card without leaving the chat, preserves any draft, and jumps back to the exact occurrence",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const answer = Array.from({ length: 40 }, () => "ferns").join(" ");
      const comment = "Check this line";
      const draft = "Keep this note";
      const title = "Inline quote check";
      onTestFinished(() => engineRemoveBots(url, credential, ["Comfrey"]));
      const [comfrey] = await engineBots(url, credential, ["Comfrey"], ENGINE_READER);
      await engineFile(url, credential, comfrey!, "memory/answer.md", answer);
      await engineFile(url, credential, comfrey!, "memory/notes.md", "Noted.");
      const key = await engineTask(url, credential, comfrey!, "Read me answer.md", title);
      await until(
        "Comfrey's reply",
        async () =>
          (await engineReactions(url, credential, key)).some((each) => each.role === "bot") || null,
        120_000,
      );
      launch({ fresh: true, engine: true });
      await steps("inline-quote-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${comfrey}` }),
        ...openBotTasks(comfrey!),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "task-line", text: lit(title) }, 60_000),
        waitFor({ id: "composer-field" }, 120_000),
        waitFor({ text: lit(answer) }, 60_000),
      ]);
      // With a draft in the composer, quoting in place hides Send and keeps the draft on Cancel
      // and on Add to draft.
      await steps("inline-quote-draft", [
        typeInto("composer-field", draft),
        dismissKeyboard,
        still,
        { longPressOn: { text: lit(answer) } },
        waitFor("Quote", 10_000),
        see("Copy"),
        tap("Quote"),
        waitFor({ id: "inline-quote-bar" }, 10_000),
        see({ id: "turn-bot-quoted" }),
        see({ id: "quote-excerpt", text: ".*Comfrey.*ferns.*" }),
        see({ id: "quote-add" }),
        notSee({ id: "quote-send" }),
        tap({ id: "quote-cancel" }),
        waitGone({ id: "inline-quote-bar" }, 10_000),
        see({ id: "composer-field", text: lit(draft) }),
        { longPressOn: { text: lit(answer) } },
        waitFor("Quote", 10_000),
        tap("Quote"),
        waitFor({ id: "inline-quote-bar" }, 10_000),
        tap({ id: "quote-add" }),
        waitGone({ id: "inline-quote-bar" }, 10_000),
        see({ id: "composer-field", text: lit(draft) }),
        see({ id: "composer-quote" }),
        tap({ id: "composer-quote-remove" }),
        waitGone({ id: "composer-quote" }, 10_000),
        tap({ id: "composer-field" }),
        { eraseText: draft.length + 4 },
        dismissKeyboard,
        still,
      ]);
      // With an empty composer, Send is offered and sends the quoted occurrence directly.
      await picturedSteps("inline-quote-send", [
        { longPressOn: { text: lit(answer) } },
        waitFor("Quote", 10_000),
        tap("Quote"),
        waitFor({ id: "inline-quote-bar" }, 10_000),
        see({ id: "turn-bot-quoted" }),
        see({ id: "quote-send" }),
        tap({ id: "quote-comment" }),
        { runFlow: { when: { visible: "Continue" }, commands: [tap("Continue")] } },
        { inputText: comment },
        see({ id: "quote-comment", text: lit(comment) }),
        capture("inline-quote-bar"),
        tap({ id: "quote-send" }),
        waitGone({ id: "inline-quote-bar" }, 30_000),
        waitFor({ id: "quoted-passage" }, 60_000),
        see({ id: "quoted-passage-comment", text: lit(comment) }),
      ]);
      const sent = await until("the inline quote on the engine", async () => {
        const messages = await engineSent(url, credential, key);
        return messages.length === 2 ? messages : null;
      });
      const quoted = sent[1]!.quotes![0]!;
      expect(sent[1]).toEqual({
        text: "",
        files: [],
        links: [],
        quotes: [
          {
            messageId: expect.any(String),
            at: expect.any(Number),
            text: expect.stringContaining("ferns"),
            comment,
            cut: false,
            from: "Comfrey",
          },
        ],
      });
      expect(answer.slice(quoted.at, quoted.at + quoted.text.length)).toBe(quoted.text);
      await steps("inline-quote-jump", [
        tap({ id: "quoted-passage" }),
        waitFor({ id: "turn-bot-quoted" }, 10_000),
        see({ id: "quote-back" }),
        tap({ id: "quote-back" }),
        waitGone({ id: "quote-back" }, 10_000),
      ]);
    },
  );

  it(
    "on the engine: F-063 F-065: on iPhone, a task's chat opens on its title under the navigation bar, puts a stamp before the first message and after a pause, shows your messages as bubbles and the bot's words across the chat with its markdown and tables that scroll sideways, masks a setup code the bot repeats, and opens the run's activity to show its action lines",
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
      // Review teaches the app the code. Rue repeats only a sample the engine never issued.
      const sample = refusedLink(url);
      const code = new URL(sample).searchParams.get("code")!;
      onTestFinished(() => engineRemoveBots(url, credential, ["Rue"]));
      const [rue] = await engineBots(url, credential, ["Rue"], ENGINE_READER);
      await engineFile(
        url,
        credential,
        rue!,
        "memory/disk.md",
        [
          "Most of it is the **transcode cache**, old copies of films.",
          "- Films: 1.2 TB\n- Backups: 340 GB",
          `The setup code was ${code}.`,
        ].join("\n\n"),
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
          LINK_LIST,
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
      const proxy = new EngineProxy(url, "pair");
      onTestFinished(() => proxy.cut());
      const through = new URL(await proxy.start());
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(url, credential)));
      const checkLog = watchForLogTokens();
      launch({ fresh: true, engine: "joined" });
      await steps("engine-reading-review", [
        waitFor({ id: "welcome" }, 120_000),
        scrollTo({ id: "paste-setup-code" }, "DOWN"),
        tap({ id: "paste-setup-code" }),
        typeInto("setup-code-field", sample, { secret: true, from: "setup-code-field" }),
        { pressKey: "Enter" },
        waitFor({ id: "setup-code-review" }),
        scrollTo({ id: "setup-code-back" }, "UP"),
        tap({ id: "setup-code-back" }),
        waitFor({ id: "setup-code-field" }),
      ]);
      const link = await engineLink(url, credential, through.host);
      await withSetupCode("engine-reading-join", link, () =>
        steps(
          "engine-reading-join",
          [
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
            // Joining takes its time: Home first, then the row on it.
            waitFor({ id: "home" }, 120_000),
            homeRow({ id: `bot-${rue}` }),
          ],
          { discardArtifacts: true },
        ),
      );
      const openTask = [
        // Home fills in after joining, and after Back: the row is brought on screen as it is now.
        homeRow({ id: `bot-${rue}` }),
        ...openBotTasks(rue!),
        waitFor({ id: `bot-tasks-${rue}` }, 20_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "task-line", text: lit(TITLE) }, 60_000),
        // The title shows while the history still loads; the first message shows once it has.
        waitFor({ id: "turn-bot" }, 60_000),
      ];
      const backHome = [
        navBack(),
        waitFor({ id: `bot-tasks-${rue}` }, 20_000),
        ...backToBots(),
        waitFor({ id: "home" }, 20_000),
      ];
      await steps("engine-read-disk", [
        ...openTask,
        // Short enough that, opened at its end, its start is in view too.
        see({ id: "stamp", text: stampOf(askedFrom, askedTo), below: { id: "transcript-start" } }),
        see(lit(ASK)),
        see(said("Most of it is the transcode cache, old copies of films.")),
        notSee(said("**")),
        see(said("The setup code was •••.")),
      ]);
      expect((await screenText()).includes(code)).toBe(false);
      checkLog(code);
      await shoot("engine-transcript");
      // Your bubble on the right in your colour; the bot's words on the left with no fill behind
      // them (#2874).
      const at = await layout();
      const { width, user, bot } = chatBubbles(at);
      const pixel = screen(width);
      expect(near(pixel(user.x1 + 6, (user.y1 + user.y2) / 2), rgb(LIGHT["bubble-user"]))).toBe(
        true,
      );
      expect(near(pixel(bot.x1 + 2, (bot.y1 + bot.y2) / 2), rgb(LIGHT.bg))).toBe(true);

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
        await reset(() => proxy.restore());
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
      // A link to an ordinary site shows only its words, and its text's accessible name reads
      // its host after them (#3398). What a link to this iPhone shows beside its text is part of
      // the link's own text: the listener is on loopback, so each link to it says so there.
      const hiddenText = lit(HIDDEN_LINK_TEXT);
      const browserText = `${lit(browserUrl)}${beside("this iPhone")}`;
      await picturedSteps("engine-read-own-rest", [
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
        capture("engine-transcript-table"),
        scrollTo({ text: hiddenText }, "DOWN", TRANSCRIPT_SCROLL_MS),
        see({ text: `(?s).*${hiddenText}${beside("example\\.com")}.*` }),
        see({ text: lit("#3214") }),
        see({ text: `(?s).*${lit("#3215")}${beside("example\\.com")}.*` }),
        see({ text: lit("the guide") }),
        see({ text: `(?s).*${lit("the guide")}${beside("docs\\.example")}.*` }),
      ]);
      await shoot("engine-transcript-link-list");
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
          { text: `(?s).*Then sign in at .*${beside(lit(LOOKALIKE_HOST.ascii))}\\..*` },
          "DOWN",
          TRANSCRIPT_SCROLL_MS,
        ),
        see({
          text: `(?s).*Check the router's settings${beside(`${lit(ROUTER)}, your network`)} first\\..*`,
        }),
      ]);
      await shoot("engine-transcript-links");
      const lookalikeText = `${lit(lookalike().text)}${beside(`${lit(new URL(browserUrl).host)}, this iPhone`)}`;
      await steps("engine-not-links", [
        // A mailto address is its text: a tap does nothing, and touch and hold shows no link
        // address sheet, only text selection.
        ...scrollToChat(
          { text: lit("Write to the team for a copy.") },
          "DOWN",
          TRANSCRIPT_SCROLL_MS,
        ),
        tap({ text: lit("Write to the team for a copy.") }),
        { longPressOn: { text: lit("Write to the team for a copy.") } },
        waitFor("Copy", 10_000),
        notSee(lit(LINK_WORDS.outside)),
        tap({ text: lit("Write to the team for a copy.") }),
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
      onTestFinished(() => engineRemoveBots(url, credential, [LONG_BOT, "Jo"]));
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
      const at = Date.now() + 30 * 24 * 3_600_000;
      const ottoRoutine = async (name: string) => {
        const { made } = await engineCommand(url, credential, "checkin.create", {
          botId: otto,
          name,
          text: "Check the certificates and the backups.",
          schedule: { kind: "once", at },
          target: "new-task",
        });
        const id = made[0]!;
        onTestFinished(async () => {
          await engineCommand(url, credential, "checkin.remove", { checkInId: id });
        });
        return id;
      };
      const routine = await ottoRoutine(LONG_ROUTINE);
      // Its name sorts after the long one's, so it is below it in the list.
      const tidy = await ottoRoutine("Tidy");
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
          homeRow({ id: `bot-${otto}` }),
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
        const line = await heightOf(`task-title-${backup}`, "Log");
        expect(title).toBeGreaterThan(1.8 * line);
        await shoot("engine-long-tasks-largest");
        // The header, with the long name, reaches past the middle of the screen, where a scroll
        // would start, so the swipes start under it.
        const swipeTo = (id: string): Step => ({
          repeat: {
            times: 12,
            while: { notVisible: { id: `routine-${id}` } },
            commands: [{ swipe: { start: "50%,90%", end: "50%,62%", duration: 450 } }, still],
          },
        });
        /** A routine row's height, and that its accessible name starts with the whole name. */
        const rowHeightOf = async (id: string, name: string) => {
          const view = (await layout()).get(`routine-${id}`)?.[0];
          expect(view?.text.startsWith(`${name}, `)).toBe(true);
          return view!.y2 - view!.y1;
        };
        await steps("engine-long-routine-largest", [
          // Routines is in the navigation bar, above the tasks however far they scrolled.
          ...tapUntilShown({ text: "Routines" }, { id: "routines-screen" }, "Open Routines"),
          swipeTo(routine),
        ]);
        const routineHeight = await rowHeightOf(routine, LONG_ROUTINE);
        await shoot("engine-routines-long-largest");
        await steps("engine-long-control-routine", [swipeTo(tidy)]);
        // The rows differ only in their names: the long one's is taller by most of a line or
        // more, so its name wraps. `line` is the one-line task title's height at this size.
        expect(routineHeight - (await rowHeightOf(tidy, "Tidy"))).toBeGreaterThan(0.8 * line);
        await steps("engine-long-back-largest", [
          navBack(),
          waitFor({ id: `bot-tasks-${otto}` }),
          navBack(),
          waitFor(chatMore),
          see({ id: "title-pill", text: lit(LONG_BOT) }),
          navBack("Home"),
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
        await reset(() => textSize("large"));
      }
    },
  );

  it(
    "#1985: on the engine: on iPhone at the largest text size, a one-word bot name and task title longer than a line take one line on Home's rows, Recent and Tasks, never breaking inside the word",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      // The accessible names hold whole words, wherever the lines broke. A word longer than its
      // line is where a break inside a word shows: broken only at a space, the word is one line
      // ending in "…"; broken inside it, the word takes two lines or more.
      const WORD_BOT = "Mediaboxbackupsandcertificates";
      const WORD_TITLE = "Mediaboxbackupdrivefillinguptoo";
      onTestFinished(() => engineRemoveBots(url, credential, [WORD_BOT, "Jo"]));
      // Short names in the same places, one line at any size: the controls.
      const [word, jo] = await engineBots(url, credential, [WORD_BOT, "Jo"]);
      // Made one after another, so Recent lists them newest first: long, short, Jo's.
      const joLog = await engineNewTask(url, credential, jo!, "Log");
      const short = await engineNewTask(url, credential, word!, "Log");
      const long = await engineNewTask(url, credential, word!, WORD_TITLE);
      /** Each element's height, and that its accessible name starts with the whole words. */
      const heightOf = async (id: string, whole: string) => {
        const view = (await layout()).get(id)?.[0];
        expect(view?.text.startsWith(whole)).toBe(true);
        return view!.y2 - view!.y1;
      };
      const recent = (key: string) => ({ id: `recent-${lit(key)}` });
      launch({ fresh: true, engine: true });
      try {
        await steps("1985-word-home", [waitFor({ id: "home" }, 120_000), waitFor(recent(joLog))]);
        await shoot("1985-word-home");
        textSize("accessibility-extra-extra-extra-large");
        // Recent's rows differ only in their title or their bot's name.
        await steps("1985-word-recent-long", [
          scrollTo(recent(long), "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        await shoot("1985-word-recent-largest");
        const longRow = await heightOf(`recent-${long}`, `${WORD_TITLE}, ${WORD_BOT}, `);
        await steps("1985-word-recent-short", [
          scrollTo(recent(short), "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        const shortRow = await heightOf(`recent-${short}`, `Log, ${WORD_BOT}, `);
        await steps("1985-word-recent-jo", [
          scrollTo(recent(joLog), "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        const joRow = await heightOf(`recent-${joLog}`, "Log, Jo, ");
        await steps("1985-word-home-largest", [homeRow({ id: `bot-name-${word}` })]);
        const name = await heightOf(`bot-name-${word}`, WORD_BOT);
        await shoot("1985-word-home-largest");
        await steps("1985-word-home-control", [homeRow({ id: `bot-name-${jo}` })]);
        const line = await heightOf(`bot-name-${jo}`, "Jo");
        expect(name).toBeLessThan(1.5 * line);
        expect(Math.abs(longRow - shortRow), "Recent's title").toBeLessThan(0.5 * line);
        expect(Math.abs(shortRow - joRow), "Recent's bot name").toBeLessThan(0.5 * line);
        await steps("1985-word-tasks", [
          scrollTo({ id: `bot-${word}` }, "UP", LARGEST_TEXT_SCROLL_MS),
          ...openBotTasks(word!),
          scrollTo({ id: `task-title-${lit(long)}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        const title = await heightOf(`task-title-${long}`, WORD_TITLE);
        await shoot("1985-word-tasks-largest");
        await steps("1985-word-tasks-control", [
          scrollTo({ id: `task-title-${lit(short)}` }, "DOWN", LARGEST_TEXT_SCROLL_MS),
        ]);
        expect(title).toBeLessThan(1.5 * (await heightOf(`task-title-${short}`, "Log")));
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  it(
    "on the engine: hidden controls: a task names the computer its bot works on, Settings no Home and chats, Usage only the limits, and the composer no skill to attach; a held message still offers Reply",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      try {
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        for (const size of ["large", "accessibility-extra-extra-extra-large"] as const) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: true });
          const composer = await beforePicture(
            `engine-hidden-composer-${tag}`,
            [
              waitFor({ id: "home" }, 120_000),
              homeRow({ id: `bot-${ada}` }),
              tap({ id: `bot-${ada}` }),
              waitFor({ id: "composer-field" }, 60_000),
              typeInto("composer-field", "/"),
              // The engine answers with the bot's own skills and its agent's: Ada has none yet.
              waitFor({ id: "composer-menu-empty" }, 30_000),
              notSee({ text: ".*Your skill.*" }),
              notSee({ id: "skill-line" }),
              typeInto("composer-field", "Water the beds"),
              notSee({ id: "token-chip" }),
            ],
            "dark",
          );
          // Held, the bot's sent reply offers Reply, React and Copy: the engine keeps a reply's
          // reference. Sent once: Ada's second turn holds until it is stopped.
          if (tag === "default")
            composer.push(
              tap({ id: "send" }),
              waitFor(lit(ENGINE_REPLY), 120_000),
              waitGone({ id: "stop" }, 60_000),
              tap({ id: "message-actions" }),
              waitFor("Select Text", 10_000),
              see("Reply"),
              see("React"),
              see("Copy"),
              closeMenu,
              waitGone("Select Text", 10_000),
            );
          const task = await beforePicture(
            `engine-hidden-task-${tag}`,
            [
              ...composer,
              ...chatAction("Task details"),
              waitFor({ id: "task-info" }, 20_000),
              scrollTo({ id: "task-computer", text: lit(`${ENGINE_COMPUTER}, Connected`) }, "DOWN"),
            ],
            "dark",
          );
          const settings = await beforePicture(
            `engine-hidden-settings-${tag}`,
            [
              ...task,
              ...backToBots(),
              waitFor({ id: "home" }, 120_000),
              ...openSettings,
              waitFor({ id: "usage-open" }),
              notSee({ id: "conversation-open" }),
              notSee({ text: "Chats" }),
            ],
            "dark",
          );
          await steps(`engine-hidden-usage-${tag}`, [
            ...settings,
            tap({ id: "usage-open" }),
            waitFor({ id: "usage-screen" }, 20_000),
            waitFor({ text: "Limits" }, 20_000),
            notSee({ id: "usage-period-week" }),
            notSee({ id: "usage-all-total" }),
          ]);
          await shoot(`engine-hidden-usage-${tag}`, "dark");
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  // Only on CI: the picture goes through the Mac's own pasteboard, which `simctl pbsync` copies to
  // the device, and a run on a person's Mac would lose what they had copied.
  if (process.env.CI)
    it(
      "on the engine: pastes a picture #3221: a picture copied on the Mac and pasted with the field's Paste sits above the field, the words kept",
      { tags: ["engine"] },
      async () => {
        const engine = env.engine;
        if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
        onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
        const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
        const first = "Paste the screenshot";
        const key = await engineTask(engine.url, engine.credential, ada!, first);
        const folder = mkdtempSync(join(tmpdir(), "clawtrate-ios-paste-"));
        onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
        const png = join(folder, "shot.png");
        writeFileSync(
          png,
          encodePng({
            width: 8,
            height: 8,
            data: Uint8Array.from(
              Array.from({ length: 64 }, () => [...rgb("#2f9e44"), 255]).flat(),
            ),
          }),
        );
        execFileSync("osascript", [
          "-e",
          `set the clipboard to (read (POSIX file "${png}") as «class PNGf»)`,
        ]);
        simctlOnce(["pbsync", "host", env.device]);
        const field = { id: "composer-field" };
        const task = { id: `task-${lit(key)}` };
        const words = "Why is this full";
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        try {
          launch({ fresh: true, engine: true });
          await steps("engine-paste-open", [
            waitFor({ id: "home" }, 120_000),
            homeRow({ id: `bot-${ada}` }),
            ...openBotTasks(ada!),
            waitFor(task, 60_000),
            tap(task),
            waitFor(field, 60_000),
            typeInto("composer-field", words),
          ]);
          await steps("engine-paste-image", [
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
            // The row's name and size are its child's words.
            waitFor("Pasted image\\.png, .*", 30_000),
            waitFor({ ...field, text: lit(words) }, 15_000),
          ]);
          await shoot("engine-paste-image", "dark");
          // Nothing is sent until Send: the task has only the message it was made with.
          expect(
            (await engineSent(engine.url, engine.credential, key)).map((sent) => sent.text),
          ).toEqual([first]);
        } finally {
          await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
        }
      },
    );

  it(
    "on the engine: sends a file: a picture and a Markdown file from Files go with a thread-link chip on one message, its card shows both, and the engine's message names the linked task",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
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
        homeRow({ id: `bot-${ada}` }),
        ...openBotTasks(ada!),
        waitFor(task, 60_000),
        tap(task),
        waitFor({ id: "composer-field" }, 60_000),
      ];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-send-open", card());
        await steps("engine-attach-menu", [tap({ id: "attach" }), waitFor("Files", 10_000)]);
        await shoot("engine-attach-menu");
        simctlOnce(["ui", env.device, "appearance", "dark"]);
        await steps("engine-attach-menu-close", [closeMenu, waitGone("Files", 10_000)]);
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
          see({ id: "bot-file-info", text: "roses\\.md, .*" }),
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
          // The chat opens on its latest, the reply under the message: the picture is above it.
          ...scrollToChat(
            { id: "sent-picture", text: "Your picture: .*\\.png" },
            "UP",
            LARGEST_TEXT_SCROLL_MS,
          ),
        ]);
        await shoot("engine-sent-files-ax5", "dark");
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: a bot's file and picture: a picture and a Markdown file the bot hands over show in the chat, the picture opens in the viewer and Save offers the file whole",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Fern"]));
      const [fern] = await engineBots(engine.url, engine.credential, ["Fern"]);
      const key = await engineHandedFiles(engine.url, engine.credential, fern!);
      const task = { id: `task-${lit(key)}` };
      // VoiceOver's words for any picture a bot hands over: one here.
      const picture = { id: "bot-picture", text: "A picture the bot handed over" };
      const file = { id: "bot-file-info", text: "notes\\.md.*" };
      const open = (largest = false): Step[] => [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${fern}` }),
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
        await picturedSteps("engine-bot-file-closed", [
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
          capture("engine-bot-file-open", "dark"),
          ...tapUntilGone({ point: "75%,11%" }, "Save to Files", "Tap outside the share sheet"),
          see(save),
        ]);
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-bot-picture-ax5", open(true));
        await shoot("engine-bot-picture-ax5", "dark");
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: a bot's picture: Change picture saves a creature to the engine, the profile shows it, and the editor opens on it again after a relaunch",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const change = { id: "profile-change-picture", text: lit("Change Ada's picture") };
      const save = { id: "profile-edit-save" };
      const openProfile: Step[] = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${ada}` }),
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
          await picturedSteps(`engine-picture-save-${tag}`, [
            ...openProfile,
            tap(change),
            waitFor(save, 20_000),
            ...choose("creature-lantern"),
            ...choose(`creature-${color}`),
            waitFor({ ...save, enabled: true }),
            capture(`engine-picture-editor-${tag}`, "dark"),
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
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: F-050 F-276 F-464: on iPhone, Delete bot… on a bot's profile lists what goes and what stays, deletes it with its folder once its name is typed, and goes Home without it in Home, Recent or search; the other bot and its files stay",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Pip", "Otto"]));
      const [pip, otto] = await engineBots(url, credential, ["Pip", "Otto"]);
      const roses = await engineTask(url, credential, pip!, "Water the roses", "Roses");
      const form = process.env.CLAWTRATE_IOS_FORM === "duo" ? "duo-folded" : "iphone";
      const folder = { id: "bot-delete-folder" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await picturedSteps("engine-delete-bot-sheet", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: `recent-preview-${roses}`, text: lit(ENGINE_REPLY) }, 120_000),
          tap({ id: `bot-${pip}` }),
          waitFor({ id: "title-pill", text: "Pip" }),
          tap({ id: "title-pill", text: "Pip" }),
          waitFor({ id: "bot-profile" }, 20_000),
          scrollTo({ id: "profile-delete", text: "Delete bot…" }, "DOWN"),
          capture(`2818-profile-delete-${form}`, "dark"),
          tap({ id: "profile-delete" }),
          waitFor({ id: "bot-delete-title", text: lit("Delete Pip?") }, 30_000),
          see({
            id: "bot-delete-lead",
            text: lit("You can undo this right after you delete Pip."),
          }),
          // The app names the engine's computer, though it holds the owner's credential.
          see({ text: `${lit(ENGINE_COMPUTER)} removes` }),
          // The folder switch starts off; on, the folder moves to what goes.
          see({ ...folder, checked: false, enabled: true }),
        ]);
        await shoot(`2970-delete-sheet-kept-${form}`, "dark");
        await picturedSteps("engine-delete-bot-confirm", [
          // The flow's first touch, after the shot: a tap the Simulator drops is tapped again.
          ...tapUntilShown(folder, { ...folder, checked: true }, "Turn on the folder switch"),
          // With its folder gone there is nothing to bring back.
          see({ id: "bot-delete-lead", text: lit("Deleting Pip can't be undone.") }),
          scrollTo({ id: "bot-delete-type" }, "DOWN"),
          capture(`2818-delete-sheet-folder-${form}`, "dark"),
          tap({ id: "bot-delete-type" }),
          {
            runFlow: {
              when: { visible: { text: "Continue" } },
              commands: [tap({ text: "Continue" })],
            },
          },
          { inputText: "Pip" },
          // Delete is under the keyboard: a swipe there would type into the name. Delete is enabled
          // only once the name typed is the bot's.
          "hideKeyboard",
          scrollTo({ id: "bot-delete-confirm", text: "Delete Pip", enabled: true }, "DOWN"),
          tap({ id: "bot-delete-confirm" }),
          waitFor({ id: "bot-delete-title", text: lit("Pip is deleted, with its folder") }, 60_000),
        ]);
        await shoot(`2889-delete-result-${form}`, "dark");
        await steps("engine-delete-bot-home", [
          tap({ id: "bot-delete-cancel", text: "Close" }),
          waitFor({ id: "home" }, 60_000),
          waitGone({ id: `bot-${pip}` }, 30_000),
          notSee({ id: `recent-preview-${roses}` }),
          see({ id: `bot-name-${otto}`, text: "Otto" }),
          tap(homeBar.search),
          waitFor(searchField(), 20_000),
          { inputText: "Roses" },
          // The words are in the status row's text, not on the row itself.
          waitFor({ text: lit("No results for “Roses”.") }, 30_000),
        ]);
        // The other bot keeps its folder: its job is read from its own file there.
        expect((await engineBotNamed(url, credential, "Otto")).job).toBe(
          "Otto looks after the garden.",
        );
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: New bot's set-up ask: Create and set up makes the bot and its main task opens with the ask to set itself up for its job",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
      // One bot already, so New bot is the regular one, with its job and account.
      await engineBots(engine.url, engine.credential, ["Ada"]);
      const name = "Bea";
      const job = "Keeps my reading list.";
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        const typeJob = async (size: "default" | "ax5") => {
          launch({ fresh: true, engine: true });
          textSize(size === "default" ? "large" : "accessibility-extra-extra-extra-large");
          await steps(`engine-new-bot-job-${size}`, [
            waitFor({ id: "home" }, 120_000),
            waitFor({ id: "new-bot-open" }, 60_000),
            tap({ id: "new-bot-open" }),
            typeInto("new-bot-name", name),
            // The name's Return goes on to the job field, as a person does.
            { pressKey: "Enter" },
            { inputText: job },
            see({ id: "new-bot-job", text: lit(job) }),
          ]);
          await shoot(`engine-new-bot-job-${size}`, "dark");
        };
        if (await shoot()) await typeJob("default");
        await typeJob("ax5");
        // A reading taken while the sheet still moves can find it where it doesn't stay: measure
        // only once two readings in a row agree on where `ids` are. One reading can take longer than
        // the usual minute on a busy Mac, so the wait has room for two, and the log has each one's
        // time and what it found: whether the sheet moved, or there was no second reading.
        const atRest = (name: string, ids: readonly string[]) => {
          let last: string | undefined;
          let reading = 0;
          let began = performance.now();
          return waitForLayout(
            `${name}: ${ids.join(", ")} at rest`,
            (at) => {
              const now = JSON.stringify(ids.map((id) => at.get(id) ?? null));
              const settled = ids.every((id) => at.has(id)) && now === last;
              const found = ids.map((id) => {
                const boxes = at.get(id)?.map(({ y1, y2 }) => `${y1} to ${y2}`);
                return `${id} ${boxes?.join(" and ") ?? "not seen"}`;
              });
              const took = Math.round((performance.now() - began) / 1000);
              const clock = new Date().toISOString().slice(11, 19);
              console.log(
                `${clock} ${name}, reading ${(reading += 1)}: ${took} s, ${found.join(", ")}`,
              );
              last = now;
              began = performance.now();
              return settled ? at : null;
            },
            { ms: 180_000 },
          );
        };
        const typing = await atRest("the job typed", [
          "new-bot-close",
          "new-bot-job",
          "new-bot-foot",
          "new-bot-next",
        ]);
        const [field] = typing.get("new-bot-job")!;
        const [typingFoot] = typing.get("new-bot-foot")!;
        // Under the header, above the foot that sits on the keyboard, with Next whole in it.
        expect(field!.y1).toBeGreaterThanOrEqual(typing.get("new-bot-close")![0]!.y2);
        // The two meet, and each is read in whole points.
        expect(field!.y2).toBeLessThanOrEqual(typingFoot!.y1 + 1);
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
          const grown = await atRest(`the job ${at}`, ["new-bot-job", "new-bot-foot"]);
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
        // The page's own sentence says to choose; the foot's note to choose is left out here. The
        // note comes with the accounts, and would sit under Create, cut off where the foot ends:
        // the layout has it, as it has the accounts, whether they show or not.
        const choose = "Choose an account.";
        const accounts = await waitForLayout(
          "the accounts and Create",
          (at) => (at.has("new-bot-account") && at.has("new-bot-create") ? at : null),
          { accessibleText: choose, ms: 60_000 },
        );
        expect(accounts.get(choose), "the foot's note to choose").toBeUndefined();
        // The foot keeps to its share of the sheet, and the accounts scroll into reach above it.
        const picking = await atRest("the accounts", ["new-bot", "new-bot-foot"]);
        const [foot] = picking.get("new-bot-foot")!;
        const [sheet] = picking.get("new-bot")!;
        expect(foot!.y2 - foot!.y1).toBeLessThanOrEqual((sheet!.y2 - sheet!.y1) * 0.36);
        // At the list's end the last account shows whole between the header and the foot, and the
        // list has room for each account. Maestro counts a row behind the foot as in view, so the
        // list is swiped to its end instead of scrolled to a row.
        await steps("engine-new-bot-account-end-ax5", [
          {
            repeat: {
              times: 6,
              commands: [{ swipe: { start: "50%,50%", end: "50%,15%", duration: 400 } }],
            },
          },
          still,
        ]);
        const end = await atRest("the accounts' end", ["new-bot-body", "new-bot-account"]);
        const [list] = end.get("new-bot-body")!;
        const rows = end.get("new-bot-account")!;
        const last = rows.at(-1)!;
        expect(last.y1).toBeGreaterThanOrEqual(list!.y1);
        expect(last.y2).toBeLessThanOrEqual(list!.y2);
        // The last account can be the shortest: its title fits one line with no check mark beside it.
        for (const row of rows)
          expect(row.y2 - row.y1, row.text).toBeLessThanOrEqual(list!.y2 - list!.y1);
        await steps("engine-new-bot-account-chosen-ax5", [
          tap({ id: "new-bot-account", text: lit(last.text) }),
        ]);
        await shoot("engine-new-bot-account-chosen-ax5", "dark");
        await steps("engine-new-bot-ax5-close", [
          tap({ id: "new-bot-back" }),
          tap({ id: "new-bot-close" }),
          waitGone({ id: "new-bot" }, 20_000),
        ]);
        textSize("large");
        await picturedSteps("engine-new-bot-create", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: "new-bot-open" }, 60_000),
          tap({ id: "new-bot-open" }),
          typeInto("new-bot-name", name),
          typeInto("new-bot-job", job),
          // Its look is on this page too: the starter creature is kept.
          tap({ id: "new-bot-next" }),
          waitFor({ id: "new-bot-create", text: "Create and set up" }, 60_000),
          // The engine has no gateway to choose an account.
          notSee({ id: "new-bot-gateway-choice" }),
          capture("engine-new-bot-account-default", "dark"),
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
          // The first message can be taller than the folded Duo's whole chat at this size.
          scrollTo({ id: "transcript-start" }, "UP", LARGEST_TEXT_SCROLL_MS),
          see({ id: "turn-user", text: said(MADE_SETUP_ASK) }),
          notSee({ text: `(?s).*${lit("What you're for")}.*` }),
        ]);
        await shoot("engine-new-bot-setup-ask-ax5", "dark");
        // The composer's + sits on its one line, not under it.
        const composer = await layout();
        const [plus] = composer.get("attach")!;
        const [line] = composer.get("composer-field")!;
        expect(Math.abs((plus!.y1 + plus!.y2) / 2 - (line!.y1 + line!.y2) / 2)).toBeLessThan(2);
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: #5572: on iPhone, New bot says on its row that an agent isn't signed in, and keeps Create off with the reason while the chosen one is signed out",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own: the shared one has only Codex, signed in.
      const at = await serveSignedOutEngine();
      onTestFinished(() => at.close());
      // One bot already, so New bot is the regular one.
      await engineBots(at.url, at.credential, ["Ada"]);
      process.env.CLAWTRATE_IOS_ENGINE = at.url;
      process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = at.credential;
      try {
        launch({ fresh: true, engine: true });
      } finally {
        process.env.CLAWTRATE_IOS_ENGINE = shared.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
      }
      const signedOut = (agent: string) => ({
        id: "new-bot-account",
        text: `.*${agent}.*${lit("Not signed in")}.*`,
      });
      await steps("engine-new-bot-signed-out-row", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "new-bot-open" }, 60_000),
        tap({ id: "new-bot-open" }),
        typeInto("new-bot-name", "Bea"),
        typeInto("new-bot-job", "Keeps my reading list."),
        tap({ id: "new-bot-next" }),
        // Claude Code is signed out: its row says so. Codex can answer, and is chosen.
        waitFor({ ...signedOut("Claude"), enabled: false }, 60_000),
        tap({ id: "new-bot-account", text: ".*Codex.*" }),
        see({ id: "new-bot-create", enabled: true }),
      ]);
      await at.signOut();
      try {
        await picturedSteps("engine-new-bot-signed-out", [
          waitFor(
            {
              id: "new-bot-cant-run",
              // By the computer's name, never "this Mac", though the app holds the owner's credential.
              text: lit(`Codex isn't signed in on ${ENGINE_COMPUTER}, so it can't run this bot.`),
            },
            60_000,
          ),
          see({ ...signedOut("Codex"), enabled: false }),
          see({ id: "new-bot-create", enabled: false }),
          still,
          capture("engine-new-bot-signed-out"),
        ]);
        if (await shoot()) {
          textSize("accessibility-extra-extra-extra-large");
          await steps("engine-new-bot-signed-out-ax5", [still]);
          await shoot("engine-new-bot-signed-out-ax5");
        }
      } finally {
        await reset(() => textSize("large"));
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
    "on the engine: #1837: on iPhone at the largest text size, New bot opens with the keyboard closed, Name takes typing, and the picker reaches Magenta and makes the bot in it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const name = "Madder";
      const job = "Keeps my reading list.";
      onTestFinished(() => engineRemoveBots(url, credential, ["Woad", name]));
      // One bot already, so New bot is the regular one, with its job and account.
      await engineBots(url, credential, ["Woad"]);
      // Maestro's view of the keyboard: its suggestions, or its keys without them.
      const keyboard = (at: Awaited<ReturnType<typeof layout>>) =>
        ["SystemInputAssistantView", "inputView"].flatMap((id) => at.get(id) ?? []);
      const magenta = { id: "creature-magenta" };
      try {
        textSize("accessibility-extra-extra-extra-large");
        launch({ fresh: true, engine: true });
        await steps("1837-open", [
          waitFor({ id: "home" }, 120_000),
          waitFor({ id: "new-bot-open" }, 60_000),
          tap({ id: "new-bot-open" }),
          waitFor({ id: "new-bot-name" }, 20_000),
          still,
        ]);
        expect(keyboard(await layout()), "the keyboard as New bot opens").toEqual([]);
        // On a 375-point iPhone SE, Name opens behind the pinned Next, and a tap on it lands on
        // Next. Drag the form up, slowly so it doesn't coast, until Name is clear of the buttons.
        for (let drag = 0; ; drag += 1) {
          const at = await layout();
          const [field] = at.get("new-bot-name") ?? [];
          const [foot] = at.get("new-bot-foot") ?? [];
          if (field && foot && field.y2 <= foot.y1) break;
          if (!field || !foot || drag === 3)
            throw new Error(
              `Name stays behind New bot's buttons: ${whereAre(at, "new-bot-name", "new-bot-foot")}`,
            );
          // Past the overlap, room for the touch to travel before the form starts to scroll.
          const from = foot.y1 - 8;
          const to = from - (field.y2 - foot.y1) - 32;
          await steps(`1837-name-clear-${drag + 1}`, [
            { swipe: { start: `8,${from}`, end: `8,${to}`, duration: 1_500 } },
          ]);
        }
        await steps("1837-name", [
          tap({ id: "new-bot-name" }),
          // A fresh device's first keyboard shows its tip about sliding to type.
          still,
          {
            runFlow: {
              when: { visible: { text: "Continue" } },
              commands: [tap({ text: "Continue" })],
            },
          },
          typeInto("new-bot-name", name),
          { pressKey: "Enter" },
          { inputText: job },
          see({ id: "new-bot-job", text: lit(job) }),
        ]);
        // The same reading that found no keyboard finds it now.
        await waitForLayout("the keyboard up for New bot", (at) => keyboard(at).length || null, {
          ms: 60_000,
        });
        await steps("1837-magenta", [
          // The job field's Done puts the keyboard away. With it up, the pinned Next sits at the
          // screen's middle, where Maestro starts each scroll.
          { pressKey: "Enter" },
          still,
          scrollTo({ id: "new-bot-picture" }, "UP", LARGEST_TEXT_SCROLL_MS),
          tap({ id: "new-bot-picture" }),
          {
            scrollUntilVisible: {
              element: magenta,
              direction: "DOWN",
              centerElement: true,
              timeout: LARGEST_TEXT_SCROLL_MS,
            },
          },
          still,
          // A picker choice is a radio: iOS gives its state only in its words, never as `checked`.
          ...tapUntilShown(magenta, { ...magenta, text: "radio button, checked" }, "Magenta"),
        ]);
        await shoot("1837-new-bot-magenta-ax5");
        const codex = { id: "new-bot-account", text: ".*Codex.*" };
        await steps("1837-create", [
          tap({ id: "new-bot-next" }),
          waitFor({ id: "new-bot-create" }, 60_000),
          scrollTo(codex, "DOWN", LARGEST_TEXT_SCROLL_MS),
          tap(codex),
          tap({ id: "new-bot-create" }),
          waitGone({ id: "new-bot" }, 120_000),
          waitFor({ id: "transcript" }, 60_000),
          waitFor({ id: "turn-bot" }, 120_000),
        ]);
        const made = await engineBotNamed(url, credential, name);
        const avatar = (await enginePicture(url, credential, made.id)) ?? "";
        expect(choiceFromPicture(avatar)?.color).toBe("magenta");
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  it(
    "on the engine: F-476 F-477: on iPhone, Settings › Subscriptions lists each plan with its state and the bots on it, renames an added one, and a bot opens",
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
      await picturedSteps("engine-providers-bot", [
        waitFor({ id: "home" }, 120_000),
        ...openSettings,
        scrollTo({ id: "providers-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "providers-open" }),
        waitFor({ id: "providers" }, 20_000),
        waitFor(
          { id: "provider-codex:codex", text: "Your ChatGPT plan.*Codex.*Signed in" },
          30_000,
        ),
        scrollTo({ id: `provider-bot-${valerian}`, text: "Valerian" }, "DOWN"),
        scrollTo({ id: added, text: ".*Cold frame.*" }, "DOWN"),
        capture("engine-providers", "dark"),
        tap({ id: `provider-rename-codex:${frame}` }),
        waitFor({ id: "provider-rename-field" }, 20_000),
        typeInto("provider-rename-field", "Glasshouse"),
        tap({ id: "provider-rename-done" }),
        waitFor({ id: added, text: ".*Glasshouse.*" }, 30_000),
        capture("engine-providers-renamed", "dark"),
        scrollTo({ id: `provider-bot-${valerian}` }, "UP"),
        tap({ id: `provider-bot-${valerian}` }),
        waitFor({ id: "composer-field" }, 60_000),
      ]);
      await shoot("engine-providers-bot", "dark");
    },
  );

  it(
    "on the engine: #5615: on iPhone, a signed-out Kiro in Settings › Subscriptions has Sign in, which asks how the person signs in and shows the code for Amazon's page beside Cancel, which stops that sign-in and brings Sign in back; the row turns Signed in once Kiro is",
    { tags: ["engine"] },
    async () => {
      const shared = env.engine;
      if (!shared) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // An engine of this check's own with Kiro on its computer, signed out: the shared one has
      // Codex alone.
      const kiro = await serveKiroEngine();
      onTestFinished(() => kiro.close());
      await engineBots(kiro.url, kiro.credential, ["Pip"]);
      simctlOnce(["ui", env.device, "appearance", "light"]);
      process.env.CLAWTRATE_IOS_ENGINE = kiro.url;
      process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = kiro.credential;
      try {
        launch({ fresh: true, engine: true });
      } finally {
        process.env.CLAWTRATE_IOS_ENGINE = shared.url;
        process.env.CLAWTRATE_IOS_ENGINE_CREDENTIAL = shared.credential;
      }
      const start = { id: "providers-sign-in-start-kiro", text: "Sign in, .*" };
      const question = { text: lit("How do you sign in to Kiro?") };
      await picturedSteps("engine-kiro-sign-in", [
        waitFor({ id: "home" }, 120_000),
        ...openSettings,
        scrollTo({ id: "providers-open" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "providers-open" }),
        waitFor({ id: "providers" }, 20_000),
        scrollTo(start, "DOWN", 30_000),
        see({ text: lit(DEVICE_START.kiro!) }),
        notSee({ id: "providers-copy-kiro" }),
        tap(start),
        waitFor(question, 20_000),
        ...Object.values(SIGN_IN_ACCOUNTS).map((words) => see({ text: lit(words) })),
        still,
        capture("engine-kiro-sign-in-question", "light"),
        tap({ text: lit(SIGN_IN_ACCOUNTS.github) }),
        waitGone(question, 10_000),
        waitFor({ id: "providers-sign-in-code-kiro", text: lit(KIRO_SIGN_IN.code) }, 30_000),
        see({ text: lit(DEVICE_LINE.kiro!) }),
        see({ id: "providers-sign-in-open-kiro" }),
        see({ id: "providers-sign-in-cancel-kiro", text: "Cancel" }),
        still,
        capture("engine-kiro-sign-in-code", "light"),
        tap({ id: "providers-sign-in-cancel-kiro" }),
        waitGone({ id: "providers-sign-in-code-kiro" }, 20_000),
        waitFor({ ...start, enabled: true }, 20_000),
        see({ text: lit(DEVICE_START.kiro!) }),
      ]);
      expect(kiro.stopped).toEqual(["github"]);
      await steps("engine-kiro-sign-in-again", [
        tap(start),
        waitFor(question, 20_000),
        tap({ text: lit(SIGN_IN_ACCOUNTS.github) }),
        waitGone(question, 10_000),
        waitFor({ id: "providers-sign-in-code-kiro", text: lit(KIRO_SIGN_IN.code) }, 30_000),
      ]);
      expect(kiro.asked).toEqual(["github", "github"]);
      kiro.signIn();
      await steps("engine-kiro-signed-in", [
        waitGone({ id: "providers-sign-in-kiro" }, 60_000),
        scrollTo({ id: "provider-kiro:kiro", text: ".*Signed in" }, "UP", 30_000),
      ]);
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
      await picturedSteps("engine-new-bot-job-given", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: "new-bot-open" }, 60_000),
        tap({ id: "new-bot-open" }),
        still,
        typeInto("new-bot-name", name),
        // Next stays above the keyboard. With no job it focuses the empty field.
        tap({ id: "new-bot-next" }),
        waitFor({ id: "new-bot-job-error", text: lit(NEEDS_A_JOB) }),
        capture("engine-new-bot-job-required"),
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
        // On the folded Duo the colour can be behind Next while Maestro still sees it.
        {
          scrollUntilVisible: {
            element: { id: "creature-black" },
            direction: "DOWN",
            centerElement: true,
            timeout: SETTINGS_SCROLL_MS,
          },
        },
        still,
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

      // Maestro counts a control under the keyboard as visible, so the field and its Save are
      // measured against the keyboard's top: its suggestions, or its keys without them.
      const keyboardParts = ["SystemInputAssistantView", "inputView"];
      const aboveKeyboard = (when: string) => {
        // A read while the keyboard still rises can find the field above it: measure only once
        // the keyboard's top is where the last read left it. One read can take longer than the
        // usual minute on a busy Mac, so the wait has room for two.
        let lastTop: number | undefined;
        return waitForLayout(
          `${when}: the job field and Save above the keyboard`,
          (at) => {
            const keyboard = keyboardParts.flatMap((id) => at.get(id) ?? []);
            const field = at.get("bot-job-field")?.[0];
            const save = at.get("bot-job-save")?.[0];
            const top = Math.min(...keyboard.map((part) => part.y1));
            const settled = top === lastTop;
            lastTop = top;
            return field &&
              save &&
              keyboard.length > 0 &&
              settled &&
              Math.max(field.y2, save.y2) <= top
              ? true
              : null;
          },
          {
            ms: 180_000,
            describe: (at) =>
              ["bot-job-field", "bot-job-save", ...keyboardParts]
                .map((id) => `${id} ${JSON.stringify(at.get(id)?.[0] ?? null)}`)
                .join("; "),
          },
        );
      };
      const changed = "Keeps my reading list and notes.";
      const draft = "Keeps my reading list";
      await steps("engine-new-bot-job-settings", [
        navBack("Home"),
        homeRow({ id: `bot-${made.id}` }),
        ...openBotTasks(made.id),
        tap({ id: "bot-name", text: lit(name) }),
        // The job is below the profile header. Scrolling while it loads can carry it offscreen.
        waitFor({ id: "bot-job-value", text: lit(job) }, 30_000),
        // Only until Change shows, near the foot of the screen, as a person scrolls.
        scrollTo({ id: "bot-job-change" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "bot-job-change" }),
      ]);
      await aboveKeyboard("Change");
      await steps("engine-new-bot-job-draft", [typeInto("bot-job-field", draft), still]);
      // The connection drops while the draft is open, and the bot gets a label the phone can't
      // hear of then. The field stays with the draft and the keyboard; once the profile shows the
      // label, the phone has read the engine again, and the draft is still there, unsaved.
      const label = "Bookshelf";
      await link.cut();
      try {
        await engineCommand(url, credential, "bot.update", { botId: made.id, label });
      } finally {
        await reset(() => link.restore());
      }
      await steps("engine-new-bot-job-restored", [
        waitFor({ id: "bot-job-field", text: lit(draft) }, 120_000),
      ]);
      await aboveKeyboard("the reconnect");
      await shoot("engine-new-bot-job-restored");
      await steps("engine-new-bot-job-label", [
        { pressKey: "Enter" },
        still,
        scrollTo({ text: lit(label) }, "UP", SETTINGS_SCROLL_MS),
        waitFor({ text: lit(label) }, 120_000),
        scrollTo({ id: "bot-job-field" }, "DOWN", SETTINGS_SCROLL_MS),
        see({ id: "bot-job-field", text: lit(draft) }),
      ]);
      expect((await engineBotNamed(url, credential, name)).job).toBe(job);
      // Maestro aims a tap from the screen as it read it before waiting for it to stop moving.
      // Waiting first aims from the profile at rest.
      await steps("engine-new-bot-job-typed", [still, typeInto("bot-job-field", changed), still]);
      await aboveKeyboard("typing");
      // One press, with the keyboard up.
      await steps("engine-new-bot-job-save", [
        tap({ id: "bot-job-save", enabled: true }),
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Hazel"]));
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
          homeRow({ id: `bot-${hazel}` }),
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
        await picturedSteps("engine-rename-line-ax5", [
          scrollTo(madeLine, "UP", 60_000),
          scrollTo({ id: "made-line-undo", text: "Undo" }, "DOWN"),
          capture("engine-made-line-ax5", "dark"),
          scrollTo(undoName, "DOWN", 60_000),
        ]);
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
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: learned skill row: a skill the bot writes in a turn is a row with Undo, in the Mac's words, and Undo archives it and says so",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const name = "Ines";
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, [name]));
      const [bot] = await engineBots(engine.url, engine.credential, [name]);
      const key = await engineLearnedSkill(engine.url, engine.credential, bot!);
      const task = { id: `task-${lit(key)}` };
      const row = { id: "bot-line-words", text: lit(`Learned a skill: ${LEARNED_SKILL}`) };
      const undo = { id: "skill-line-undo", text: lit(`Undo: Learned a skill: ${LEARNED_SKILL}`) };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-learned-skill", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${bot}` }),
          ...openBotTasks(bot!),
          waitFor(task, 60_000),
          tap(task),
          waitFor({ id: "composer-field" }, 60_000),
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitFor(row, 60_000),
          see(undo),
          still,
        ]);
        await shoot("engine-learned-skill", "dark");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        await pause(1500);
        await picturedSteps("engine-learned-skill-undone", [
          see(row),
          still,
          capture("engine-learned-skill", "light"),
          tap(undo),
          waitFor(
            { id: "bot-line-words", text: lit(`Archived the skill ${LEARNED_SKILL}`) },
            60_000,
          ),
          notSee({ id: "skill-line-undo" }),
          still,
        ]);
        await shoot("engine-learned-skill-undone", "light");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: #4125: a bot's move to another model is its own line with Undo: back to what it ran on, and its read of the models a quiet line, in the Mac's words; Undo puts it back and says so",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const name = "Rowan";
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, [name]));
      const [bot] = await engineBots(engine.url, engine.credential, [name]);
      const key = await engineMovedLines(engine.url, engine.credential, bot!);
      const task = { id: `task-${lit(key)}` };
      const moved = {
        id: "bot-line-words",
        text: lit(`${name} moved itself to Garden Small on your ChatGPT plan.`),
      };
      const read = {
        id: "engine-line",
        text: lit(`${name} read the models for your ChatGPT plan again: 2 models listed.`),
      };
      const undo = { id: "runs-on-line-undo", text: lit("Undo: back to your ChatGPT plan") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-runs-on-lines", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${bot}` }),
          ...openBotTasks(bot!),
          waitFor(task, 60_000),
          tap(task),
          waitFor({ id: "composer-field" }, 60_000),
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitFor(moved, 60_000),
          see(undo),
          see(read),
          still,
        ]);
        await shoot("engine-runs-on-lines", "dark");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        await pause(1500);
        await picturedSteps("engine-runs-on-undone", [
          see(moved),
          still,
          capture("engine-runs-on-lines", "light"),
          tap(undo),
          waitFor(
            { id: "bot-line-words", text: lit(`${name} moved back to your ChatGPT plan.`) },
            60_000,
          ),
          notSee({ id: "runs-on-line-undo" }),
          still,
        ]);
        await shoot("engine-runs-on-undone", "light");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: #4142: a bot's change to its own job, instructions and Ask before changes is its own line with Undo, in the Mac's words, the new job in grey; Undo puts each back and says so",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const name = "Linden";
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, [name]));
      const [bot] = await engineBots(engine.url, engine.credential, [name]);
      const key = await engineOwnSettingLines(engine.url, engine.credential, bot!);
      const task = { id: `task-${lit(key)}` };
      const said = (words: string) => ({ id: "bot-line-words", text: lit(words) });
      const undo = (words: string) => ({ id: "setting-line-undo", text: lit(`Undo: ${words}`) });
      const job = `${name} changed its job.`;
      const instructions = `${name} changed its instructions.`;
      const asking = `${name} turned on Ask before changes.`;
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-own-setting-lines", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${bot}` }),
          ...openBotTasks(bot!),
          waitFor(task, 60_000),
          tap(task),
          waitFor({ id: "composer-field" }, 60_000),
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitFor(said(asking), 60_000),
          see(undo(asking)),
          see(said(instructions)),
          see(undo(instructions)),
          see(said(job)),
          see({ id: "made-line-job", text: lit(`“${ENGINE_NEW_JOB}”`) }),
          see(undo(job)),
          still,
        ]);
        await shoot("engine-own-setting-lines", "dark");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        await pause(1500);
        await picturedSteps("engine-own-setting-undone", [
          see(said(asking)),
          still,
          capture("engine-own-setting-lines", "light"),
          tap(undo(asking)),
          waitFor(said("Ask before changes is off again."), 60_000),
          notSee(undo(asking)),
          tap(undo(job)),
          waitFor(said(`${name}'s earlier job is back.`), 60_000),
          notSee({ id: "made-line-job" }),
          notSee(undo(job)),
          see(undo(instructions)),
          still,
        ]);
        await shoot("engine-own-setting-undone", "light");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: #4277: a bot's change to how hard it thinks, its fast mode and one of its routines is each its own line with Undo, in the Mac's words, the routine's naming its new kind of schedule; Undo puts each back and says so",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const name = "Willow";
      onTestFinished(() => engineRemoveBots(url, credential, [name]));
      const [bot] = await engineBots(url, credential, [name]);
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: bot,
        name: "Morning rounds",
        text: "Water the beds.",
        schedule: { kind: "every", ms: 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const checkInId = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId });
      });
      const key = await engineRunSettingLines(url, credential, bot!);
      const task = { id: `task-${lit(key)}` };
      const said = (words: string) => ({ id: "bot-line-words", text: lit(words) });
      const undo = (words: string) => ({ id: "setting-line-undo", text: lit(`Undo: ${words}`) });
      const effort = `${name} changed how hard it thinks from Medium to High.`;
      const fast = `${name} turned off fast mode.`;
      const routine = `${name} changed when the routine “Morning rounds” runs: now on set days each week, instead of at a set interval.`;
      const routineUndo = { id: "routine-line-undo", text: lit(`Undo: ${routine}`) };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-run-setting-lines", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${bot}` }),
          ...openBotTasks(bot!),
          waitFor(task, 60_000),
          tap(task),
          waitFor({ id: "composer-field" }, 60_000),
          { tapOn: { id: "jump-to-latest", optional: true } },
          waitFor(said(routine), 60_000),
          see(routineUndo),
          see(said(fast)),
          see(undo(fast)),
          see(said(effort)),
          see(undo(effort)),
          still,
        ]);
        await shoot("engine-run-setting-lines", "dark");
        simctlOnce(["ui", env.device, "appearance", "light"]);
        await pause(1500);
        await picturedSteps("engine-run-setting-undone", [
          see(said(routine)),
          still,
          capture("engine-run-setting-lines", "light"),
          tap(routineUndo),
          waitFor(said("“Morning rounds” runs as it did before."), 60_000),
          notSee(routineUndo),
          tap(undo(fast)),
          waitFor(said("Fast mode is on again."), 60_000),
          notSee(undo(fast)),
          see(undo(effort)),
          still,
        ]);
        await shoot("engine-run-setting-undone", "light");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, [name]));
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
            homeRow({ id: `bot-${bot}` }),
            ...openBotTasks(bot!),
            waitFor(task, 60_000),
            tap(task),
            waitFor({ id: "composer-field" }, 60_000),
            // At the largest size the chat can open above its newest rows.
            { tapOn: { id: "jump-to-latest", optional: true } },
            waitGone({ id: "jump-to-latest" }, 20_000),
            // Each skill the turn wrote has its learned row below them.
            scrollTo(more, "UP", 60_000),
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
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "on the engine: not available yet: Usage shows each subscription's limits and Task details its files, neither with Try again; a main conversation's name shows once; the Model row lists the engine's models, saves a choice and shows fast mode; a long address wraps and a refused scanned code offers Scan a setup code",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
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
            homeRow({ id: `bot-${ada}` }),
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
            homeRow({ id: `bot-${ada}` }),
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
            waitFor({ text: "Your ChatGPT plan.*: 42% used.*limit 18% used.*" }, 20_000),
            ...silentPlan("Work"),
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
          see(lit(SETUP_CODE_WORDS.connectTo)),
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
        await reset(
          () => rmSync(work, { recursive: true, force: true }),
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Ada"]));
      // A bot whose agent replies at length and says its skills once its first turn starts.
      const ada = (await engineBots(url, credential, ["Ada"], ENGINE_TALKER))[0]!;
      await engineInstruction(url, credential, ada, "AGENTS.md", "Water the beds at dawn.");
      // Of its two skills, "prune" is in its own folder, and "seed" is its agent's.
      await engineSkill(url, credential, ada, "prune", "Cut each stem back to the second bud.");
      const task = await engineTask(url, credential, ada, "Water every bed");
      const spare = mkdtempSync(join(tmpdir(), "clawtrate-ios-spare-"));
      await engineSubscription(url, credential, "Spare", spare);
      const fast = { id: "bot-fast-mode" };
      const prune = { text: lit("prune, Cuts back what has overgrown.") };
      // The profile's very top. Scrolling up stops once the name counts as in view, which it can
      // do under the header; two more swipes down take it to the top, where they only bounce.
      const profileTop: Step[] = [
        scrollTo({ id: "profile-name" }, "UP", SETTINGS_SCROLL_MS),
        pullDown,
        pullDown,
        still,
      ];
      const openTask: Step[] = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${ada}` }),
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
          await picturedSteps(`engine-profile-long-select-${tag}`, [
            ...openTask,
            // At the largest size the chat opens above the reply: to its end first.
            waitFor({ id: "transcript" }, 60_000),
            {
              runFlow: {
                when: { visible: { id: "jump-to-latest" } },
                commands: [tap({ id: "jump-to-latest" })],
              },
            },
            scrollTo({ id: "message-actions" }, "DOWN", TRANSCRIPT_SCROLL_MS),
            see({ text: `(?s).*${lit(ENGINE_LONG_END)}.*` }),
            notSee({ id: "reply-show-all" }),
            notSee({ id: "reply-ellipsis" }),
            tap({ id: "message-actions" }),
            waitFor("Reply", 10_000),
            capture(`engine-profile-long-held-${tag}`, "dark"),
            // At the largest size the menu, from the button under the reply, is taller than the
            // room above it, and Select Text is cut off at its foot: Maestro counts the row on
            // screen, but a tap there lands outside the menu and closes it. A drag up from the
            // menu's middle scrolls it to its end.
            ...(tag === "ax5"
              ? [{ swipe: { start: "50%,60%", end: "50%,30%", duration: 600 } }, still]
              : []),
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
          await picturedSteps(`engine-profile-picker-${tag}`, [
            ...chatAction("Task details"),
            waitFor({ id: "task-info" }, 20_000),
            waitFor({ id: "task-model-row", text: lit("Model, Codex picks") }, 30_000),
            capture(`engine-profile-model-row-${tag}`, "dark"),
            tap({ id: "task-model-row" }),
            waitFor({ id: "task-model-page" }, 20_000),
            see({ id: "task-model-choice", text: lit("Codex picks, Garden Large today") }),
            see({ id: "task-model-choice", text: "Garden Large" }),
            see({ id: "task-model-choice", text: "Garden Small" }),
            notSee({ text: ".*garden-.*" }),
            scrollTo({ id: "task-model-inherit" }, "DOWN", LARGEST_TEXT_SCROLL_MS),
            see({ id: "task-model-inherit", text: lit("Use Ada's own") }),
          ]);
          await shoot(`engine-profile-picker-${tag}`, "dark");
          // The bot's profile: fast mode on, once, and on again after a fresh launch.
          launch({ fresh: true, engine: true });
          await steps(`engine-profile-open-${tag}`, [
            waitFor({ id: "home" }, 120_000),
            homeRow({ id: `bot-${ada}` }),
            ...openBotTasks(ada),
            waitFor({ id: `bot-tasks-${ada}` }, 20_000),
            tap({ id: "bot-name", text: "Ada" }),
            waitFor({ id: "bot-profile" }, 20_000),
            // Below "What it's for" at the largest text size, so the row is scrolled to first; its
            // value reads "Not reported" until the bot's settings arrive, so it is waited for there.
            scrollTo({ id: "profile-model-value" }, "DOWN", SETTINGS_SCROLL_MS),
            waitFor({ id: "profile-model-value", text: lit("Codex picks") }, 30_000),
            scrollTo(fast, "DOWN", SETTINGS_SCROLL_MS),
            still,
            waitFor({ ...fast, enabled: true }, 30_000),
            // Tap the switch where it is now, in the flow that scrolled it into view.
            ...(tag === "default" ? [tap({ ...fast, checked: false, enabled: true })] : []),
          ]);
          if (tag === "default")
            await until(
              "the engine keeps fast mode on",
              async () => (await engineBotSettings(url, credential, ada)).fast,
            );
          await picturedSteps(`engine-profile-skill-own-${tag}`, [
            waitFor({ ...fast, checked: true, enabled: true }, 30_000),
            see({ id: "bot-fast-mode-line", text: lit(FAST_MODE_COST) }),
            notSee({ text: "Couldn.t change fast mode.*" }),
            capture(`engine-profile-fast-${tag}`, "dark"),
            // Instructions is the profile's first section, above Model.
            scrollTo({ id: "profile-AGENTS.md" }, "UP", SETTINGS_SCROLL_MS),
            see({ id: "profile-SOUL.md" }),
            // At the largest size on a folded Duo, scrolling to seed puts prune's centre under the header.
            {
              scrollUntilVisible: {
                element: prune,
                direction: "DOWN",
                timeout: SETTINGS_SCROLL_MS,
                visibilityPercentage: 50,
                centerElement: true,
              },
            },
            still,
            see(prune),
            notSee({ text: ".*review.*" }),
            notSee({ text: "Status unavailable.*" }),
            notSee("Try again"),
            capture(`engine-profile-skills-${tag}`, "dark"),

            // The bot's own skill shows its text; the agent's, one line and no text.
            tap(prune),
            waitFor({ id: "profile-detail" }, 20_000),
            see("Use when…"),
            waitFor(
              { id: "profile-document", text: lit("Cut each stem back to the second bud.") },
              30_000,
            ),
            notSee("Try again"),
          ]);
          await shoot(`engine-profile-skill-own-${tag}`, "dark");
          await picturedSteps(`engine-profile-skill-back-${tag}`, [
            navBack("Profile"),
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
            capture(`engine-profile-skill-agent-${tag}`, "dark"),
            navBack("Profile"),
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
            navBack("Profile"),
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
            ...silentPlan("Spare"),
            notSee({ text: ".*: no limits reported\\." }),
            notSee({ id: "usage-limits-retry" }),
          ]);
          await shoot(`engine-profile-usage-${tag}`, "dark");
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
          () => rmSync(spare, { recursive: true, force: true }),
        );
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Fern"]));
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
            homeRow({ id: `bot-${fern}` }),
            ...openBotTasks(fern),
            waitFor({ id: `bot-tasks-${fern}` }, 20_000),
            tap({ id: "bot-name", text: "Fern" }),
            waitFor({ id: "bot-profile" }, 20_000),
            {
              scrollUntilVisible: {
                element: fast,
                direction: "DOWN",
                timeout: SETTINGS_SCROLL_MS,
                centerElement: true,
              },
            },
            // At the largest text size a swipe down can carry it past the middle, under the header.
            {
              scrollUntilVisible: {
                element: fast,
                direction: "UP",
                timeout: SETTINGS_SCROLL_MS,
                centerElement: true,
              },
            },
            still,
            waitFor({ ...fast, enabled: true }, 30_000),
          ]);
          // Maestro counts a switch as in view once it is on the screen, also in the strip under a
          // list that ends above the screen's edge: nobody sees it there, and a press reaches nothing.
          // One reading can take over a minute on a busy Mac.
          const shown = inItsList(await screenText(AbortSignal.timeout(180_000)), fast.id);
          const words = `the switch, ${JSON.stringify(shown?.at)}, is whole in its list, ${JSON.stringify(shown?.list)}`;
          expect(shown, "the switch is on the screen").not.toBeNull();
          expect(shown!.at.top, words).toBeGreaterThanOrEqual(shown!.list.top);
          expect(shown!.at.bottom, words).toBeLessThanOrEqual(shown!.list.bottom);
          await picturedSteps(`engine-fast-refused-${tag}`, [
            // The flow's first tap, which on a hosted runner has at times changed nothing. A press
            // the switch took turns it on and holds it at once, so it is made again only while it
            // is still off and free. The refusal can come later than that, and it takes the switch
            // away, so it isn't what the presses wait for.
            ...tapUntilGone(
              { ...fast, checked: false, enabled: true },
              { ...fast, checked: false, enabled: true },
              "Turn on fast mode",
            ),
            waitFor(refused, 30_000),
            notSee(fast),
            still,
            capture(`engine-fast-refused-${tag}`, "dark"),
            see({
              ...refused,
              text: lit(noFastModeWords("This model")),
            }),
          ]);
          // The line was for the model refused; Garden Small offers no fast mode, so nothing is
          // left in the switch's place (#2293).
          await engineModel(url, credential, fern, "garden-small");
          await picturedSteps(`engine-fast-refused-gone-${tag}`, [
            scrollTo({ id: "profile-model-value", text: "Garden Small" }, "UP", SETTINGS_SCROLL_MS),
            scrollTo({ id: "profile-routines" }, "DOWN", SETTINGS_SCROLL_MS),
            still,
            capture(`engine-fast-refused-ended-${tag}`, "dark"),
            notSee(refused),
            notSee(fast),
          ]);
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Thyme"]));
      const thyme = (await engineBots(url, credential, ["Thyme"]))[0]!;
      // The agent's model that lists efforts and runs fast, named as the bot's own.
      await engineModel(url, credential, thyme, "garden-large");
      const kept = () => engineBotSettings(url, credential, thyme);
      expect(await kept()).toEqual({
        model: "garden-large",
        effort: null,
        fast: false,
        usesProfile: true,
      });
      const fast = { id: "bot-fast-mode" };
      const cost = { id: "bot-fast-mode-line", text: lit(FAST_MODE_COST) };
      // The system's menu reads as one button: its name, then the level that is set.
      const value = (text: string) => ({
        id: "profile-effort",
        text: `How hard it thinks, ${text}`,
      });
      const change = { id: "profile-effort" };
      // The menu's items carry no id: each is its level's word.
      const high = "High";
      const openProfile: Step[] = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${thyme}` }),
        ...openBotTasks(thyme),
        waitFor({ id: `bot-tasks-${thyme}` }, 20_000),
        tap({ id: "bot-name", text: "Thyme" }),
        waitFor({ id: "bot-profile" }, 20_000),
        // Under the bot's tasks (#2809), and below the screen at the largest text size.
        scrollTo({ id: "profile-model-value" }, "DOWN", SETTINGS_SCROLL_MS),
        waitFor({ id: "profile-model-value", text: "Garden Large" }, 30_000),
      ];
      const toFast: Step[] = [scrollTo(fast, "DOWN", SETTINGS_SCROLL_MS), still];
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        // No effort of its own: the model's, Medium.
        await steps("engine-effort-open", [
          ...openProfile,
          // On the folded Duo the first reported position can be under the bottom inset.
          {
            scrollUntilVisible: {
              element: value("Medium"),
              direction: "DOWN",
              centerElement: true,
              timeout: SETTINGS_SCROLL_MS,
            },
          },
          still,
          waitFor(change, 30_000),
          tap(change),
          waitFor(high),
          still,
        ]);
        await shoot("engine-effort-choices", "dark");
        await steps("engine-effort-high", [
          tap(high),
          // The row stays in view and changes once the choice is sent. Scrolling before then
          // passes it by.
          waitFor(value("High"), 60_000),
          notSee({ id: "profile-effort-error" }),
        ]);
        await until("the engine keeps High effort", async () => (await kept()).effort === "high");
        await shoot("engine-effort-high", "dark");
        await steps("engine-fast-on", [
          ...toFast,
          see({ ...fast, checked: false }),
          see(cost),
          // The flow's first tap, which on a hosted runner has at times changed nothing. A press
          // the switch took shows at once, so it is made again only when none showed.
          ...tapUntilShown(
            { ...fast, checked: false, enabled: true },
            { ...fast, checked: true },
            "Turn on fast mode",
          ),
        ]);
        // The engine first: a press the switch showed but never sent fails here, and a switch that
        // shows an older reading fails in the next steps.
        await until("the engine keeps fast mode on", async () => (await kept()).fast);
        await steps("engine-fast-shown", [
          waitFor({ ...fast, checked: true, enabled: true }, 30_000),
          notSee({ text: "Couldn.t change fast mode.*" }),
        ]);
        await shoot("engine-fast-on", "dark");
        // Each change left the bot's other settings as they were.
        expect(await kept()).toEqual({
          model: "garden-large",
          effort: "high",
          fast: true,
          usesProfile: true,
        });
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
        await steps(
          "engine-fast-off",
          tapUntilShown(
            { ...fast, checked: true, enabled: true },
            { ...fast, checked: false },
            "Turn off fast mode",
          ),
        );
        await until("the engine keeps fast mode off", async () => !(await kept()).fast);
        await steps("engine-fast-off-shown", [
          waitFor({ ...fast, checked: false, enabled: true }, 30_000),
          see(cost),
        ]);
        expect(await kept()).toEqual({
          model: "garden-large",
          effort: "high",
          fast: false,
          usesProfile: true,
        });
        // And at the largest text size.
        textSize("accessibility-extra-extra-extra-large");
        await reread("ax5", false);
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "#3548: on the engine: a bot's rules: on iPhone, the profile's Permissions section opens Rules, which says whether each rule holds, adds one, and removes one with a swipe",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      const [sorrel] = (await engineBots(url, credential, ["Sorrel"], ENGINE_RULER)) as [string];
      const kept = async () => (await engineBotRules(url, credential, sorrel))?.deny ?? [];
      await engineSetBotRules(url, credential, sorrel, { deny: ["mcp__mail", "shell"] });
      // A run, so the engine records the tools Sorrel's agent says it has.
      await engineTask(url, credential, sorrel, "Send the reading list to the group.", "Mail");
      const mail = { id: "profile-rule-mcp__mail" };
      // A system menu keeps its choices' words but not their ids, and iOS may read a choice's note
      // with it. Not the "Can't use mail" row behind the menu.
      const cantUse = { text: "Can't use(?:[\\s\\S]*It's turned off for this bot\\.)?" };
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-rules-add", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        ...openBotTasks(sorrel),
        waitFor({ id: `bot-tasks-${sorrel}` }, 20_000),
        tap({ id: "bot-name", text: "Sorrel" }),
        waitFor({ id: "bot-profile" }, 20_000),
        scrollTo(
          { id: "profile-rules", text: "Rules, 2 rules, bypassable" },
          "DOWN",
          SETTINGS_SCROLL_MS,
        ),
        tap({ id: "profile-rules" }),
        // Codex holds a tool server's rule and the shell's only while the bot may change any file.
        waitFor(
          { ...mail, text: "Can't use mail, Blocks all of mail's tools\\., Bypassable" },
          30_000,
        ),
        see({
          id: "profile-rule-shell",
          text: "Can't run programs on this computer, Blocks commands and scripts\\., Bypassable",
        }),
        // Why sits behind the row's "i".
        tap(mail),
        waitFor({ ...mail, text: "Can't use mail, .*, Bypassable, Codex can't limit .*" }, 10_000),
        // What its agent reported, to add.
        scrollTo({ id: "profile-rule-add-mcp__course" }, "DOWN", SETTINGS_SCROLL_MS),
        still,
        capture("engine-rules"),
        ...scrollToChat({ id: "profile-rule-add-web" }, "UP", SETTINGS_SCROLL_MS),
        ...tapUntilShown({ id: "profile-rule-add-web" }, cantUse, "Open web's choices"),
        tap(cantUse),
      ]);
      await until("the engine keeps No web", async () => (await kept()).includes("web"));
      await steps("engine-rules-remove", [
        scrollTo({ id: "profile-rule-web" }, "UP", SETTINGS_SCROLL_MS),
        // A swipe starts at the row's middle, which can be under the header. Mail is the first rule,
        // so at the top it is clear of the header, and too high to centre.
        scrollTo(mail, "UP", SETTINGS_SCROLL_MS),
        pullDown,
        still,
        { swipe: { from: mail, direction: "LEFT" } },
        tap("Remove"),
        waitGone(mail, 30_000),
        still,
      ]);
      await until("the engine no longer keeps No mail", async () => {
        const deny = await kept();
        return !deny.includes("mcp__mail") && deny.includes("web");
      });
      await shoot("engine-rules-changed");
      if (!canUnfold) return;
      // Open, the page keeps its rows and their statuses.
      try {
        await duoPosture("upright");
        await waitForDuoLabels({ id: "profile-rule-web" }, { id: "profile-rule-shell" });
        await shoot("engine-rules-duo-open");
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#3548: on the engine: a blocked call: on iPhone, a call the bot's rules refused is one row in the chat, in plain words, never a card",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Teasel"]));
      const [teasel] = (await engineBots(url, credential, ["Teasel"], ENGINE_RULER)) as [string];
      await engineSetBotRules(url, credential, teasel, { deny: ["mcp__mail"] });
      const key = await engineTask(url, credential, teasel, "Send the reading list.", "Mail");
      const row = { id: "engine-line", text: lit("Blocked: using mail. Rule: Can't use mail.") };
      launch({ fresh: true, engine: true });
      await steps("engine-blocked-row", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${teasel}` }),
        ...openBotTasks(teasel),
        waitFor({ id: `bot-tasks-${teasel}` }, 20_000),
        tap({ id: `task-${key}` }),
        waitFor({ text: lit(ENGINE_RULER_TRIED) }, 120_000),
        ...scrollToChat(row, "DOWN", TRANSCRIPT_SCROLL_MS),
        still,
        // Nothing is put to the person.
        notSee({ id: "approval-card" }),
      ]);
      await shoot("engine-blocked-row");
    },
  );

  it(
    "#5796: on the engine: on iPhone, a chat brought over from OpenClaw ends in a line that says so, the day it came over above what the bot does from here",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Pebble"]));
      // The folder itself: the engine refuses a chosen folder reached through a link, as macOS's
      // temporary folder is.
      const pebble = await engineBroughtOver(url, credential, realpathSync(makeHome().dir));
      const title = "Brought over from OpenClaw on ";
      const goesOn = "Pebble can read these messages when you ask.";
      const line = { id: "engine-line", text: `${lit(title)}[\\s\\S]+${lit(goesOn)}` };
      launch({ fresh: true, engine: true });
      await steps("engine-brought-over", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${pebble}` }),
        still,
        tap({ id: `bot-${pebble}` }),
        waitFor({ id: "composer-field" }, 60_000),
        { tapOn: { id: "jump-to-latest", optional: true } },
        ...scrollToChat(line, "DOWN", TRANSCRIPT_SCROLL_MS),
        still,
      ]);
      await shoot("engine-brought-over");
      if (!canUnfold) return;
      try {
        await duoPosture("upright");
        await waitForDuoLabels(new RegExp(`^${lit(title)}[\\s\\S]+${lit(goesOn)}$`));
        await shoot("engine-brought-over-duo-open");
      } finally {
        await reset(() => duoPosture("folded"), stopDuoTouch);
      }
    },
  );

  it(
    "#3550: on the engine: messages from other bots: on iPhone, the foot of a bot's settings offers every bot, every bot except some, or no bot, and the engine keeps the bots left out",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Burdock", "Chicory"]));
      const [burdock, chicory] = (await engineBots(url, credential, ["Burdock", "Chicory"])) as [
        string,
        string,
      ];
      const kept = () => engineBotClosedTo(url, credential, burdock);
      // The system's menu reads as one button: the row's name, then the choice that is set.
      const value = (text: string) => ({
        id: "bot-messages",
        text: `Messages from other bots, ${text}`,
      });
      const chicorySwitch = { id: `bot-messages-${chicory}` };
      launch({ fresh: true, engine: true });
      await steps("engine-bot-messages-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${burdock}` }),
        ...openBotTasks(burdock),
        waitFor({ id: `bot-tasks-${burdock}` }, 20_000),
        tap({ id: "bot-name", text: "Burdock" }),
        waitFor({ id: "bot-profile" }, 20_000),
        scrollTo(value("Every bot"), "DOWN", SETTINGS_SCROLL_MS),
        still,
      ]);
      expect(await kept()).toBeUndefined();
      await shoot("engine-bot-messages-every");
      await steps("engine-bot-messages-except", [
        tap(value("Every bot")),
        waitFor("Every bot except…"),
        tap("Every bot except…"),
        waitFor(value("Every bot except…"), 30_000),
        // Maestro sees a switch behind the home indicator, where a tap won't reach it.
        {
          scrollUntilVisible: {
            element: { ...chicorySwitch, checked: true },
            direction: "DOWN",
            timeout: SETTINGS_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
      ]);
      expect(await kept()).toBeUndefined();
      await steps("engine-bot-messages-left-out", [
        // The flow's first tap, which on a hosted runner has at times changed nothing. The switch
        // shows off once the engine keeps the change, so the press is made again only when it
        // hasn't; until then a press lands on a held switch. Each wait is 10 s, so the three wait
        // as long for the engine as the single 30 s wait before them did.
        ...tapUntilShown(
          await switchPoint(chicorySwitch.id),
          { ...chicorySwitch, checked: false },
          "Leave out Chicory",
          { ms: 10_000 },
        ),
        waitFor({ ...chicorySwitch, checked: false, enabled: true }, 30_000),
        still,
      ]);
      await until("the engine keeps Chicory left out", async () => {
        const closedTo = await kept();
        return Array.isArray(closedTo) && closedTo.includes(chicory);
      });
      await shoot("engine-bot-messages-except");
    },
  );

  it(
    "on the engine: F-022 F-056 F-277 F-278: on iPhone, touching and holding a task offers Rename, Mark as unread, Archive and Delete; the engine keeps the new name and the unread mark, Archive moves it into the bot's Archived group and Restore brings it back, and Delete asks first and removes it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Burdock"]));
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
        await picturedSteps("engine-task-actions-menu-close", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${burdock}` }),
          ...openBotTasks(burdock),
          waitFor({ id: `bot-tasks-${burdock}` }, 20_000),
          waitFor(row, 60_000),
          { longPressOn: row },
          waitFor("Mark as unread", 10_000),
          see("Rename"),
          see(SETTLE_ROW),
          see(lit("Delete…")),
          capture("engine-task-actions-menu", "dark"),
          closeMenu,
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
          closeMenu,
          waitGone("Mark as read", 10_000),
        ]);

        // Settle: the task leaves the list for the bot's Settled group; Reopen brings it back.
        await holdTask("engine-task-actions-archive", SETTLE_ROW);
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
          waitFor({ id: "transcript" }, 30_000),
          navBack(),
          scrollTo(row, "UP"),
        ]);
        await until("the task restored on the engine", async () => {
          const now = await place();
          return now.place === "listed" && now.title === renamed;
        });

        // Delete: asked first, in the desktop's words; Cancel keeps it, Delete removes it.
        await holdTask("engine-task-actions-delete", lit("Delete…"));
        await picturedSteps("engine-task-actions-delete-cancel", [
          waitFor(lit(`Delete “${renamed}”?`), 10_000),
          see(".*It can't be undone.*"),
          capture("engine-task-actions-delete", "dark"),
          tap("Cancel"),
          see(row),
        ]);
        expect((await place()).place).toBe("listed");
        await holdTask("engine-task-actions-delete-again", lit("Delete…"));
        await steps("engine-task-actions-deleted", [
          waitFor(lit(`Delete “${renamed}”?`), 10_000),
          tap("Delete"),
          waitGone(row, 30_000),
        ]);
        await until("the task gone from the engine", async () => (await place()).place === "gone");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-648: on iPhone, Regenerate name on a task with a typed name and a reply gives it the name the bot's agent writes, the same task in the engine and in its list, with no notice",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      const sorrel = (await engineBots(url, credential, ["Sorrel"]))[0]!;
      const typed = "Compost plan";
      // Its first message is the one the fixture's agent writes a name from (`ENGINE_NAME_FROM`).
      const key = await engineTask(url, credential, sorrel, ENGINE_NAME_FROM, typed);
      const place = () => engineTaskPlace(url, credential, sorrel, key);
      onTestFinished(async () => {
        if ((await place()).place !== "gone")
          await engineCommand(url, credential, "task.delete", { taskId: key });
      });
      await until("the task's first reply", async () => (await place()).status === "done", 120_000);
      // The typed name holds before the press, so no naming of the engine's own passes this check.
      expect(await place()).toMatchObject({ place: "listed", title: typed });
      const row = { id: `task-${key}` };
      const titleId = `task-title-${key}`;
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-regenerate-name-open", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${sorrel}` }),
          ...openBotTasks(sorrel),
          waitFor({ id: `bot-tasks-${sorrel}` }, 20_000),
          waitFor({ id: titleId, text: lit(typed) }, 60_000),
        ]);
        expect(await place()).toMatchObject({ place: "listed", title: typed });
        await picturedSteps("engine-regenerate-name-choose", [
          { longPressOn: row },
          waitFor("Regenerate name", 10_000),
          see("Rename"),
          capture("engine-regenerate-name-menu", "dark"),
          tap("Regenerate name"),
        ]);
        await until(
          "the new name on the engine",
          async () => (await place()).title === ENGINE_NEW_NAME,
          60_000,
        );
        await steps("engine-regenerate-name-renamed", [
          waitFor({ id: titleId, text: lit(ENGINE_NEW_NAME) }, 30_000),
          notSee({ id: "task-notice-text" }),
        ]);
        expect(await place()).toMatchObject({ place: "listed", title: ENGINE_NEW_NAME });
        await shoot("engine-regenerate-name-renamed", "dark");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Mallow"]));
      const mallow = (await engineBots(url, credential, ["Mallow"]))[0]!;
      const key = await engineTask(url, credential, mallow, "Sort the seed packets");
      const kept = () => engineTaskSettings(url, credential, mallow, key);
      const bot = await engineBotSettings(url, credential, mallow);
      // The task runs on its bot's: the agent's default, which runs fast.
      expect(await kept()).toEqual({ model: null, effort: null, fast: null });
      const toggle = { id: "task-fast-mode" };
      // The switch's line is its section's footer, which carries no id: found by its words.
      const line = { text: lit(`Set for this task. ${FAST_MODE_COST}`) };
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
          homeRow({ id: `bot-${mallow}` }),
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
        // Each press is its flow's first tap, which on a hosted runner has at times changed
        // nothing. A press the switch took shows at once, so it is made again only when none
        // showed.
        await steps("engine-task-fast-on", [
          waitFor({ ...toggle, enabled: true }),
          ...tapUntilShown(
            await switchPoint(toggle.id),
            { ...toggle, checked: true },
            "Turn on fast mode",
          ),
        ]);
        await until("the engine keeps the task's fast mode on", async () => (await kept()).fast);
        await steps("engine-task-fast-on-confirmed", [
          scrollTo(line, "DOWN", SETTINGS_SCROLL_MS),
          see({ ...toggle, checked: true }),
        ]);
        await shoot("engine-task-fast-on", "dark");
        await steps("engine-task-fast-off", [
          waitFor({ ...toggle, enabled: true }),
          ...tapUntilShown(
            await switchPoint(toggle.id),
            { ...toggle, checked: false },
            "Turn off fast mode",
          ),
          waitFor({ ...toggle, checked: false, enabled: true }, 30_000),
        ]);
        // Off is the task's own choice now, not its bot's.
        await until(
          "the engine keeps the task's fast mode off",
          async () => (await kept()).fast === false,
        );
        await picturedSteps("engine-task-model", [
          navBack(),
          navBack(),
          waitFor({ id: "task-model-change", text: "Fast mode off · from the next turn" }, 30_000),
          see({ id: "task-model-change", text: "Fast mode on · from the next turn" }),
          capture("engine-task-fast-lines", "dark"),

          // The model: the agent's other one, by its name, for this task alone.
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
          navBack(),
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-070 F-071: on iPhone, @ in an empty chat's composer lists the engine's other bots and puts the chosen name where it was typed, and / at its start lists the agent's commands with no Jump to latest, the chosen one a chip that stays with the draft",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const names = ["Woodruff", "Woodbine"];
      onTestFinished(() => engineRemoveBots(url, credential, names));
      const [woodruff] = await engineBots(url, credential, names);
      // The agent offers its skills and a command in "/" once a task of the bot's has run; the
      // bot's main chat, still empty, lists them too.
      await engineSkills(url, credential, woodruff!);
      const main = { id: `bot-${woodruff}` };
      const mention = { id: "composer-menu-row", text: lit("@Woodbine, Bot") };
      const itself = { id: "composer-menu-row", text: lit("@Woodruff, Bot") };
      const command = { id: "composer-menu-row", text: lit("/review, Review the changes") };
      const chip = { id: "token-chip", text: lit("Command, /review") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await steps("engine-menus-open", [
          waitFor({ id: "home" }, 120_000),
          homeRow(main),
          tap(main),
          waitFor({ id: "composer-field" }, 60_000),
        ]);
        // "@": the other bot by name, put where it was typed. What is typed fits both names, and the
        // chat's own bot isn't offered (#4324).
        await steps("engine-menus-mention", [
          typeInto("composer-field", "Ask @Woo"),
          waitFor(mention, 30_000),
          notSee(itself),
        ]);
        await shoot("engine-menus-mention", "dark");
        await steps("engine-menus-choose-mention", [
          await composerMenuTap(/^@Woodbine, Bot$/, mention),
          waitGone({ id: "composer-menu" }, 10_000),
          see({ id: "composer-field", text: "Ask @Woodbine ?" }),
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
          navBack("Home"),
          homeRow(main),
          tap(main),
          waitFor(chip, 20_000),
        ]);
        await shoot("engine-menus-chip", "dark");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
          homeRow({ id: `bot-${feverfew}` }),
          ...openBotTasks(feverfew!),
          waitFor({ id: `task-${key}` }, 60_000),
          tap({ id: `task-${key}` }),
          waitFor(field, 60_000),
        ]);
        await picturedSteps("engine-task-picker-send", [
          ...choose,
          tap(remove),
          waitGone(remove),
          ...choose,
          capture("engine-task-picker-draft", "dark"),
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Angelica"]));
      const angelica = (await engineBots(url, credential, ["Angelica"]))[0]!;
      made.push(angelica);
      const job = { id: "bot-job-value", text: lit("Angelica looks after the garden.") };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await picturedSteps("engine-rename-saved", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${angelica}` }),
          ...openBotTasks(angelica),
          waitFor({ id: `bot-tasks-${angelica}` }, 20_000),
          tap({ id: "bot-name", text: "Angelica" }),
          waitFor({ id: "profile-name", text: "Angelica" }, 20_000),
          waitFor(job, 30_000),
          capture("engine-rename-profile", "dark"),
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
      const otherChip = {
        id: "thread-link-elsewhere",
        text: lit(`Trip plan, ${THREAD_LINK_WORDS.computer}`),
      };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        // The bot's main chat, from Home.
        setPasteboard("before copying the main task link", "Empty clipboard check");
        await steps("engine-link-main-copy", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${lungwort}` }),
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
          homeRow({ id: `bot-${borage}` }),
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
          homeRow({ id: `bot-${borage}` }),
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
        homeRow({ id: `bot-${id}` }),
        ...openBotTasks(id),
        waitFor({ id: `bot-tasks-${id}` }, 20_000),
        tap({ id: "bot-name", text: name }),
        waitFor({ id: "bot-profile" }, 20_000),
      ];
      const effort = { id: "profile-effort" };
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await picturedSteps("profile-tidy-no-job-lower", [
          ...openProfile(otto!, "Otto"),
          waitFor({ id: "bot-job-value", text: lit(NOT_SET_YET) }, 30_000),
          see(JOB_ROW),
          still,
          capture("profile-tidy-no-job", "dark"),
          scrollTo({ id: "profile-SOUL.md" }, "DOWN", SETTINGS_SCROLL_MS),
          see({ id: "profile-AGENTS.md", text: "How it works" }),
          see({ id: "profile-SOUL.md", text: "Personality" }),
          notSee({ text: ".*(AGENTS|SOUL|MEMORY|USER)\\.md.*" }),
          still,
        ]);
        await shoot("profile-tidy-no-job-lower", "dark");
        launch({ engine: true });
        await picturedSteps("profile-tidy-effort", [
          ...openProfile(pip!, "Pip"),
          waitFor({ id: "bot-job-value", text: lit("Pip looks after the garden.") }, 30_000),
          scrollTo({ id: "profile-model-value" }, "DOWN", SETTINGS_SCROLL_MS),
          waitFor({ id: "profile-model-value", text: "Garden Large" }, 30_000),
          still,
          capture("profile-tidy-job", "dark"),
          scrollTo(effort, "DOWN", SETTINGS_SCROLL_MS),
          notSee({ text: "Change effort" }),
          tap(effort),
          // A system menu over the form keeps the choices' words but not their ids.
          waitFor("High", 30_000),
          still,
        ]);
        await shoot("profile-tidy-effort", "dark");
        await steps("profile-tidy-instruction", [
          closeMenu,
          notSee("High"),
          // Up to the job above it, so the row then comes in clear of the header.
          scrollTo({ id: "bot-job" }, "UP", SETTINGS_SCROLL_MS),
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
        // On an engine, memory is one row named for what the bot keeps, with no file's name.
        await steps("profile-tidy-memory", [
          navBack("Profile"),
          waitFor({ id: "bot-profile" }, 20_000),
          scrollTo({ id: "profile-memories" }, "DOWN", SETTINGS_SCROLL_MS),
          see({ id: "profile-memories", text: "What Pip remembers.*" }),
          notSee({ text: ".*MEMORY\\.md.*" }),
          notSee("No notes yet"),
          still,
        ]);
        await shoot("profile-tidy-memory", "dark");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-694: a task past its first page keeps the reader in place as earlier messages and a reply arrive",
    { tags: ["engine"] },
    async () => {
      const { engine, link, launchThrough } = await cuttableEngine();
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Yarrow"]));
      const [yarrow] = await engineBots(url, credential, ["Yarrow"], ENGINE_NOTER);
      const main = (await engineTasks(url, credential, yarrow!)).find((task) => task.isMain)!;
      // 110 messages: the first page is the newest 100, from "Note 6" on.
      await engineNotes(url, credential, main.key, 55);
      const missing = lit(CONVERSATION_WORDS.earlier);
      // Held before the chat opens: the app may ask for the earlier page as soon as it opens.
      const page = Promise.withResolvers<void>();
      link.holdHistory = page.promise;
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launchThrough();
        await steps("engine-earlier-open", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${yarrow}` }),
          tap({ id: `bot-${yarrow}` }),
          waitFor({ text: "Noted: Note 55" }, 60_000),
        ]);
        await steps("engine-earlier-loading", [
          scrollTo({ id: "earlier-loading" }, "UP", 2 * TRANSCRIPT_SCROLL_MS),
          still,
          see({ text: "Note 6" }),
        ]);
        // A read of this long list can come back without the row Maestro has just seen: read again.
        const noteTop = async () =>
          (
            await waitForLayout("Note 6 on screen", (at) => at.get("Note 6")?.[0], {
              accessibleText: "Note 6",
              ms: 20_000,
            })
          ).y1;
        const before = await noteTop();
        await shoot("engine-earlier-loading", "dark");
        await engineSend(url, credential, main.key, "Note 56");
        await until("the reply behind the earlier page", async () =>
          (await engineMessages(url, credential, main.key)).some(
            (m) => m.text === "Noted: Note 56",
          ),
        );
        expect(link.sent.some((frame) => JSON.parse(frame).kind === "task.history")).toBe(true);
        link.holdHistory = null;
        page.resolve();
        await steps("engine-earlier-kept", [
          waitGone({ id: "earlier-loading" }),
          still,
          see({ text: "Note 6" }),
        ]);
        expect(Math.abs((await noteTop()) - before)).toBeLessThanOrEqual(1);
        await shoot("engine-earlier-kept", "dark");
        await picturedSteps("engine-earlier-read", [
          scrollTo({ text: `Note 1|${missing}` }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
          capture("engine-earlier-top", "dark"),
          see({ text: "Note 1" }),
          notSee({ text: missing }),
        ]);
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Quince"]));
      const [quince] = await engineBots(url, credential, ["Quince"], ENGINE_TALKER);
      const task = await engineTask(url, credential, quince!, "Water every bed", title);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: true });
        await picturedSteps("engine-task-latest-end", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${quince}` }),
          ...openBotTasks(quince!),
          waitFor({ id: `task-${task}` }, 60_000),
          tap({ id: `task-${task}` }),
          // The reply has come in: its last words at the end, or its first at the top.
          waitFor({ text: `${lit(ENGINE_LONG_END)}|Bed 1: .*` }, 60_000),
          still,
          capture("engine-task-latest", "dark"),
          see({ text: lit(ENGINE_LONG_END) }),
          see({ id: "task-line", text: lit(title) }),
          notSee({ text: lit("Water every bed") }),
          notSee({ id: "jump-to-latest" }),
        ]);
        const promptTop = async () =>
          (await layout("Water every bed")).get("Water every bed")?.[0]?.y1;
        await steps("engine-task-scrolled", [
          scrollTo({ text: lit("Water every bed") }, "UP", TRANSCRIPT_SCROLL_MS),
          still,
        ]);
        const before = await promptTop();
        expect(before).toBeDefined();
        await steps("engine-task-recent", [
          navBack(),
          ...backToBots(),
          waitFor({ id: `recent-${task}` }),
          tap({ id: `recent-${task}` }),
          waitFor({ text: lit("Water every bed") }),
          still,
          notSee({ text: lit(ENGINE_LONG_END) }),
        ]);
        // The conversation loads after the chat opens: the prompt stays where the reader left it.
        expect(Math.abs((await promptTop())! - before!)).toBeLessThanOrEqual(1);
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  it(
    "on the engine: F-002: joins by a setup code: a pasted link joins with no owner secret, stays joined after a relaunch, names its computer in Settings, shows the ended session once removed there and never dials with the old token again, refuses the used code, and Forget this computer leaves it",
    // Both text sizes on the folded Duo run past the default 45 minutes.
    { tags: ["engine"], timeout: 60 * 60_000 },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
      // Made once the first join has shown Make your first bot.
      let ada: string | undefined;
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
          // Only the default size pastes. The largest size types the code directly.
          const runCode = (stage: "review" | "fresh" | "used", code: string, commands: Step[]) => {
            const name = `engine-join-${stage}-${tag}`;
            const run = () => steps(name, commands);
            return tag === "default" ? withSetupCode(name, code, run) : run();
          };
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
          await runCode("review", link, [
            scrollTo({ id: "paste-setup-code" }, "UP"),
            tap({ id: "paste-setup-code" }),
            ...enter(tag, link),
            see(lit(SETUP_CODE_WORDS.connectTo)),
            // At the largest text size the lines are under the fold.
            scrollTo(
              { id: "setup-code-address", text: lit(SETUP_CODE_WORDS.addressHere(host)) },
              "DOWN",
            ),
            notSee({ id: "setup-code-expiry" }),
          ]);
          await shoot(`engine-join-review-${tag}`, "dark");
          // The picture can take minutes on a hosted runner and a code lasts five from when it is
          // made: back to the paste page, and join with a code made just now. Connect is tapped in
          // the same flow that types it, since starting a flow can take minutes too (#2261).
          const joined = await engineLink(engine.url, engine.credential);
          await runCode("fresh", joined, [
            // At the largest text size the review has scrolled Back out of view.
            scrollTo({ id: "setup-code-back" }, "UP"),
            tap({ id: "setup-code-back" }),
            waitFor({ id: "setup-code-field" }),
            ...enter(tag, joined),
            scrollTo({ id: "connect-setup-code" }, "DOWN"),
            tap({ id: "connect-setup-code" }),
            // Keep the driver through the first Home check, then relaunch to check persistence.
            waitFor({ id: "home" }, 120_000),
            ada === undefined
              ? waitFor({ id: "first-bot-name" }, 120_000)
              : homeRow({ id: `bot-${ada}` }),
          ]);
          // The first join meets no bot: Home's loading list gives way to Make your first bot
          // while Home stays open, which stopped the app once (#5746). The bot made then shows
          // in the same app, still running.
          if (ada === undefined) {
            [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
            await steps(`engine-join-first-bot-${tag}`, [homeRow({ id: `bot-${ada}` })]);
          }
          launch({ engine: "joined" });
          // At the largest text size the row's midpoint can be under the toolbar even when
          // the computer name below it is visible. Scroll to and tap the same part of the link.
          const computerLink = {
            id: tag === "ax5" ? "settings-machine-line" : "gateway-details-open",
          };
          const settings = await beforePicture(
            tag === "default" ? "engine-settings-computer" : "engine-settings-computer-ax5",
            [
              waitFor({ id: "home" }, 120_000),
              homeRow({ id: `bot-${ada}` }),
              ...openSettings,
              // A swipe can pass the only position where the whole row fits. Wait for its
              // connected label after the scroll stops.
              {
                scrollUntilVisible: {
                  element: computerLink,
                  direction: "DOWN",
                  timeout: SETTINGS_SCROLL_MS,
                  visibilityPercentage: 50,
                  centerElement: true,
                },
              },
              still,
              waitFor({
                id: "gateway-details-open",
                text: `.*${lit(MACHINE_WORDS.line(computer, true))}`,
              }),
              notSee({ id: "disconnect" }),
              notSee({ id: "forget" }),
            ],
            "dark",
          );
          const page = await beforePicture(
            `engine-settings-computer-page-${tag}`,
            [
              ...settings,
              tap(computerLink),
              waitFor({ id: "machine-open", text: `.*${lit(computer)}.*` }, 20_000),
              see({ id: "add-machine", text: lit(computersWords.add) }),
              tap({ id: "machine-open" }),
              waitFor({ id: "gateway-details" }, 20_000),
              see({ text: lit(computer) }),
              notSee({ id: "gateways-open" }),
            ],
            "dark",
          );
          await steps(`engine-join-settings-facts-${tag}`, [
            ...page,
            scrollTo({ id: "gateway-address", text: lit(host) }, "DOWN"),
            scrollTo({ id: "gateway-version-label", text: lit(SETTINGS_WORDS.version) }, "DOWN"),
            // The Duo's model identifier isn't in engine-link.ts's MODELS, so it joins as "iPhone".
            scrollTo({ id: "gateway-device", text: isDuo ? "iPhone" : "iPhone 17" }, "DOWN"),
            scrollTo({ id: "engine-access", text: "Everything" }, "DOWN"),
            scrollTo({ id: "forget-computer", text: lit(MACHINE_WORDS.forget(computer)) }, "DOWN"),
            notSee({ id: "granted-scopes" }),
          ]);
          // Removed on the computer: the phone says so and dials no more.
          expect(await revokeDevices(engine.url, engine.credential)).toBe(1);
          // After revocation there is no new code or app launch until the decision.
          // Stop between screens only to take a requested picture.
          const ended = await beforePicture(
            `engine-join-ended-${tag}`,
            [
              waitFor({ id: "engine-session-ended" }, 60_000),
              scrollTo(
                { id: "engine-ended", text: lit(ENGINE_CODE_WORDS.ended(computer)) },
                "DOWN",
              ),
              // At the largest size on a hosted runner this is several slow swipes away.
              scrollTo(
                { id: "engine-ended-why", text: lit(ENGINE_CODE_WORDS.endedWhy) },
                "DOWN",
                SETTINGS_SCROLL_MS,
              ),
              scrollTo({ id: "engine-ended-scan", text: lit(SETUP_CODE_WORDS.scan) }, "DOWN"),
              scrollTo({ id: "forget-computer" }, "DOWN"),
            ],
            "dark",
          );
          // The code it joined with works only once.
          const refused: Step[] = [
            ...ended,
            scrollTo({ id: "engine-ended-scan" }, "UP"),
            tap({ id: "engine-ended-scan" }),
            // Dismiss the camera prompt when it appears and enter the code by hand.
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
          ];
          const pictures = await shoot();
          if (pictures) {
            await runCode("used", joined, refused);
            await shoot(`engine-join-refused-${tag}`, "dark");
          }
          const forget = await beforePicture(
            `engine-join-forget-${tag}`,
            [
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
            ],
            "dark",
          );
          // At the largest size cancel instead. A relaunch that dialled with the old
          // token would be refused and show the ended session again.
          const decision =
            tag === "default"
              ? [tap(lit(ENGINE_CODE_WORDS.forgetChoice)), waitFor({ id: "welcome" }, 30_000)]
              : [tap("Cancel"), see({ id: "forget-computer" })];
          if (pictures) {
            await steps(
              tag === "default" ? "engine-join-forgotten" : "engine-join-ended-relaunch",
              decision,
            );
          } else {
            await runCode("used", joined, [...refused, ...forget, ...decision]);
          }
          launch({ engine: "joined" });
          await steps(`engine-join-relaunch-after-${tag}`, [
            waitFor({ id: "welcome" }, 120_000),
            notSee({ id: "engine-session-ended" }),
            notSee({ id: "home" }),
          ]);
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    },
  );

  it(
    "#3748: on the engine: joining names your computer: the review asks Connect to your computer? with the address under it, Can't reach uses the name from the join, and a reinstall starts at the welcome",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      // Only the join's welcome can tell the phone the computer's name (#6379).
      let upgrades = 0;
      const relay = createTcpServer((client) => {
        client.once("data", (head) => {
          if (/\r\nupgrade:[ \t]*websocket/i.test(head.toString("latin1")) && upgrades++ > 0)
            return void client.destroy();
          const upstream = connectTcp(Number(new URL(engine.url).port), "127.0.0.1");
          upstream.write(head);
          client.pipe(upstream).pipe(client);
          for (const socket of [client, upstream])
            socket.on("error", () => {
              client.destroy();
              upstream.destroy();
            });
        });
      });
      await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => new Promise<void>((resolve) => relay.close(() => resolve())));
      const host = `127.0.0.1:${(relay.address() as { port: number }).port}`;
      const computer = ENGINE_CONNECT_WORDS.cantReach(ENGINE_COMPUTER);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        launch({ fresh: true, engine: "joined" });
        await steps("join-words-paste", [
          waitFor({ id: "welcome" }, 120_000),
          scrollTo({ id: "paste-setup-code" }, "DOWN"),
          tap({ id: "paste-setup-code" }),
          waitFor({ id: "setup-code-field" }),
        ]);
        const { link } = await engineLinkExpiring(engine.url, engine.credential, host);
        await withSetupCode("join-words-review", link, () =>
          steps("join-words-review", [
            typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
            { pressKey: "Enter" },
            waitFor({ id: "setup-code-review" }),
            see(lit(SETUP_CODE_WORDS.connectTo)),
            see({ id: "setup-code-address", text: lit(SETUP_CODE_WORDS.addressHere(host)) }),
          ]),
        );
        await shoot("join-words-review", "dark");
        await steps("join-words-cant-reach", [
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          waitFor({ id: "cant-reach-title", text: lit(computer) }, 180_000),
          see(lit(ENGINE_CONNECT_WORDS.cantReachLine)),
          scrollTo(
            {
              id: "cant-reach-check",
              text: lit(ENGINE_CONNECT_WORDS.check(ENGINE_COMPUTER, false)),
            },
            "DOWN",
          ),
          notSee({ text: `.*${host.replaceAll(".", "\\.")}.*` }),
        ]);
        await shoot("join-words-cant-reach", "dark");
        // iOS keeps the joined session in the Keychain after the app is deleted.
        reinstall();
        launch({ engine: "joined" });
        await steps("join-words-reinstalled", [
          waitFor({ id: "welcome" }, 120_000),
          notSee({ id: "engine-cant-reach" }),
        ]);
        await shoot("join-words-reinstalled", "dark");
      } finally {
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );

  // Connecting, can't reach and Machines at each of `sizes`. The default size and the largest are
  // a check each: together they take longer than one check may (#4771).
  const connectingAndMachines =
    (sizes: readonly ("large" | "accessibility-extra-extra-extra-large")[]) => async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      onTestFinished(() => engineRemoveBots(engine.url, engine.credential, ["Ada"]));
      const [ada] = await engineBots(engine.url, engine.credential, ["Ada"]);
      const computer = ENGINE_COMPUTER;
      // Joined through a proxy of the check's own: cut, the machine can't be reached.
      const proxy = new EngineProxy(engine.url, "pair");
      onTestFinished(() => proxy.cut());
      const through = new URL(await proxy.start());
      // Named as its last hello named it, kept from the join.
      const named = computer;
      // A listener of the check's own, where the machine was: it takes the phone's socket and its
      // hello, and holds back the engine's welcome, so the phone stays connecting until the check
      // has seen it. Of each frame, only that one came is noted: the hello carries the session's
      // token. Then it closes the sockets and goes, which is how the machine is lost.
      let held: WebSocketServer | null = null;
      let helloCame = false;
      const holdWelcome = async () => {
        helloCame = false;
        const listener = new WebSocketServer({ host: "127.0.0.1", port: proxy.port });
        await new Promise<void>((resolve, reject) => {
          listener.once("listening", resolve);
          listener.once("error", reject);
        });
        listener.on("connection", (socket) => socket.once("message", () => (helloCame = true)));
        held = listener;
      };
      const release = () => {
        const listener = held;
        held = null;
        if (!listener) return Promise.resolve();
        for (const client of listener.clients) client.terminate();
        return new Promise<void>((resolve) => listener.close(() => resolve()));
      };
      onTestFinished(release);
      simctlOnce(["ui", env.device, "appearance", "dark"]);
      try {
        for (const size of sizes) {
          const tag = size === "large" ? "default" : "ax5";
          textSize(size);
          launch({ fresh: true, engine: "joined" });
          await steps(`engine-machines-welcome-${tag}`, [waitFor({ id: "welcome" }, 120_000)]);
          await shoot(`engine-machines-welcome-${tag}`, "dark");
          await steps(`engine-machines-paste-${tag}`, [
            scrollTo({ id: "paste-setup-code" }, "DOWN"),
            tap({ id: "paste-setup-code" }),
            waitFor({ id: "setup-code-field" }),
          ]);
          // The code is made only now, with the paste page open: it lasts five minutes from when it
          // is made. On a first join only the code lets the phone in at this address, so once it
          // has expired the engine refuses the socket and the phone says it couldn't reach it; a
          // session already joined there keeps the address open, and an expired code is then
          // refused as used instead. Starting a flow can take minutes on a loaded runner (#2261),
          // so entry, review and Connect go in one flow.
          const dialsBefore = proxy.upgrades.length;
          const { link, expiresAt } = await engineLinkExpiring(
            engine.url,
            engine.credential,
            through.host,
          );
          try {
            await withSetupCode(`engine-machines-join-${tag}`, link, () =>
              steps(`engine-machines-join-${tag}`, [
                typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
                { pressKey: "Enter" },
                waitFor({ id: "setup-code-review" }),
                scrollTo({ id: "connect-setup-code" }, "DOWN"),
                tap({ id: "connect-setup-code" }),
                // Joining takes its time: Home first, then the row on it.
                waitFor({ id: "home" }, 120_000),
                homeRow({ id: `bot-${ada}` }),
              ]),
            );
          } finally {
            // One line of timing, joined or not: when the proxy took the first new WebSocket
            // upgrade, against the code's expiry. Nothing of the code, the address or the frames.
            console.log(joinTiming(tag, proxy.upgrades[dialsBefore], expiresAt));
          }
          await proxy.cut();
          await holdWelcome();
          launch({ engine: "joined" });
          // The phone dialled the listener and said hello: until the check releases it, nothing
          // answers, so the phone shows it is connecting however long the driver takes to look.
          await until("the phone's hello", async () => helloCame, 120_000);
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
            homeRow({ id: `bot-${ada}` }),
          ]);
          await steps(`engine-machines-settings-${tag}`, [
            ...openSettings,
            // Your plan comes first: at the largest text size Computers is below it, out of view.
            scrollTo(
              { id: "gateway-details-open", text: `.*${lit(MACHINE_WORDS.line(computer, true))}` },
              "DOWN",
            ),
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
            waitFor({ text: lit(computer) }, 20_000),
            // Close stays in the navigation bar at every size.
            see({ id: "settings-close" }),
            scrollTo({ id: "forget-computer", text: lit(MACHINE_WORDS.forget(computer)) }, "DOWN"),
          ]);
          await shoot(`engine-machines-machine-${tag}`, "dark");
          // Forget asks first, naming this machine, with its whole explanation and both choices.
          const forgetTitle = MACHINE_WORDS.forgetTitle(computer);
          const forgetMessage = MACHINE_WORDS.forgetMessage(computer);
          if (tag === "ax5") {
            // At the largest size the explanation scrolls in a viewport of its own above the
            // choices: it is scrolled there, never by a choice, until its end is inside it.
            await steps(`engine-machines-forget-${tag}`, [
              tap({ id: "forget-computer" }),
              waitFor(lit(forgetTitle), 20_000),
              see(lit(forgetMessage)),
            ]);
            let swipes = 0;
            let reading = readSheet(await screenText(), forgetTitle, forgetMessage);
            while ("geometry" in reading && !endInView(reading.geometry) && swipes < 8) {
              const { viewport } = reading.geometry;
              const x = Math.round((viewport.x1 + viewport.x2) / 2);
              const lift = Math.round((viewport.y2 - viewport.y1) * 0.6);
              const from = viewport.y2 - Math.round((viewport.y2 - viewport.y1) * 0.2);
              await steps(`engine-machines-forget-scroll-${tag}`, [
                { swipe: { start: `${x},${from}`, end: `${x},${from - lift}`, duration: 800 } },
                still,
              ]);
              swipes += 1;
              reading = readSheet(await screenText(), forgetTitle, forgetMessage, reading.geometry);
            }
            if (!("geometry" in reading) || !endInView(reading.geometry)) {
              // The confirm as it was, then only its numbers.
              await shoot(`engine-machines-forget-${tag}`, "dark");
              throw new Error(
                `Forget's explanation (${tag}, ${swipes} swipes) didn't end inside its viewport above both choices: ${sheetNumbers(reading)}`,
              );
            }
            await steps(`engine-machines-forget-choices-${tag}`, [
              see({ text: "Forget", enabled: true }),
              see({ text: "Cancel", enabled: true }),
            ]);
          } else {
            // At the default size the whole explanation shows at once, above both choices.
            await steps(`engine-machines-forget-${tag}`, [
              tap({ id: "forget-computer" }),
              waitFor(lit(forgetTitle), 20_000),
              {
                scrollUntilVisible: {
                  element: { text: `.*${lit(forgetMessage.split(" ").slice(-4).join(" "))}` },
                  direction: "DOWN",
                  timeout: 30_000,
                  visibilityPercentage: 100,
                },
              },
              still,
              see(lit(forgetMessage)),
              see({ text: "Cancel", enabled: true }),
              see({ text: "Forget", enabled: true }),
            ]);
          }
          await shoot(`engine-machines-forget-${tag}`, "dark");
          // Cancel keeps it: the sheet goes, and the page still names this machine.
          await steps(`engine-machines-kept-${tag}`, [
            tap("Cancel"),
            waitGone(lit(forgetTitle), 10_000),
            see({ id: "forget-computer", text: lit(MACHINE_WORDS.forget(computer)) }),
          ]);
        }
      } finally {
        await reset(
          () => textSize("large"),
          () => simctlOnce(["ui", env.device, "appearance", "light"]),
        );
      }
    };

  it(
    "on the engine: F-003 F-009: connecting, can't reach and Machines: the phone names its machine while it connects and while it can't reach it, Use another machine opens a code's screen and keeps it, Try now reconnects, and Settings › Machines lists it with Forget's confirm",
    { tags: ["engine"] },
    connectingAndMachines(["large"]),
  );

  it(
    "on the engine: #4771: connecting, can't reach and Machines at the largest text size: the phone names its machine while it connects and while it can't reach it, Use another machine opens a code's screen and keeps it, Try now reconnects, and Settings › Machines lists it with Forget's confirm, its explanation scrolled to its end above both choices",
    { tags: ["engine"] },
    connectingAndMachines(["accessibility-extra-extra-extra-large"]),
  );

  it(
    "on the engine: F-090 F-102: on iPhone, a turn that fails ends in its card, the triangle, the bot couldn't finish it and the engine's reason beside the run's closed activity line; Dismiss folds the card to its line, which opens it again",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Bramble"]));
      // Its agent reads, then won't run on the bot's model: the turn fails.
      const [bramble] = await engineBots(url, credential, ["Bramble"], ENGINE_REFUSER);
      const key = await engineTask(url, credential, bramble!, "Plan the beds", "Endings check");
      launch({ fresh: true, engine: true });
      await steps("engine-endings-card", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bramble}` }),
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
        see({ id: "run-line", text: "Couldn't finish.* · 1 action.*" }),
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

  it(
    "#5258 #5645: on the engine: on iPhone, a run its subscription's usage limit stopped says which one is used up and until when, and Move puts the bot on another of its agent's, its long name whole at the largest text size, where Jump to latest sits on none of the card's buttons",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const garden = "Riverside community garden";
      onTestFinished(() => engineRemoveBots(url, credential, ["Rampion"]));
      // Rampion runs on a subscription of this check's own, where its agent stops at the limit.
      // While the check runs, new bots start on another of its own with a long name, so Move goes
      // there and its label has to wrap.
      const homes = ["allotment", "garden"].map((name) =>
        mkdtempSync(join(tmpdir(), `clawtrate-ios-${name}-`)),
      );
      onTestFinished(() => {
        for (const home of homes) rmSync(home, { recursive: true, force: true });
      });
      const {
        made: [allotment],
      } = await engineSubscription(url, credential, "Allotment", homes[0]!);
      const {
        made: [riverside],
      } = await engineSubscription(url, credential, garden, homes[1]!);
      onTestFinished(async () => {
        await engineCommand(url, credential, "subscription.default.set", {
          agent: "codex",
          subscription: "codex",
        });
        for (const each of [riverside!, allotment!])
          await engineRemoveSubscription(url, credential, each);
      });
      await engineCommand(url, credential, "subscription.default.set", {
        agent: "codex",
        subscription: riverside,
      });
      const [rampion] = await engineBots(url, credential, ["Rampion"], ENGINE_LIMITED);
      await engineCommand(url, credential, "bot.update", {
        botId: rampion,
        subscription: allotment,
      });
      const key = await engineTask(url, credential, rampion!, "Plan the beds", "Limit check");
      const open = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${rampion}` }),
        ...openBotTasks(rampion!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
      ];
      const move = { id: "turn-error-move", text: `Move to your ChatGPT plan.+${garden}` };
      const moved = {
        id: "turn-error-title",
        text: `Rampion now runs on your ChatGPT plan.+${garden}\\.`,
      };
      // At the largest text size the card is taller than the chat, which opens at its end: the
      // end of Move's label, or of the title once moved, is in view. Each wraps inside the chat's
      // column, as wide as the composer, the title left of Dismiss, so no part of a name is cut off.
      const largest = async (name: string, shown: typeof move) => {
        try {
          textSize("accessibility-extra-extra-extra-large");
          launch({ engine: true });
          await steps(name, [...open, waitFor(shown, 120_000), still]);
          const boxes = await layout();
          const column = boxes.get("composer")?.[0];
          expect(column, "composer").toBeDefined();
          expect(boxes.get(shown.id), shown.id).toBeDefined();
          for (const id of ["turn-error-title", "turn-error-move", "turn-error-retry"])
            for (const box of boxes.get(id) ?? []) {
              expect(box.x1, id).toBeGreaterThanOrEqual(column!.x1 - 1);
              expect(box.x2, id).toBeLessThanOrEqual(column!.x2 + 1);
            }
          const title = boxes.get("turn-error-title")?.[0];
          const dismiss = boxes.get("turn-error-dismiss")?.[0];
          if (title && dismiss) expect(title.x2).toBeLessThanOrEqual(dismiss.x1 + 1);
          await shoot(name);
          // Back up into the card, its buttons at the chat's foot: Jump to latest, while it shows,
          // sits on none of them (#5645). Each drag is at the chat's edge, beside the card.
          const chat = boxes.get("transcript")![0]!;
          const third = (chat.y2 - chat.y1) / 3;
          const drag = {
            start: `${chat.x2 - 6},${Math.round(chat.y1 + third)}`,
            end: `${chat.x2 - 6},${Math.round(chat.y2 - third)}`,
            duration: 1000,
          };
          for (const time of [1, 2]) {
            await steps(`${name}-up-${time}`, [{ swipe: drag }, still]);
            const buttons = ["turn-error-move", "turn-error-retry", "turn-error-help"];
            expect(underJump(await layout(), buttons), "under Jump to latest").toEqual([]);
          }
          await shoot(`${name}-up`);
        } finally {
          await reset(() => textSize("large"));
        }
      };
      launch({ fresh: true, engine: true });
      await steps("engine-used-up-card", [
        ...open,
        scrollTo(move, "DOWN", 120_000),
        still,
        see({ id: "turn-error-title", text: "Your ChatGPT plan.+Allotment is used up until .+" }),
        notSee({ id: "turn-error-reason" }),
        notSee({ id: "turn-error-reset" }),
        notSee({ id: "turn-error-retry" }),
      ]);
      await shootPostures("engine-used-up");
      await largest("engine-used-up-largest", move);
      launch({ engine: true });
      await steps("engine-used-up-move", [
        ...open,
        scrollTo(move, "DOWN", 120_000),
        still,
        tap({ id: "turn-error-move" }),
        waitFor(moved, 30_000),
        see({ id: "turn-error-retry" }),
        notSee({ id: "turn-error-move" }),
      ]);
      await shootPostures("engine-used-up-moved");
      await largest("engine-used-up-moved-largest", moved);
    },
  );

  it(
    "#5516 #5645: on the engine: on iPhone, a run its subscription's usage limit stopped offers Try again at the reset, which waits with Cancel until Cancel offers it again, whole at the largest text size, where Jump to latest sits on none of the card's buttons",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Tarragon"]));
      // Tarragon runs on a subscription of this check's own, where its agent stops at the limit,
      // which it says resets hours from now.
      const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-allotment-"));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const {
        made: [allotment],
      } = await engineSubscription(url, credential, "Allotment", home);
      onTestFinished(
        async () => void (await engineRemoveSubscription(url, credential, allotment!)),
      );
      const [tarragon] = await engineBots(url, credential, ["Tarragon"], ENGINE_LIMITED);
      await engineCommand(url, credential, "bot.update", {
        botId: tarragon,
        subscription: allotment,
      });
      const key = await engineTask(url, credential, tarragon!, "Plan the beds", "Reset check");
      const open = [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${tarragon}` }),
        ...openBotTasks(tarragon!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
      ];
      const tryAt = { id: "turn-error-try-at-reset", text: "Try again at .+" };
      const waits = { id: "turn-error-waits", text: "Trying again at .+" };
      const cancel = { id: "turn-error-cancel-at-reset" };
      launch({ fresh: true, engine: true });
      await steps("engine-try-at-reset", [
        ...open,
        scrollTo(tryAt, "DOWN", 120_000),
        still,
        notSee({ id: waits.id }),
      ]);
      await shootPostures("engine-try-at-reset");
      await steps("engine-trying-at-reset", [
        tap(tryAt),
        waitFor(waits, 30_000),
        see(cancel),
        notSee({ id: tryAt.id }),
        still,
      ]);
      await shootPostures("engine-trying-at-reset");
      // The task's row in the bot's list while its message waits: a picture of its dot.
      if (await shoot()) {
        await steps("engine-trying-at-reset-tasks", [
          navBack(),
          waitFor({ id: `bot-tasks-${tarragon}` }),
          still,
        ]);
        await shoot("engine-trying-at-reset-tasks");
      }
      // At the largest text size the card is taller than the chat, which opens at its end: the
      // line that it waits and Cancel are above. They wrap inside the chat's column, as wide as the
      // composer. Nothing is pressed at this size, where the composer can cover a button.
      try {
        textSize("accessibility-extra-extra-extra-large");
        launch({ engine: true });
        await steps("engine-trying-at-reset-largest", [
          ...open,
          waitFor({ id: "turn-error" }, 120_000),
          ...scrollToChat(cancel, "UP", 60_000),
        ]);
        const boxes = await layout();
        const column = boxes.get("composer")?.[0];
        expect(column, "composer").toBeDefined();
        for (const id of [waits.id, cancel.id]) {
          expect(boxes.get(id), id).toBeDefined();
          for (const box of boxes.get(id)!) {
            expect(box.x1, id).toBeGreaterThanOrEqual(column!.x1 - 1);
            expect(box.x2, id).toBeLessThanOrEqual(column!.x2 + 1);
          }
        }
        const buttons = [cancel.id, "turn-error-move", "turn-error-help"];
        expect(underJump(boxes, buttons), "under Jump to latest").toEqual([]);
        await shoot("engine-trying-at-reset-largest");
      } finally {
        await reset(() => textSize("large"));
      }
      launch({ engine: true });
      await steps("engine-try-at-reset-cancel", [
        ...open,
        scrollTo(cancel, "DOWN", 120_000),
        still,
        tap(cancel),
        waitFor(tryAt, 30_000),
        notSee({ id: waits.id }),
      ]);
    },
  );

  it(
    "#1649: on the engine: on iPhone, a failed run's Get help opens a sheet of the engine's checks with Check again, and a routine's failed run opens the same about its bot",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      // Its agent reads, then won't run on the bot's model: the task's turn and the routine's fail.
      const [sorrel] = await engineBots(url, credential, ["Sorrel"], ENGINE_REFUSER);
      const key = await engineTask(url, credential, sorrel!, "Plan the beds", "Help check");
      const name = "Bed check";
      const { made } = await engineCommand(url, credential, "checkin.create", {
        botId: sorrel,
        name,
        text: "Look at the beds.",
        schedule: { kind: "every", ms: 3_600_000, anchor: Date.now() },
        target: "new-task",
      });
      const id = made[0]!;
      onTestFinished(async () => {
        await engineCommand(url, credential, "checkin.remove", { checkInId: id });
      });
      await engineCommand(url, credential, "checkin.run", { checkInId: id });
      await until(
        "the routine's run to fail",
        async () => (await engineRoutine(url, credential, id)).runs[0]?.turn?.state === "failed",
        120_000,
      );
      // A row is one element that reads its outcome, line, reason and source. Its id lands on the
      // line inside, as @expo/ui sets an id before the modifier that makes the row one element.
      const row = (check: string, outcome: string, line: string): Step[] => [
        see({ id: `help-${check}`, text: lit(line) }),
        see({ text: `${outcome}: ${lit(line)} .+` }),
      ];
      const bot = [
        ...row("engine", "Fine", "Clawtrate is connected to your bots' engine."),
        ...row("program", "Fine", "Codex is installed and signed in."),
        ...row("subscription", "Fine", "Codex isn't at a usage limit."),
        ...row("folder", "Fine", "This bot's folder is in place."),
      ];
      const failed = "Codex wouldn't run this bot's model.";
      const attempt = { id: "help-attempt", text: lit(failed) };
      const sheet = { id: "help-sheet" };
      launch({ fresh: true, engine: true });
      await picturedSteps("engine-help-card", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        ...openBotTasks(sorrel!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        scrollTo({ id: "turn-error-help", text: "Get help" }, "DOWN", 120_000),
        still,
        capture("engine-help-card"),
        tap({ id: "turn-error-help" }),
        waitFor(attempt, 60_000),
        see({ id: "help-title", text: "Get help" }),
        see({ id: "help-close", text: "Close" }),
        ...bot,
        ...row("attempt", "Problem", failed),
        capture("engine-help-sheet"),
        // Check again waits for the engine's answer, then shows the same run's rows.
        tap({ id: "help-check", text: "Check again" }),
        waitFor({ id: "help-check", enabled: true }, 60_000),
        waitFor(attempt, 60_000),
        tap({ id: "help-close" }),
        waitGone(sheet, 10_000),
        see({ id: "turn-error-help" }),
      ]);
      // The routine's run has no turn of a chat to ask about: the sheet checks its bot alone.
      const routine = { id: `routine-${lit(id)}`, text: `${lit(name)}, .+` };
      const help = { id: "routine-run-help-.*", text: "Get help, .+" };
      await picturedSteps("engine-help-routine", [
        navBack(),
        waitFor({ id: `bot-tasks-${sorrel}` }, 20_000),
        tap({ text: "Routines" }),
        waitFor(routine, 60_000),
        tap(routine),
        waitFor({ text: lit(name) }),
        scrollTo(help, "DOWN", 60_000),
        still,
        capture("engine-help-routine-run"),
        tap(help),
        waitFor({ id: "help-folder" }, 60_000),
        ...bot,
        notSee({ id: "help-attempt" }),
        capture("engine-help-routine-sheet"),
        tap({ id: "help-close" }),
        waitGone(sheet, 10_000),
      ]);
    },
  );

  it(
    "#1649: on the engine: on iPhone, a joined phone's Get help says where a moved folder is fixed, offers Reconnect while the engine is out of reach, and checks again once it's back",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Tansy"]));
      // The bot runs on a subscription of this check's own, whose folder then goes: its run fails.
      const home = mkdtempSync(join(tmpdir(), "clawtrate-ios-potting-shed-"));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const {
        made: [shed],
      } = await engineSubscription(url, credential, "Potting shed", home);
      onTestFinished(async () => void (await engineRemoveSubscription(url, credential, shed!)));
      const [tansy] = await engineBots(url, credential, ["Tansy"]);
      await engineCommand(url, credential, "bot.update", { botId: tansy, subscription: shed });
      rmSync(home, { recursive: true, force: true });
      const key = await engineTask(url, credential, tansy!, "Plan the beds", "Shed check");
      // Joined through a proxy of the check's own, which puts the engine out of reach. A joined
      // phone manages the engine but isn't the owner's app, which alone confirms a folder.
      const proxy = new EngineProxy(url, "pair");
      onTestFinished(() => proxy.cut());
      const through = new URL(await proxy.start());
      // The joins check counts the devices the engine lets in: this one goes once the check ends.
      onTestFinished(async () => void (await revokeDevices(url, credential)));
      launch({ fresh: true, engine: "joined" });
      const link = await engineLink(url, credential, through.host);
      await withSetupCode("engine-help-join", link, () =>
        steps("engine-help-join", [
          waitFor({ id: "welcome" }, 120_000),
          scrollTo({ id: "paste-setup-code" }, "DOWN"),
          tap({ id: "paste-setup-code" }),
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          waitFor({ id: "home" }, 120_000),
        ]),
      );
      // Named as the engine's sentences name a subscription: its agent's program, then its name.
      const moved = `${programNameOf("codex", "Potting shed")}'s folder moved or changed, so nothing starts on it.`;
      // In place of Confirm folder, under the line and in the row's spoken label.
      const instead = {
        text: `Problem: ${lit(moved)} ${lit(`Fix this on ${ENGINE_COMPUTER}.`)} .+`,
      };
      const reconnect = { id: "help-engine-fix", text: "Reconnect" };
      const away = "Clawtrate isn't connected to your bots' engine.";
      await picturedSteps("engine-help-instead", [
        homeRow({ id: `bot-${tansy}` }),
        ...openBotTasks(tansy!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        scrollTo({ id: "turn-error-help", text: "Get help" }, "DOWN", 120_000),
        still,
        tap({ id: "turn-error-help" }),
        waitFor({ id: "help-subscription", text: lit(moved) }, 60_000),
        see(instead),
        notSee({ id: "help-subscription-fix" }),
        notSee(reconnect),
        capture("engine-help-instead"),
      ]);
      await proxy.cut();
      try {
        // The sheet checks again by itself as the connection goes, and offers the window's own
        // Reconnect, which dials at once even while nothing answers.
        await picturedSteps("engine-help-reconnect", [
          waitFor({ id: "help-engine", text: lit(away) }, 60_000),
          see({ text: `Problem: ${lit(away)} .+` }),
          notSee({ id: "help-subscription" }),
          see(reconnect),
          capture("engine-help-reconnect"),
          tap(reconnect),
        ]);
      } finally {
        await reset(() => proxy.restore());
      }
      // Back, it checks again by itself: the bot's rows, and no Reconnect.
      await steps("engine-help-back", [
        waitFor({ id: "help-subscription", text: lit(moved) }, 120_000),
        see(instead),
        notSee(reconnect),
        tap({ id: "help-close" }),
        waitGone({ id: "help-sheet" }, 10_000),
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
      const back = { id: "BackButton" };
      const home = { id: "home" };
      const field = { id: "composer-field" };
      const start = homeBar.newTask;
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
        { swipe: { from: home, direction: "DOWN" } },
        still,
        see({ id: `need-${question}` }),
        see(start),
        see(homeBar.settings),
        see(homeBar.search),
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
      // System bar items carry no test id: each is found by its words.
      const controls = [/^Settings, Connected to .+$/, "Search", "New task"];
      const barBox = (label: string | RegExp) =>
        waitForLayout(String(label), (at) => at.get(String(label))?.[0], {
          accessibleText: label,
          ms: 10_000,
        });
      if (isDuo) {
        const shape = measuredWindows(Math.ceil((Date.now() - started) / 1000) + 30).at(-1)!;
        expect(["left", "right"]).toContain(shape.bar);
        for (const label of controls) {
          const item = await barBox(label);
          const x = (item.x1 + item.x2) / 2;
          if (shape.bar === "left") expect(x, String(label)).toBeLessThan(shape.safe.left);
          else expect(x, String(label)).toBeGreaterThan(shape.width - shape.safe.right);
        }
      } else {
        for (const label of controls)
          expect((await barBox(label)).y2, String(label)).toBeLessThanOrEqual(list.y1 + 1);
        expect((await barBox("New task")).x1).toBeGreaterThanOrEqual((await barBox("Search")).x2);
      }
      const keyboard = () =>
        until("the composer above the keyboard", async () => {
          const composer = (await layout()).get("composer")?.[0];
          return composer && composer.y2 < bottom * 0.8 ? true : null;
        });
      await shoot("home-work", "dark");
      await picturedSteps("home-all", [
        tap({ id: `need-${question}` }),
        waitFor({ id: "question-card" }, 60_000),
        see({ id: "question-title", text: lit(ENGINE_BED) }),
        capture("home-question", "dark"),
        tap(back),
        waitFor({ id: `need-${approval}` }),
        tap({ id: `need-${approval}` }),
        waitFor({ id: "approval-card" }, 60_000),
        see({ id: "approval-title", text: "Run a command" }),
        see({ id: "approval-reason", text: lit(ENGINE_APPROVE_REASON) }),
        tap({ id: "approval-details" }),
        see({ id: "approval-call", text: lit(ENGINE_TO_APPROVE) }),
        capture("home-approval", "dark"),
        tap(back),
        waitFor({ id: `recent-${recent}` }),
        tap({ id: `recent-${recent}` }),
        waitFor(lit("Noted: Two packets of beans"), 60_000),
        typeInto("composer-field", "Add another packet"),
        tap(back),
        waitFor({ id: `recent-${recent}`, text: ".*Draft.*Add another packet.*" }),
        capture("home-draft", "dark"),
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
        navBack("Home"),
        waitFor(start),
        tap(start),
        waitFor({ id: "new-task" }),
        waitFor(field),
        see({ id: "new-task-name", text: "(Pip|Otto|Ada|Fern)" }),
        see({ id: "new-task-hint", text: "Your first message starts a new task with .*" }),
      ]);
      await keyboard();
      await shoot("home-new", "dark");
      await picturedSteps("home-unsent", [
        typeInto("composer-field", words),
        tap({ id: "new-task-bot" }),
        waitFor({ id: `choose-${ada}` }),
        capture("home-bots", "dark"),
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
        navBack("Home"),
        waitFor({ id: `recent-new:${ada}`, text: `.*Draft.*${words}.*` }),
      ]);
      expect(await engineTasks(url, credential, ada!)).toHaveLength(2);
      await shoot("home-unsent", "dark");
      await steps("home-sent", [
        tap({ id: `recent-new:${ada}` }),
        waitFor({ id: "composer-field", text: `.*${words}.*` }),
        tap({ id: "send" }),
        waitFor(lit(`Noted: ${words}`), 90_000),
      ]);
      const held = await waitForLayout("Back", (at) => at.get(back.id)?.[0], { ms: 10_000 });
      const heldX = Math.round((held.x1 + held.x2) / 2);
      await picturedSteps("home-switch", [
        // The system's Back: held, it lists the pages beneath (#3490). The menu opens under the
        // finger, and letting go there chooses the row under it, so the hold slides below the
        // menu's one row first (#4186), slowly: the menu opens only for a finger held still.
        {
          swipe: {
            start: `${heldX},${Math.round((held.y1 + held.y2) / 2)}`,
            end: `${heldX},${held.y2 + 40}`,
            duration: 8_000,
          },
        },
        still,
        // Held, Back opens its menu over itself and the chat stays. If it went back instead,
        // "Home" would name the whole list, and a tap on it would open the task in the middle.
        notSee(back),
        notSee(home),
        waitFor("Home"),
        capture("home-back-menu", "dark"),
        tap("Home"),
        waitFor(home),
        waitFor(start),
        tap(start),
        waitFor({ id: "new-task-bot", text: ".*Ada.*" }),
        navBack("Home"),
        waitFor(home),
        notSee({ id: `recent-new:${ada}` }),
        homeRow({ id: `bot-${ada}` }),
      ]);
      await shoot("home-roster", "dark");
      await picturedSteps("home-close-menu", [
        ...holdUntilShown({ id: `bot-${ada}` }, "Profile", "Hold Ada"),
        see("Copy link"),
        capture("home-held", "dark"),
        closeMenu,
        waitGone("Profile"),
      ]);
      if (shots) {
        textSize("accessibility-extra-extra-extra-large");
        try {
          const waiting = { id: `need-${question}`, text: ".*Question.*" };
          await steps("home-large", [
            // The approval can fill the first screen, and one swipe can skip a whole question.
            scrollTo({ id: "home-needs" }, "UP", LARGEST_TEXT_SCROLL_MS),
            {
              scrollUntilVisible: {
                element: waiting,
                direction: "DOWN",
                timeout: LARGEST_TEXT_SCROLL_MS,
                visibilityPercentage: 50,
              },
            },
            still,
          ]);
          // Maestro's centring swipe can carry the start of the question above the header.
          const row = await waitForLayout("Home question", (at) => at.get(waiting.id)?.[0]);
          if (row.y2 > bottom) {
            await steps("home-question-in-view", [
              { swipe: { start: "50%,65%", end: "50%,46%", duration: 600 } },
              still,
              see(waiting),
            ]);
          }
          await shoot("home-large", "dark");
        } finally {
          await reset(() => textSize("large"));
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
    "on the engine: #3783: iPhone Home says what answering each request changes, and a question answered elsewhere goes quiet until it is opened",
    { tags: ["engine"], timeout: 20 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      const names = ["Pip", "Otto"];
      const [pip] = await engineBots(url, credential, ["Pip"], ENGINE_WORK_ASKER);
      const [otto] = await engineBots(url, credential, ["Otto"], ENGINE_APPROVER);
      onTestFinished(async () => {
        await engineLeave(url, credential, pip!);
        await engineRemoveBots(url, credential, names);
      });
      const question = await engineTask(url, credential, pip!, "Water the garden", "Watering");
      await until("the question", async () =>
        (await engineRequests(url, credential, question)).find((row) => row.status === "open"),
      );
      const approval = await engineTask(url, credential, otto!, "Tidy the shed", "Garden tools");
      await until("the approval", async () =>
        (await engineRequests(url, credential, approval)).find((row) => row.status === "open"),
      );
      launch({ fresh: true, engine: true });
      await steps("needs-you-changes", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `need-${approval}`, text: ".*Approval.*" }, 60_000),
        waitFor({
          id: `need-change-${approval}`,
          text: lit(`Allowing runs ${ENGINE_TO_APPROVE}.`),
        }),
        waitFor({ id: `need-change-${question}`, text: "Your answer lets Pip go on\\." }),
        see({ id: "home-needs-count", text: "2 waiting" }),
        still,
      ]);
      await shoot("home-needs-you");
      // Skipped on the engine, as another device would answer it: the row stays, quiet.
      await engineSkipQuestions(url, credential, question);
      await picturedSteps("needs-you-open", [
        waitFor({ id: `settled-${question}`, text: ".*No longer waiting.*" }, 90_000),
        notSee({ id: `need-change-${question}` }),
        see({ id: "home-needs-count", text: "1 waiting" }),
        still,
        capture("home-needs-you-settled"),
        tap({ id: `settled-${question}` }),
        waitFor({ id: "composer-field" }, 60_000),
        navBack("Home"),
        waitFor({ id: `need-${approval}` }),
        notSee({ id: `settled-${question}` }),
      ]);
    },
  );

  it(
    "on the engine: F-704 F-705 F-073 F-112 F-113 F-292 F-302 F-303 F-663: iPhone answers in the composer, keeps the question and draft through a relaunch, and approves with activity closed",
    { tags: ["engine"], timeout: 75 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Sage"]));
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
      // Send refocuses the composer. Drag down in the transcript to put the keyboard away.
      const dismissQuestionKeyboard: Step = {
        swipe: { ...dismissKeyboard.swipe, direction: "DOWN" },
      };
      /** The card's title, brought into view with the keyboard put away. */
      const toTitle: Step[] = [
        waitFor({ id: "question-card" }, 300_000),
        // The folded Duo's right edge is outside the transcript.
        dismissQuestionKeyboard,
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
      await steps("engine-questions-paste", [
        waitFor({ id: "welcome" }, 120_000),
        scrollTo({ id: "paste-setup-code" }, "DOWN"),
        tap({ id: "paste-setup-code" }),
        waitFor({ id: "setup-code-field" }),
      ]);
      // A code lasts five minutes, and the engine refuses an expired one as it does a used one:
      // made before the welcome on a slow Duo, it ran out before Connect (#2852).
      const link = await engineLink(url, credential);
      await withSetupCode("engine-questions-join", link, () =>
        steps("engine-questions-join", [
          typeInto("setup-code-field", link, { secret: true, from: "setup-code-field" }),
          { pressKey: "Enter" },
          waitFor({ id: "setup-code-review" }),
          scrollTo({ id: "connect-setup-code" }, "DOWN"),
          tap({ id: "connect-setup-code" }),
          // A refused code goes back to the paste page, which says why.
          waitGone({ id: "setup-code-connecting" }),
          notSee({ id: "setup-code-problem" }),
          waitFor({ id: "home" }, 120_000),
        ]),
      );
      await steps("engine-questions-open", open);
      // A stalled screen read fails its wait within minutes, not at this check's 75-minute limit.
      const bounded = { readMs: 3 * 60_000 };
      const resting = await waitForLayout(
        "composer at rest",
        (at) => at.get("composer")?.[0],
        bounded,
      );

      // One question: shown in full, once, and the chat waits for you. The answer bar shows only
      // with the keyboard up, when the card may be out of view.
      await steps("engine-questions-ask", [
        ...toTitle,
        notSee({ id: "answer-bar" }),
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

      // A tap answers it: the card leaves, the answer is your message under the question's one
      // muted line, and the turn goes on. Pressed, the line shows the whole question.
      const route = { id: "question-quote", text: lit(`Answer to: ${ENGINE_ROUTE}`) };
      await picturedSteps("engine-questions-quote-close", [
        ...scrollToChat({ id: "question-option-A" }, "UP"),
        tap({ id: "question-option-A" }),
        waitFor(route, 60_000),
        waitFor({ id: "turn-user", text: said("Lake loop") }, 60_000),
        notSee({ id: "question-card" }),
        notSee({ id: "question-folded" }),
        waitGone({ id: "running" }, 180_000),
        scrollTo(route, "UP"),
        capture("engine-question-answered"),
        tap(route),
        still,
        capture("engine-question-quote-open"),
        tap(route),
        still,
      ]);

      const bar = { id: "answer-bar", text: lit("Answering Sage") };
      const draft = { id: "composer-field", text: "Coast weekend" };
      await steps("engine-questions-typed-ask", [
        ...ask("And a name for it?"),
        ...scrollToChat({ id: "question-own" }, "DOWN"),
      ]);
      await waitForLayout(
        "the keyboard to close",
        (at) => at.get("composer")?.[0]?.y2 === resting.y2,
        bounded,
      );
      await steps("engine-questions-own-answer", [
        tap({ id: "question-own" }),
        see(bar),
        notSee({ id: "question-own-row" }),
      ]);
      // Check focus before typeInto taps the field itself.
      const raised = resting.y2 * 0.8;
      await waitForLayout(
        "Own answer raises the composer",
        (at) => {
          const composer = at.get("composer")?.[0];
          return composer && composer.y2 < raised;
        },
        bounded,
      );
      await steps("engine-questions-type", [
        typeInto("composer-field", "Coast weekend"),
        notSee({ id: "mode-word" }),
      ]);
      await waitForLayout(
        "the question and Send above the keyboard",
        (at) => {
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
        },
        bounded,
      );
      await shoot("engine-question-typing");
      await picturedSteps("engine-questions-resume", [
        tap({ id: "answer-clear" }),
        waitFor({ id: "answer-resume" }),
        notSee({ id: "answer-bar" }),
        see(draft),
        still,
        capture("engine-question-separate"),
        tap({ id: "answer-resume" }),
        waitFor(bar),
        see(draft),
        still,
      ]);
      launch({ engine: "joined" });
      await steps("engine-questions-relaunch", [
        ...open,
        waitFor(draft, 120_000),
        notSee({ id: "answer-bar" }),
        tap({ id: "composer-field" }),
        waitFor(bar),
        still,
      ]);
      await shootPostures("engine-question-restored");
      await steps("engine-questions-typed-send", [
        tap({ id: "send" }),
        waitFor({ id: "question-quote", text: lit(`Answer to: ${ENGINE_TRIP_NAME}`) }, 60_000),
        waitFor({ id: "turn-user", text: said("Coast weekend") }, 60_000),
        notSee({ id: "question-folded" }),
        waitGone({ id: "running" }, 180_000),
      ]);

      // Dismissed: no answer is sent, the card leaves nothing in its place, and the turn goes on.
      await steps("engine-questions-dismiss", [
        ...ask("Plan it once more"),
        // Centering the card's × can scroll it behind the answer bar's × on the cover.
        { tapOn: { id: "jump-to-latest", optional: true } },
        waitGone({ id: "jump-to-latest" }, 20_000),
        still,
        tap({ id: "question-dismiss" }),
        waitGone({ id: "question-card" }, 60_000),
        waitGone({ id: "running" }, 180_000),
        notSee({ id: "question-folded" }),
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

      onTestFinished(() => engineRemoveBots(url, credential, ["Bracken"]));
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
        see({ id: "approval-reason", text: lit(ENGINE_APPROVE_REASON) }),
        notSee({ id: "approval-call" }),
        see({ id: "approval-approve", text: "Allow once" }),
        see({ id: "approval-always", text: "Always allow" }),
        see({ id: "approval-deny", text: "Don't allow" }),
        tap({ id: "approval-details" }),
        see({ id: "approval-call", text: lit(ENGINE_TO_APPROVE) }),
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
    "on the engine: #3705: iPhone asks for approval in plain words, answers Always allow, and lists it under Rules",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Bracken"]));
      const [bracken] = await engineBots(url, credential, ["Bracken"], ENGINE_APPROVER);
      onTestFinished(() => engineLeave(url, credential, bracken!));
      const task = await engineTask(
        url,
        credential,
        bracken!,
        "Tidy the shed",
        "Always allow check",
      );
      launch({ fresh: true, engine: true });
      await steps("engine-always-ask", [
        waitFor({ id: "home" }, 120_000),
        waitFor({ id: `need-${task}` }, 120_000),
        tap({ id: `need-${task}` }),
        waitFor({ id: "approval-card" }, 180_000),
        see({ id: "approval-title", text: "Run a command" }),
        see({ id: "approval-reason", text: lit(ENGINE_APPROVE_REASON) }),
        notSee({ id: "approval-call" }),
        see({ id: "approval-approve", text: "Allow once" }),
        see({ id: "approval-always", text: "Always allow" }),
        see({ id: "approval-deny", text: "Don't allow" }),
        still,
      ]);
      await shootPostures("engine-always-ask");
      await steps("engine-always-details", [
        tap({ id: "approval-details" }),
        see({ id: "approval-call", text: lit(ENGINE_TO_APPROVE) }),
        still,
      ]);
      await shootPostures("engine-always-details");
      await steps("engine-always-allow", [
        tap({ id: "approval-always" }),
        waitFor(
          {
            id: "approval-always-line",
            text: lit(`Always allowed. Bracken runs ${ENGINE_TO_APPROVE} without asking.`),
          },
          60_000,
        ),
        notSee({ id: "approval-approve" }),
        waitGone({ id: "running" }, 120_000),
      ]);
      await shootPostures("engine-always-allowed");
      expect(await engineRequests(url, credential, task)).toMatchObject([
        { kind: "approval", status: "answered", answer: { optionId: "accept", always: true } },
      ]);
      await steps("engine-always-rules", [
        tap({ id: "approval-rules" }),
        waitFor({ id: "profile-allowed-0", text: `.*${lit(ENGINE_TO_APPROVE)}.*` }, 60_000),
      ]);
      await shootPostures("engine-always-rules");
    },
  );

  it(
    "on the engine: F-668: at the largest text size a pending question stays reachable above the keyboard",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Flint"]));
      const [flint] = await engineBots(url, credential, ["Flint"], ENGINE_LONG_ASKER);
      // Its first turn writes a long itinerary; the next asks the trip's name and waits.
      const key = await engineTask(url, credential, flint!, "Plan the trip", "Trip questions");
      // Queued after the itinerary's turn, never steered into it.
      await engineSend(url, credential, key, "And what should we call it?", "queue");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      launch({ fresh: true, engine: true });
      await steps("engine-ax5-open-question-task", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${flint}` }),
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
          see({ id: "answer-bar", text: lit("Answering Flint") }),
          see(jump),
        ]);
        // The draft gives way: the button sits whole below the header and above the answer bar.
        await until("Jump to latest between the header and the composer", async () => {
          const boxes = await layout();
          const pill = boxes.get("jump-to-latest")?.[0];
          const transcript = boxes.get("transcript")?.[0];
          const header = boxes.get("chat-header-overlay")?.[0];
          const bar = boxes.get("answer-bar")?.[0];
          const top = header ? header.y2 + CHAT_HEADER_FADE : transcript?.y1;
          return top !== undefined && pill && bar && pill.y1 >= top - 1 && pill.y2 <= bar.y1 + 1;
        });
        await shoot("engine-chat-ax5-jump-with-draft");
        await steps("engine-ax5-jump-tap", [tap(jump), waitGone(jump)]);
        await steps("engine-ax5-focus-answer", [
          // The field keeps the focus and its caret after the draft. A tap on a field of several
          // lines puts the caret where it lands, so the draft is erased from its end first.
          { eraseText: 80 },
          typeInto("composer-field", "Weekend by the coast"),
          see({ id: "answer-bar", text: lit("Answering Flint") }),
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
            await reset(() => duoPosture("folded"));
          }
        }
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  it(
    "on the engine: #5923: on iPhone, words typed for a secret stay out of a message once its question closes, until Clear",
    { tags: ["engine"], timeout: 30 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Sorrel"]));
      const [sorrel] = await engineBots(url, credential, ["Sorrel"], ENGINE_KEY_ASKER);
      const key = await engineTask(url, credential, sorrel!, "Open the shed", "Shed");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      const typed = { id: "composer-field", text: "shed-code-4417" };
      launch({ fresh: true, engine: true });
      await steps("secret-5923-type", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${sorrel}` }),
        ...openBotTasks(sorrel!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "question-card" }, 180_000),
        typeInto("composer-field", typed.text),
      ]);
      // The question closes elsewhere while what was typed for it is still in the box.
      await engineSkipQuestions(url, credential, key);
      await steps("secret-5923-closed", [
        waitFor({ id: "secret-closed" }, 60_000),
        see({ text: ".*That question has closed.*" }),
        notSee({ id: "answer-clear" }),
        see({ id: "send", enabled: false }),
        see(typed),
        still,
      ]);
      await shoot("secret-closed");
      await steps("secret-5923-clear", [
        tap({ id: "secret-clear" }),
        waitGone({ id: "secret-closed" }),
        notSee(typed),
        notSee({ id: "send" }),
      ]);
    },
  );

  it(
    "on the engine: #3222: on iPhone, every choice of a five-choice question with long options can be read with the keyboard closed and open, and pressed",
    // Each choice is reached twice, a Maestro flow or more each, at about a minute a flow.
    { tags: ["engine"], timeout: 75 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Wren"]));
      const [wren] = await engineBots(url, credential, ["Wren"], ENGINE_CHOOSER);
      const key = await engineTask(url, credential, wren!, "Plan the garden's week", "Week plan");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      const choices = ENGINE_WEEK_PLANS.map((label, index) => ({
        letter: "ABCDE"[index]!,
        label,
      }));
      const option = ({ letter, label }: (typeof choices)[number]) => ({
        id: `question-option-${letter}`,
        text: lit(`${letter}, ${label}`),
      });
      /**
       * Drags the chat a third of what shows of it at a time, toward the choice, until its row
       * shows whole. A drag starts in what shows of the chat: with the keyboard up on the folded
       * Duo that is a strip above the composer, and the middle of the screen, where Maestro's
       * scrolls start, is the composer. The first drag puts the keyboard away, as for a person.
       * A row out of view is not in Maestro's hierarchy: `missing` says which way it lies then.
       */
      const reach = async (choice: (typeof choices)[number], missing: "above" | "below") => {
        for (let drag = 0; ; drag++) {
          const at = await layout();
          const row = at.get(option(choice).id)?.[0];
          const transcript = at.get("transcript")?.[0];
          const header = at.get("chat-header-overlay")?.[0];
          const below = at.get("answer-bar")?.[0] ?? at.get("composer")?.[0];
          if (!transcript || !below) throw new Error("No chat to drag");
          const top = header ? header.y2 + CHAT_HEADER_FADE : transcript.y1;
          const bottom = Math.min(transcript.y2, below.y1);
          if (row && row.y1 >= top - 1 && row.y2 <= bottom + 1) return;
          if (drag === 12)
            throw new Error(`Choice ${choice.letter} out of reach: ${JSON.stringify(row)}`);
          const x = Math.round((transcript.x1 + transcript.x2) / 2);
          const middle = (top + bottom) / 2;
          const lies = row ? (row.y2 > bottom ? "below" : "above") : missing;
          const half = ((bottom - top) / 6) * (lies === "below" ? 1 : -1);
          await steps(`choices-drag-${choice.letter}-${drag}`, [
            {
              swipe: {
                start: `${x}, ${Math.round(middle + half)}`,
                end: `${x}, ${Math.round(middle - half)}`,
                duration: 600,
              },
            },
            still,
          ]);
        }
      };
      /**
       * The option's row wholly between the header's fade and the composer, and Jump to latest
       * over none of the choices.
       */
      const inView = (choice: (typeof choices)[number], keyboard: string) =>
        waitForLayout(
          `${keyboard}: choice ${choice.letter} wholly in view`,
          (at) => {
            const row = at.get(option(choice).id)?.[0];
            const transcript = at.get("transcript")?.[0];
            const header = at.get("chat-header-overlay")?.[0];
            const composer = at.get("composer")?.[0];
            const pill = at.get("jump-to-latest")?.[0];
            const top = header ? header.y2 + CHAT_HEADER_FADE : transcript?.y1;
            const covered =
              pill !== undefined &&
              choices.some(({ letter }) =>
                (at.get(`question-option-${letter}`) ?? []).some(
                  (each) => each.y1 < pill.y2 && each.y2 > pill.y1,
                ),
              );
            return top !== undefined &&
              row &&
              composer &&
              !covered &&
              row.y1 >= top - 1 &&
              row.y2 <= composer.y1 + 1
              ? true
              : null;
          },
          {
            describe: (at) =>
              [
                "transcript",
                "chat-header-overlay",
                option(choice).id,
                "jump-to-latest",
                "answer-bar",
                "composer",
              ]
                .map((id) => `${id} ${JSON.stringify(at.get(id)?.[0] ?? null)}`)
                .join("; "),
          },
        );
      launch({ fresh: true, engine: true });
      await steps("choices-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${wren}` }),
        ...openBotTasks(wren!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "composer-field" }),
        waitFor({ id: "question-card" }, 180_000),
        dismissKeyboard,
        still,
        scrollTo({ id: "question-title", text: lit(ENGINE_WEEK) }, "UP"),
        still,
      ]);
      await shoot("question-choices-closed");
      for (const choice of choices) {
        await reach(choice, "below");
        await inView(choice, "keyboard closed");
      }
      await shoot("question-choices-closed-end");

      // Typing an answer of your own keeps every choice a scroll away, and the draft stays.
      const draft = { id: "composer-field", text: "Only the roses" };
      await steps("choices-type", [
        typeInto("composer-field", "Only the roses"),
        see({ id: "answer-bar", text: lit("Answering Wren") }),
        still,
      ]);
      await shoot("question-choices-keyboard");
      for (const choice of [...choices].reverse()) {
        await reach(choice, "above");
        await steps(`choices-keyboard-${choice.letter}`, [see(draft)]);
        await inView(choice, "after a drag with the keyboard open");
        await steps(`choices-keyboard-${choice.letter}-again`, [
          tap({ id: "composer-field" }),
          see({ id: "answer-bar", text: lit("Answering Wren") }),
          still,
        ]);
      }
      await shoot("question-choices-keyboard-again");

      // The fifth choice answers the question like any other.
      const last = choices[4]!;
      await steps("choices-press-last", [dismissKeyboard, still]);
      await reach(last, "below");
      await steps("choices-press-last-tap", [
        tap(option(last)),
        waitFor({ id: "turn-user", text: said(last.label) }, 60_000),
        notSee({ id: "question-card" }),
      ]);
      expect(
        (await engineRequests(url, credential, key)).map(({ status, answer }) => ({
          status,
          answer,
        })),
      ).toEqual([{ status: "answered", answer: { optionId: "plan-5" } }]);
    },
  );

  it(
    "#3824: on the engine: on iPhone and the folded Duo, a five-choice question draws each choice the engine sent, read whole by dragging with the keyboard closed and open and at the largest text size, and a typed answer stays through unfolding",
    // At the largest text size a read takes dozens of drags, several to a Maestro flow.
    { tags: ["engine"], timeout: 90 * 60_000 },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Wren"]));
      const [wren] = await engineBots(url, credential, ["Wren"], ENGINE_CHOOSER);
      const key = await engineTask(url, credential, wren!, "Plan the garden's week", "Choices");
      onTestFinished(() => engineSkipQuestions(url, credential, key));
      launch({ fresh: true, engine: true });
      await steps("choices-3824-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${wren}` }),
        ...openBotTasks(wren!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor({ id: "composer-field" }),
        waitFor({ id: "question-card" }, 180_000),
      ]);
      // What the phone was sent: the engine's record of the open question.
      const [asked] = await engineRequests(url, credential, key);
      const sent = asked!.options.map(({ label }, index) => `${"ABCDE"[index]}, ${label}`);
      expect(sent).toHaveLength(5);
      /** What shows of the chat: below the header's fade and above the answer bar or composer. */
      const shown = (at: LayoutMap) => {
        const transcript = at.get("transcript")?.[0];
        const header = at.get("chat-header-overlay")?.[0];
        const below = at.get("answer-bar")?.[0] ?? at.get("composer")?.[0];
        if (!transcript || !below) throw new Error("No chat to drag");
        const top = header ? header.y2 + CHAT_HEADER_FADE : transcript.y1;
        return {
          x: Math.round((transcript.x1 + transcript.x2) / 2),
          top,
          bottom: below.y1,
        };
      };
      /**
       * Drags from the card's title and Dismiss down to its Own answer, as a person reads it,
       * and gives each choice's words once every part of its row has shown; a row taller than
       * what shows is read in parts.
       */
      const read = async (name: string, perFlow = 4) => {
        const top = await dragUntil(`${name}-up`, {
          start: await layout(),
          toward: "above",
          most: 16,
          // One drag a flow: more carry the chat past the title to its top, where the card is out
          // of view and the Jump to latest pill sits on the down drags' start, so they move nothing.
          perFlow: 1,
          shown,
          done: (at) => {
            const title = at.get("question-title")?.[0];
            const dismiss = at.get("question-dismiss")?.[0];
            return !!title && !!dismiss && title.y1 >= shown(at).top - 1;
          },
        });
        if (!top) throw new Error(`${name}: the question's title out of reach`);
        // Even a tall row must be read in overlapping pieces. With the keyboard up on the
        // folded Duo the only room to start a drag is a narrow strip above the composer.
        const rows = new ChoiceRows(name, "ABCDE");
        const end = await dragUntil(`${name}-down`, {
          start: top,
          toward: "below",
          // At the largest size each folded row can take more than six overlapping drags.
          most: 12 * sent.length,
          perFlow,
          shown,
          // Own answer in parts too: folded, at the largest size, it takes more than half of what
          // shows, and by where the drags leave it no one layout has it whole.
          done: (at) => {
            rows.add(at, shown(at));
            return rows.ownAnswer;
          },
        });
        if (!end) throw new Error(`${name}: Own answer out of reach after ${rows.letters}`);
        return rows.whole();
      };

      await steps("choices-3824-closed", [dismissKeyboard, still]);
      await shoot("choices-3824-closed");
      expect(await read("choices-3824-closed")).toEqual(sent);

      // Back at the chat's end, where it opens, before the keyboard comes.
      const chatEnd = await dragUntil("choices-3824-end", {
        start: await layout(),
        toward: "below",
        most: 8,
        perFlow: 4,
        shown,
        done: (at) => {
          const line = at.get("running")?.[0];
          return !!line && line.y2 <= shown(at).bottom + 1 && !at.has("jump-to-latest");
        },
      });
      if (!chatEnd) throw new Error("The chat's end out of reach");

      // Answering in your own words keeps the card, and its choices a drag away.
      const draft = { id: "composer-field", text: "Only the roses" };
      const bar = { id: "answer-bar", text: lit("Answering Wren") };
      await steps("choices-3824-type", [typeInto("composer-field", "Only the roses"), see(bar)]);
      // The keyboard risen at the chat's end shows the question and its first choice, not only
      // the card's foot.
      await waitForLayout("the question and choice A above the answer bar", (at) => {
        const { top, bottom } = shown(at);
        const title = at.get("question-title")?.[0];
        const first = at.get("question-option-A")?.[0];
        return title && first && title.y1 >= top - 1 && first.y1 < bottom ? true : null;
      });
      await shoot("choices-3824-keyboard");
      expect(await read("choices-3824-keyboard")).toEqual(sent);
      await steps("choices-3824-draft", [see(draft)]);

      textSize("accessibility-extra-extra-extra-large");
      try {
        await steps("choices-3824-largest", [still]);
        await shoot("choices-3824-largest");
        // The answer bar, composer and keyboard leave a strip of the chat, and a drag from it down
        // into the keyboard puts the keyboard away, as for a person.
        const strip = await waitForLayout("a strip of the chat above the answer bar", (at) => {
          const { x, top, bottom } = shown(at);
          const composer = at.get("composer")?.[0];
          return composer && bottom - top >= TOUCH.taskRow ? { x, top, bottom, composer } : null;
        });
        await steps("choices-3824-largest-keyboard-away", [
          {
            swipe: {
              start: `${strip.x}, ${Math.round((strip.top + strip.bottom) / 2)}`,
              end: `${strip.x}, ${strip.composer.y2 + 120}`,
              duration: 800,
            },
          },
          waitGone({ id: "answer-bar" }),
          still,
          // At AX5 a choice can span several screens. With the keyboard away a full swipe fits.
          scrollTo({ id: "question-dismiss" }, "UP", LARGEST_TEXT_SCROLL_MS),
          still,
        ]);
        expect(await read("choices-3824-largest", 10)).toEqual(sent);
        await steps("choices-3824-largest-draft", [see(draft)]);
      } finally {
        await reset(() => textSize("large"));
      }

      // Unfolded and folded again while answering, the draft and every choice stay.
      if (canUnfold) {
        await steps("choices-3824-refocus", [tap({ id: "composer-field" }), see(bar), still]);
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await waitForDuoLabels({ id: "composer-field" }, { id: "question-dismiss" });
            await shoot(`choices-3824-${posture}`);
          }
        } finally {
          await reset(() => duoPosture("folded"));
        }
        await steps("choices-3824-folded", [see(draft), still]);
        expect(await read("choices-3824-folded")).toEqual(sent);
      }

      await steps("choices-3824-send", [
        tap({ id: "composer-field" }),
        waitFor(bar),
        still,
        tap({ id: "send" }),
        waitFor({ id: "turn-user", text: said("Only the roses") }, 60_000),
        notSee({ id: "question-card" }),
      ]);
      expect(
        (await engineRequests(url, credential, key)).map(({ status, answer }) => ({
          status,
          answer,
        })),
      ).toEqual([{ status: "answered", answer: { text: "Only the roses" } }]);
    },
  );

  it(
    "on the engine: F-662: iPhone chat keeps one closed activity line per run and shows a waiting question",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Briar", "Thistle"]));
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
        homeRow({ id: `bot-${briar}` }),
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
      await picturedSteps("engine-activity-reclose", [
        tap(line),
        waitFor({ id: "action-line" }),
        capture("engine-activity-open"),
        tap(line),
        waitGone({ id: "action-line" }),
        see(line),
      ]);

      // The other bot's run waits on its question: the card shows, its activity closed.
      const bed = { id: "question-title", text: lit(ENGINE_BED) };
      await picturedSteps("engine-activity-question-answered", [
        navBack(),
        waitFor({ id: `bot-tasks-${briar}` }, 60_000),
        ...backToBots(),
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${thistle}` }),
        ...openBotTasks(thistle!),
        waitFor({ id: `task-${asking}` }, 60_000),
        tap({ id: `task-${asking}` }),
        waitFor({ id: "question-card" }, 120_000),
        scrollTo(bed, "DOWN"),
        notSee({ id: "action-line" }),
        capture("engine-activity-question"),

        // Answered, so its turn ends and leaves nothing open.
        ...scrollToChat({ id: "question-option-A" }, "DOWN"),
        tap({ id: "question-option-A" }),
        waitFor({ id: "question-quote", text: lit(`Answer to: ${ENGINE_BED}`) }, 60_000),
        waitGone({ id: "running" }, 120_000),
      ]);
    },
  );

  it(
    "#3742: on the engine: on iPhone, a bot's progress notes stay in the chat as messages, in order, with the answer last",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Wren"]));
      const [wren] = await engineBots(url, credential, ["Wren"], ENGINE_NARRATOR);
      const key = await engineTask(url, credential, wren!, "Talk me through it", "Narrated");
      const task = { id: `task-${key}` };
      const line = { id: "run-line", text: "Worked.* · 2 actions.*" };
      const said = [...ENGINE_NOTES, ENGINE_NARRATED];
      launch({ fresh: true, engine: true });
      await steps("engine-notes-closed", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${wren}` }),
        ...openBotTasks(wren!),
        waitFor(task, 60_000),
        tap(task),
        waitFor({ text: lit(ENGINE_NARRATED) }, 120_000),
        scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS),
        still,
        ...said.map((text) => see({ text: lit(text) })),
      ]);
      // Each note is a message of the bot's own, in the order it was said, and the answer comes last.
      const tops = async () => {
        const shown = await layout();
        expect(shown.get("turn-bot")).toHaveLength(said.length);
        const ys: number[] = [];
        for (const text of said) ys.push((await layout(text)).get(text)![0]!.y1);
        for (let i = 1; i < ys.length; i += 1) expect(ys[i - 1]!).toBeLessThan(ys[i]!);
      };
      await tops();
      await shoot("engine-notes-closed");
      // The run's line opens to its actions alone: the notes stay where they were said.
      await steps("engine-notes-open", [tap(line), waitFor({ id: "action-line" }), still]);
      await tops();
      await shoot("engine-notes-open");
    },
  );

  it(
    "on the engine: F-726: on iPhone, a bot asked for a new bot in another of its tasks makes none, and the failed card opens its main chat",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [otto] = await engineBots(url, credential, ["Otto"], ENGINE_MAKER);
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto"]));
      const key = await engineTask(
        url,
        credential,
        otto!,
        "Make me a bot for the flights",
        "Flights",
      );
      const reply = { text: lit(ENGINE_MAIN_ONLY) };
      const line = { id: "run-line" };
      const open = { id: "open-main-chat", text: lit("Open chat with Otto") };
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await picturedSteps("make-bot-main-chat-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor(reply, 120_000),
        scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS),
        tap(line),
        waitFor({ id: "action-line" }),
        tap({ id: "action-line" }),
        waitFor(open),
        capture("make-bot-main-chat", "dark"),
        tap(open),
        // Its main chat, where nothing has been said yet.
        waitFor(lit("Ask Otto anything, or to put work in a task."), 60_000),
        notSee({ id: "open-main-chat" }),
        notSee(reply),
      ]);
      await shoot("make-bot-main-chat-opened", "dark");
    },
  );

  it(
    "on the engine: memory on iPhone: About you shows what another bot saved and who saved it; add, edit, and forget by swipe with Undo change the items; Uses your profile off hides About you; Forget on a Remembered row removes it",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Fern", "Moss"]));
      onTestFinished(() => engineForgetInternship(url, credential));
      const [fern] = await engineBots(url, credential, ["Fern"], ENGINE_REMEMBERER);
      const [moss] = await engineBots(url, credential, ["Moss"]);
      // Fern's turn saves the news to the person's profile, which every bot that uses it gets.
      const key = await engineTask(
        url,
        credential,
        fern!,
        "I accepted an internship",
        "Career news",
      );
      await until("Fern's reply", async () => {
        const tasks = await engineTasks(url, credential, fern!, 2);
        return tasks.find((task) => task.key === key)?.status === "done" || null;
      });
      const saved = { text: `${lit(ENGINE_REMEMBERED)}, Fern in Career news · .+` };
      const added = "Prefers short replies";
      const edited = "Prefers short, plain replies";
      const hidden = lit("Moss doesn't use your profile, so About you isn't shown here.");
      const usesProfile = { id: "bot-uses-profile" };
      const openMemory: Step[] = [
        scrollTo({ id: "profile-memories" }, "DOWN", SETTINGS_SCROLL_MS),
        tap({ id: "profile-memories" }),
        waitFor({ id: "memory-list" }, 30_000),
      ];
      // Each posture of the open Duo shows the page too, with its first group.
      const pictures = async (name: string, label: RegExp) => {
        await shootPostures(name);
        if (!canUnfold || !duoTouchTool) return;
        try {
          for (const posture of ["upright", "wide"] as const) {
            await duoPosture(posture);
            await waitForDuoLabels(label);
          }
        } finally {
          await reset(() => duoPosture("folded"));
        }
      };
      launch({ fresh: true, engine: true });
      await steps("memory-groups", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${moss}` }),
        ...openBotTasks(moss!),
        waitFor({ id: `bot-tasks-${moss}` }, 20_000),
        tap({ id: "bot-name", text: "Moss" }),
        waitFor({ id: "bot-profile" }, 20_000),
        // The switch is under the row.
        scrollTo({ ...usesProfile, checked: true }, "DOWN", SETTINGS_SCROLL_MS),
        see({ id: "profile-memories", text: "What Moss remembers, 1 memory" }),
        ...openMemory.slice(1),
        see("About you"),
        see("Shared with every bot that uses your profile."),
        see(saved),
        see("Moss remembers"),
        see("Clawtrate gives these only to Moss, except the ones you share."),
        see("Nothing saved yet."),
      ]);
      await pictures("memory-groups", /^About you$/);
      await steps("memory-add", [
        tap({ id: "memory-add-bot" }),
        waitFor({ id: "memory-text" }),
        { inputText: added },
        tap({ id: "memory-save" }),
        waitFor({ text: `${lit(added)}, You · .+` }, 30_000),
        notSee("Nothing saved yet."),
      ]);
      await steps("memory-edit", [
        tap({ text: `${lit(added)}, You · .+` }),
        waitFor({ id: "memory-text" }),
        { eraseText: 40 },
        { inputText: edited },
        tap({ id: "memory-save" }),
        waitFor({ text: `${lit(edited)}, You · .+` }, 30_000),
        notSee({ text: `${lit(added)}, .+` }),
      ]);
      // Halfway across the row: a swipe to the screen's edge forgets at once on a narrow row, and
      // the check is that Forget shows.
      const editedRow = new RegExp(`^${lit(edited)}, You · `);
      const swipeEdited = async (): Promise<Step> => {
        const [row] = (await layout(editedRow)).get(String(editedRow)) ?? [];
        if (!row) throw new Error("The edited item isn't on screen.");
        const y = Math.round((row.y1 + row.y2) / 2);
        return {
          swipe: {
            start: `${Math.round(row.x2 - 16)},${y}`,
            end: `${Math.round((row.x1 + row.x2) / 2)},${y}`,
            duration: 400,
          },
        };
      };
      // Undo puts a forgotten item back, as the person's.
      await steps("memory-forget-undo", [
        await swipeEdited(),
        tap("Forget"),
        waitFor({ text: `Forgot “${lit(edited)}”` }, 30_000),
        notSee({ text: `${lit(edited)}, .+` }),
        tap({ id: "memory-undo" }),
        waitFor({ text: `${lit(edited)}, You · .+` }, 30_000),
        notSee({ text: `Forgot “${lit(edited)}”` }),
      ]);
      await steps("memory-forget", [
        await swipeEdited(),
        tap("Forget"),
        waitGone({ text: `${lit(edited)}, .+` }, 30_000),
        see("Nothing saved yet."),
        see(saved),
      ]);
      // Off, Moss no longer gets the profile: About you leaves its page, with a line saying why.
      // The switch is tapped where it is once scrolled to, so each tap is a step of its own.
      const toSwitch: Step[] = [
        navBack(),
        waitFor({ id: "bot-profile" }, 20_000),
        // Centred, so the folded Duo's short screen doesn't leave it at the edge, out of reach.
        {
          scrollUntilVisible: {
            element: usesProfile,
            direction: "DOWN",
            timeout: SETTINGS_SCROLL_MS,
            centerElement: true,
          },
        },
        still,
      ];
      await steps("memory-profile-to-switch", toSwitch);
      await shoot("memory-profile-switch");
      const profile = async () => (await engineBotSettings(url, credential, moss!)).usesProfile;
      const recordSwitch = async (name: string) => {
        // Read only this switch and its explanation before the fixture removes the bot.
        const engineValue = await profile().catch(() => null);
        let checked: string | null = null;
        let value: string | null = null;
        let line: string | null = null;
        try {
          const raw = await screenText(AbortSignal.timeout(60_000));
          type Element = { attributes?: Record<string, string>; children?: Element[] };
          const visit = (node: Element) => {
            const a = node.attributes ?? {};
            if (a["resource-id"] === usesProfile.id) {
              checked = a.checked ?? null;
              value = a.value ?? null;
            }
            if (a["resource-id"] === usesProfile.id + "-line")
              line = a.accessibilityText ?? a.text ?? null;
            for (const child of node.children ?? []) visit(child);
          };
          visit(JSON.parse(raw.slice(raw.indexOf("{"))) as Element);
        } catch {
          // A failed hierarchy read must still leave the picture and the engine's answer.
        }
        const state = { engine: engineValue ?? null, checked, value, line };
        const saved = saveScreen(name, JSON.stringify(state));
        console.log(name, JSON.stringify({ ...state, ...saved }));
      };
      const changeProfile = async (on: boolean) => {
        const name = on ? "memory-profile-on" : "memory-profile-off";
        try {
          // The flow's first tap, which on a hosted runner has at times changed nothing. A press
          // the switch took shows at once, so it is made again only when none showed.
          await steps(
            name + "-tap",
            tapUntilShown(
              await switchPoint(usesProfile.id),
              { ...usesProfile, checked: on },
              on ? "Turn on Uses your profile" : "Turn off Uses your profile",
            ),
          );
          // Check the saved choice first so a press the switch showed but never sent and a stale
          // switch fail separately.
          await until(
            "the engine keeps Uses your profile " + (on ? "on" : "off"),
            async () => (await profile()) === on,
            30_000,
          );
          await steps(name + "-switch", [
            waitFor({ ...usesProfile, checked: on, enabled: true }, 30_000),
            see({ id: usesProfile.id + "-line", text: lit(usesProfileLine("Moss", on)) }),
          ]);
        } catch (error) {
          await recordSwitch(name);
          throw error;
        }
      };
      await changeProfile(false);
      await steps("memory-profile-off", [
        ...openMemory,
        see(hidden),
        notSee("About you"),
        notSee(saved),
      ]);
      await pictures("memory-profile-off", new RegExp(`^${hidden}$`));
      await steps("memory-profile-to-switch-again", toSwitch);
      await changeProfile(true);
      await steps("memory-profile-on", [...openMemory, see(saved), notSee(hidden)]);
      // Fern's card says what it remembered; Forget removes it, and the card says so.
      const remembered = {
        id: "action-line",
        text: `Remembered “${lit(ENGINE_REMEMBERED)}”.*`,
      };
      launch({ engine: true });
      await steps("memory-forget-row", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${fern}` }),
        ...openBotTasks(fern!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor(lit(ENGINE_KEPT), 120_000),
        scrollTo({ id: "run-line" }, "UP", TRANSCRIPT_SCROLL_MS),
        tap({ id: "run-line" }),
        waitFor(remembered),
        tap(remembered),
        waitFor({ id: "forget-memory", text: "Forget" }, 30_000),
      ]);
      await pictures("memory-remembered-row", /^Forget$/);
      await steps("memory-forgot-row", [
        tap({ id: "forget-memory" }),
        waitFor({ id: "action-line", text: `Forgot “${lit(ENGINE_REMEMBERED)}”.*` }, 30_000),
        notSee({ id: "forget-memory" }),
      ]);
      await shootPostures("memory-forgot-row");
      // Moss's page no longer has it.
      launch({ engine: true });
      await steps("memory-forgot-gone", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${moss}` }),
        ...openBotTasks(moss!),
        tap({ id: "bot-name", text: "Moss" }),
        waitFor({ id: "bot-profile" }, 20_000),
        ...openMemory,
        see("About you"),
        notSee(saved),
      ]);
    },
  );

  it(
    "on the engine: #3563: on iPhone, a bot's Forgot row offers Undo, which puts the item back from its archive",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [otto] = await engineBots(url, credential, ["Otto"], ENGINE_FORGETTER);
      onTestFinished(() => engineRemoveBots(url, credential, ["Otto"]));
      // A new bot starts with an empty MEMORY.md; `forget` looks in USER.md after it.
      await engineFile(url, credential, otto!, "USER.md", `- ${ENGINE_FORGOTTEN}\n`);
      const key = await engineTask(url, credential, otto!, "I switched to black coffee.", "Coffee");
      const reply = { text: lit(ENGINE_LET_GO) };
      const line = { id: "run-line" };
      const undo = { id: "undo-forget" };
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await steps("forgot-row", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${otto}` }),
        ...openBotTasks(otto!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor(reply, 120_000),
        scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS),
        tap(line),
        waitFor({ id: "action-line" }),
        tap({ id: "action-line" }),
        waitFor(undo),
      ]);
      expect(await engineMemory(url, credential, otto!)).toEqual([]);
      await shootPostures("forgot-row-undo");
      await steps("forgot-row-undone", [
        tap(undo),
        waitFor({ id: "undo-forget-said", text: lit("Put back.") }, 30_000),
      ]);
      expect(await engineMemory(url, credential, otto!)).toEqual([ENGINE_FORGOTTEN]);
      await shoot("forgot-row-put-back", "dark");
    },
  );

  it(
    "on the engine: #4531: on iPhone a brief can be cancelled, turned on and changed once, even after another device edits it",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      const [bot] = await engineBots(url, credential, ["Maple"], ENGINE_PROPOSER);
      onTestFinished(() => engineRemoveBots(url, credential, ["Maple"]));
      const key = await engineTask(url, credential, bot!, "Brief me every weekday at 8", "Morning");
      const edit = { id: "proposal-edit" };
      const confirm = { id: "proposal-confirm" };
      const friday = { id: "proposal-day-5" };
      const read = () => engineBotRoutines(url, credential, bot!);
      launch({ fresh: true, engine: true });
      await steps("brief-cancel", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bot}` }),
        ...openBotTasks(bot!),
        waitFor({ id: `task-${key}` }),
        tap({ id: `task-${key}` }),
        waitFor(confirm, 120_000),
        see({ id: "proposal-reads", text: ".*your bots' work.*" }),
        tap({ id: "proposal-cancel" }),
        waitFor({ id: "proposal-cancelled" }),
        notSee(confirm),
      ]);
      expect(await read()).toHaveLength(0);
      await engineSend(url, credential, key, "Offer the same brief again");
      await steps("brief-review", [
        waitFor(confirm, 120_000),
        scrollTo(edit, "UP"),
        tap(edit),
        scrollTo(friday, "UP"),
        tap(friday),
        scrollTo({ id: "proposal-phone" }, "DOWN"),
        tap({ id: "proposal-phone" }),
        scrollTo(confirm, "DOWN"),
      ]);
      await shoot("brief-review");
      await steps("brief-on", [
        tap(confirm),
        waitFor({
          text: ".*Turned on for Monday, Tuesday, Wednesday and Thursday at 8:00.*New York.*",
        }),
        notSee(confirm),
      ]);
      const made = await read();
      expect(made).toMatchObject([
        {
          purpose: "brief",
          taskId: key,
          schedule: { expression: "0 8 * * 1,2,3,4", timeZone: "America/New_York" },
          deliver: { chat: true, phone: false },
        },
      ]);
      const id = made[0]!.id;
      await engineSend(url, credential, key, "Make the brief 8:30");
      await steps("brief-edit", [
        waitFor({ ...confirm, text: "Save change" }, 120_000),
        scrollTo(edit, "UP"),
        tap(edit),
        scrollTo(friday, "UP"),
        tap(friday),
      ]);
      await engineCommand(url, credential, "checkin.update", {
        checkInId: id,
        reads: [{ kind: "tasks" }],
      });
      await steps("brief-retry", [
        scrollTo({ text: "Start over" }, "DOWN"),
        tap("Start over"),
        scrollTo({ id: "proposal-reads", text: "Reads · Tasks that need you." }, "UP"),
        scrollTo(confirm, "DOWN"),
        tap(confirm),
        waitFor({ text: ".*Changed to weekdays at 8:30.*New York.*" }),
        notSee(confirm),
      ]);
      await shoot("brief-changed");
      expect(await read()).toMatchObject([
        {
          id,
          reads: [{ kind: "tasks" }],
          schedule: { expression: "30 8 * * 1-5" },
          deliver: { chat: true, phone: false },
        },
      ]);
    },
  );

  it(
    "on the engine: #3736: on iPhone, a memory a bot corrected leaves a receipt with what it was and is and who gets it, and Undo puts the old one back",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      const [wren] = await engineBots(url, credential, ["Wren"], ENGINE_CORRECTOR);
      onTestFinished(() => engineRemoveBots(url, credential, ["Wren"]));
      await engineFile(url, credential, wren!, "MEMORY.md", `- ${ENGINE_WAS}\n`);
      const key = await engineTask(url, credential, wren!, "It's at five now, not noon.", "Club");
      const receipt = { id: "memory-receipt" };
      const line = { id: "memory-receipt-line" };
      const undo = { id: "memory-receipt-undo" };
      const shots = await shoot();
      if (shots) simctlOnce(["ui", env.device, "appearance", "dark"]);
      onTestFinished(() => {
        if (shots) simctlOnce(["ui", env.device, "appearance", "light"]);
      });
      launch({ fresh: true, engine: true });
      await steps("memory-receipt", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${wren}` }),
        ...openBotTasks(wren!),
        waitFor({ id: `task-${key}` }, 60_000),
        tap({ id: `task-${key}` }),
        waitFor({ text: lit(ENGINE_CORRECTED) }, 120_000),
        scrollTo(receipt, "DOWN", TRANSCRIPT_SCROLL_MS),
        see("Wren updated what it remembers."),
        // Then who saved it, where the engine records that.
        see({ text: `Before: ${lit(ENGINE_WAS)}(, .+ saved this today\\.)?` }),
        see({ text: `Now: ${lit(ENGINE_NOW)}` }),
        see({ ...line, text: "Only Wren gets this, from its next run." }),
        see(undo),
      ]);
      expect(await engineMemory(url, credential, wren!)).toEqual([ENGINE_NOW]);
      await shootPostures("memory-receipt");
      await steps("memory-receipt-undone", [
        tap(undo),
        waitFor({ ...line, text: lit("Undone. It's back to what it was.") }, 30_000),
        notSee(undo),
      ]);
      expect(await engineMemory(url, credential, wren!)).toEqual([ENGINE_WAS]);
      await shoot("memory-receipt-undone", "dark");
    },
  );

  it(
    "on the engine: F-091 F-093 F-293 F-429 F-430 F-431: on iPhone, an action is a card the column's width that opens where it was tapped to its readable view, with Raw a tab further, stays open after leaving the task and coming back, and touch and hold copies exactly the result it shows",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Yarrow"]));
      const [yarrow] = await engineBots(url, credential, ["Yarrow"], ENGINE_LOOKER);
      const key = await engineTask(
        url,
        credential,
        yarrow!,
        "Read your instructions",
        "Instructions",
      );
      // #5922: the chat never saw this run in progress. High belongs only to the task now.
      await until(
        "Yarrow's first reply",
        async () => (await engineTaskPlace(url, credential, yarrow!, key)).status === "done",
        120_000,
      );
      await engineTaskEffort(url, credential, key, "high");
      // The accessible name gives the whole path outside the bot's folder.
      const command = `cat ${ENGINE_FOLDER}/AGENTS.md`;
      const read = `.*${lit(command)}.*`;
      const readLine = async () =>
        (await layout()).get("action-line")?.find((box) => box.text.includes(command));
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
        homeRow({ id: `bot-${yarrow}` }),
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
        see({ id: "action-line", text: read }),
        notSee({ id: "action-readable" }),
        // F-090: the agent reported no model either, so the open run has no record.
        notSee({ id: "run-record" }),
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
      await picturedSteps("engine-action-copied", [
        { longPressOn: { id: "action-line", text: read } },
        waitFor("Copy result", 10_000),
        see("Copy command"),
        capture("engine-action-hold"),
        tap("Copy result"),
        waitGone("Copy result", 10_000),
        see({ id: "transcript" }),
      ]);
      expect(pasteboard()).toBe(ENGINE_INSTRUCTIONS);

      // F-293: a tap opens it in place, and the line stays where it was tapped.
      await steps("engine-action-open", [tap({ id: "action-line", text: read })]);
      const open = (await readLine())!;
      expect(Math.abs(open.y1 - closed.y1)).toBeLessThanOrEqual(1);
      await picturedSteps("engine-action-kept", [
        scrollTo({ id: "action-result" }, "DOWN"),
        see({ id: "action-readable" }),
        capture("engine-action-open"),

        // F-093: Raw, the call and its result as the engine keeps them.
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
        capture("engine-action-raw"),

        // F-429: leaving the task and coming back, it is still open, on Raw.
        navBack(),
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
      await picturedSteps("engine-run-copied", [
        ...scrollToChat({ id: "run-line", text: ".*actions?.*" }, "UP", TRANSCRIPT_SCROLL_MS),
        { longPressOn: { id: "run-line", text: ".*actions?.*" } },
        waitFor("Copy run id", 10_000),
        capture("engine-run-hold"),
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Fennel"]));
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
      // F-423: Raw is the reasoning step as the engine's record keeps it, its kind and title.
      const raw = {
        id: "action-raw-block-text",
        text: lit(JSON.stringify({ kind: "thinking", title: "Thinking" }, null, 2)),
      };
      const task = { id: `task-${key}` };
      launch({ fresh: true, engine: true });
      await steps("engine-thought-reply", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${fennel}` }),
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
      await picturedSteps("engine-thought-return", [
        tap({ id: "thought-raw-toggle" }),
        ...scrollToChat(raw, "DOWN", TRANSCRIPT_SCROLL_MS),
        capture("engine-thought-raw"),

        // Scrolled away and back, its Raw is still open.
        scrollTo({ id: "transcript-start" }, "UP", TRANSCRIPT_SCROLL_MS),
        ...scrollToChat(raw, "DOWN", TRANSCRIPT_SCROLL_MS),

        // Another task, then this one again: the thought is still open, on Raw.
        navBack(),
        waitFor({ id: `bot-tasks-${fennel}` }, 20_000),
        tap({ id: `task-${other}` }),
        waitFor({ id: "turn-bot" }, 60_000),
        notSee(body),
        navBack(),
        waitFor(task),
        tap(task),
        ...scrollToChat(body, "UP", TRANSCRIPT_SCROLL_MS),
        ...scrollToChat(raw, "DOWN", TRANSCRIPT_SCROLL_MS),
      ]);
    },
  );

  it(
    "#1755: on the engine: on iPhone, a thought's Raw opens below its toggle and closes with the toggle where it was",
    { tags: ["engine"] },
    async () => {
      const engine = env.engine;
      if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
      const { url, credential } = engine;
      onTestFinished(() => engineRemoveBots(url, credential, ["Chervil"]));
      const [chervil] = await engineBots(url, credential, ["Chervil"], ENGINE_THINKER);
      const key = await engineTask(url, credential, chervil!, "When do they go in?", "Raw check");
      const line = { id: "thought-line", text: "Thought.*" };
      const toggle = { id: "thought-raw-toggle" };
      const task = { id: `task-${key}` };
      /** The toggle, the Raw, and the part of the chat that shows between the header and the composer. */
      const read = async () => {
        const at = await layout();
        const view = at.get("transcript")![0]!;
        return {
          top: view.y1,
          bottom: Math.min(view.y2, at.get("composer")?.[0]?.y1 ?? view.y2),
          // Maestro leaves out what is off the screen.
          toggle: at.get("thought-raw-toggle")?.[0],
          raw: at.get("action-raw")?.[0],
        };
      };
      launch({ fresh: true, engine: true });
      try {
        // As a person sees it: the chat opens at its end, and the thought opens where it was tapped.
        textSize("accessibility-extra-extra-extra-large");
        await steps("raw-in-place-chat", [
          waitFor({ id: "home" }, 120_000),
          homeRow({ id: `bot-${chervil}` }),
          ...openBotTasks(chervil!),
          waitFor(task, 60_000),
          tap(task),
          waitFor({ text: lit(ENGINE_THOUGHT_REPLY) }, 120_000),
          scrollTo(line, "UP", TRANSCRIPT_SCROLL_MS),
          still,
          tap(line),
          waitFor(toggle),
          still,
          // The thought opens down over the composer: a slow drag brings its toggle up, at the end.
          { swipe: { start: "50%,70%", end: "50%,40%", duration: 1_500 } },
          still,
        ]);
        for (const size of ["ax5", "default"] as const) {
          if (size === "default") {
            textSize("large");
            await steps("raw-in-place-default", [still, scrollTo(toggle, "DOWN"), still]);
          }
          const closed = await read();
          expect(closed.toggle, "the Raw toggle on screen").toBeDefined();
          const { y1, y2 } = closed.toggle!;
          expect(y1, "toggle below the header").toBeGreaterThanOrEqual(closed.top);
          expect(y2, "toggle above the composer").toBeLessThanOrEqual(closed.bottom);
          await shoot(`raw-in-place-closed-${size}`);
          await steps(`raw-in-place-open-${size}`, [tap(toggle)]);
          // Read from the engine, after a loading line: the Raw itself is named for what was sent.
          await waitForLayout(
            `raw-in-place-raw-${size}`,
            (at) => at.get("action-raw")?.find((each) => each.text.startsWith("What ")),
            { ms: 30_000 },
          );
          await steps(`raw-in-place-raw-${size}`, [still]);
          const open = await read();
          await shoot(`raw-in-place-open-${size}`);
          // The toggle stays under the finger, and the Raw starts below it, on screen.
          expect(open.toggle?.y1, "the toggle where it was").toBe(y1);
          expect(open.raw!.y1).toBeGreaterThanOrEqual(y2);
          expect(open.raw!.y1 + 20, "the Raw's first line on screen").toBeLessThanOrEqual(
            open.bottom,
          );
          await steps(`raw-in-place-shut-${size}`, [
            tap(toggle),
            waitGone({ id: "action-raw" }, 10_000),
            still,
          ]);
          const shut = await read();
          await shoot(`raw-in-place-shut-${size}`);
          expect(shut.toggle?.y1, "the toggle where it was").toBe(y1);
        }
      } finally {
        await reset(() => textSize("large"));
      }
    },
  );

  // A long streaming reply opens at the end. Its first paragraph is off screen until we
  // scroll back after the turn finishes. Only the last paragraph is marked as streaming.
  const heldTail = lit(HELD_LONG.split("\n\n").at(-1)!);

  /** A bot of `name` on the check's engine whose turns hold their replies, and a way to let them go on. */
  const holdingBot = async (name: string, job = ENGINE_HOLDER) => {
    const engine = env.engine;
    if (!engine) throw new Error("This check runs on the engine pnpm mobile:check starts.");
    const { url, credential } = engine;
    onTestFinished(() => engineRemoveBots(url, credential, [name]));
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
        homeRow({ ...row, text: "Rook, working, .*" }),
        see({ id: "state-working", childOf: row }),
        see({ id: "avatar-working", childOf: row }),
        // Under Recent a working bot's time reads as Recent's working task does (#2807).
        see({ id: `bot-time-${bot}`, text: "Working" }),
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
        ...loadOrTryAgain(heldTail),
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
        scrollTo({ text: `${lit(HELD_FIRST)}.*` }, "UP", 60_000),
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
        homeRow({ ...row, text: "Rook, working, .*" }),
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
        navBack(),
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
      launch({ fresh: true, engine: true });
      await steps("status-line", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bot}`, text: "Nell, working, .*" }),
        ...openBotTasks(bot),
        waitFor(taskRow, 30_000),
        tap(taskRow),
        scrollTo({ id: "running" }, "DOWN", 180_000),
        waitFor({ id: "streaming-reply", text: heldTail }, 90_000),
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
        scrollTo({ text: `${lit(HELD_FIRST)}.*` }, "UP", 60_000),
        navBack(),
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
      onTestFinished(() => engineRemoveBots(url, credential, ["Teal"]));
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
      await picturedSteps("engine-late-question-stays-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${teal}` }),
        ...openBotTasks(teal!),
        waitFor({ ...task, text: lit("Route question, needs you") + ROW_TIME }, 120_000),
        capture("engine-late-question-waiting-task"),
        tap(task),
        waitFor(card, 120_000),
        ...scrollToChat(title, "UP", TRANSCRIPT_SCROLL_MS),
        see(option),
        see({ id: "question-own" }),
        notSee({ id: "question-folded" }),
      ]);
      await shootPostures("engine-late-question-open");

      // The answer goes as a message of its own, under the question, which the bot's next turn
      // answers.
      const answered = { id: "question-quote", text: lit(`Answer to: ${ENGINE_ROUTE}`) };
      await steps("engine-late-question-answer", [
        toEnd,
        ...scrollToChat(option, "UP", TRANSCRIPT_SCROLL_MS),
        tap(option),
        waitFor(answered, 120_000),
        waitFor({ id: "turn-user", text: said("Lake loop") }, 120_000),
        notSee(card),
        toEnd,
        waitFor({ text: lit(engineLateReply("Lake loop")) }, 120_000),
      ]);
      // The answer's message reads as the answer alone; it names its question apart.
      expect((await engineSent(url, credential, key)).map((sent) => sent.text)).toEqual([
        "Plan Saturday",
        "Lake loop",
      ]);
      await picturedSteps("engine-late-question-answered-task", [
        ...scrollToChat(answered, "UP", TRANSCRIPT_SCROLL_MS),
        capture("engine-late-question-answered"),
        navBack("Tasks"),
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
        homeRow({ id: `bot-${bot}` }),
        ...openBotTasks(bot),
        waitFor(trail.row),
        tap(trail.row),
        waitFor({ id: "composer-field" }),
      ]);
      // Each reply waits part-written until the check lets it go on.
      await steps("parallel-send-trail", send(trail.message));
      await until("the first run before sending in the other task", () => working(trail.key));
      await steps("parallel-send-picnic", [
        navBack("Tasks"),
        waitFor(picnic.row),
        tap(picnic.row),
        waitFor({ id: "composer-field" }),
        ...send(picnic.message),
      ]);
      await until("both tasks to run on the engine", both);
      const since = Date.now();
      await steps("parallel-working", [
        navBack("Tasks"),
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
        await steps("parallel-back", [navBack("Tasks"), waitFor(task.row)]);
      }
    },
  );

  it(
    "on the engine: F-061 F-096 F-281 F-282: on iPhone, paired with write, during a run whose turn takes no message the mode word reads After; the message waits as Sends when it's done with Edit and Cancel and no Tell it now, Cancel takes it away, and Start as new task from the mode word's sheet starts one under the same bot while this chat stays open",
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
        homeRow({ id: `bot-${bot}` }),
        ...openBotTasks(bot),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        waitFor({ id: `task-${lit(key)}` }, 60_000),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "composer-field" }, 120_000),
      ]);
      // The reply waits part-written while choosing Queue, cancelling it and starting the new task.
      await picturedSteps("modes-cancel", [
        typeInto("composer-field", asked),
        tap({ id: "send" }),
        waitFor({ id: "stop", text: "Stop Clove" }, 120_000),
        typeInto("composer-field", queued),
        // This engine's turns take no message, so the engine queues it.
        waitFor({ id: "mode-word", text: "How to send: After" }, 10_000),
        tap({ id: "send" }),
        // The row reads as one element, its state after its words.
        waitFor({ id: "outgoing-waiting", text: `${lit(queued)}, Sends when it's done` }, 30_000),
        see({ id: "outgoing-takeBackMessage", text: "Edit" }),
        see({ id: "outgoing-cancelQueued", text: "Cancel" }),
        // The engine refuses Tell it now next to a turn that takes no message.
        notSee({ id: "outgoing-sendQueuedNow" }),
        capture("modes-queued"),

        // Cancel takes it away, and the run goes on.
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
        navBack("Tasks"),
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
        homeRow({ id: `bot-${bot}` }),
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
      await picturedSteps("engine-composer-send", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bot}` }),
        ...openBotTasks(bot),
        waitFor(taskRow, 60_000),
        tap(taskRow),
        waitFor({ id: "task-line", text: "Composer check" }, 60_000),
        waitFor({ id: "composer-field" }, 60_000),
        notSee({ id: "send" }),
        capture("engine-composer-empty"),

        // Sent: it shows at once, then once as the engine holds it, and the bot answers.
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
        navBack(),
        waitFor({ id: `bot-tasks-${bot}` }, 20_000),
        waitFor(otherRow, 60_000),
        tap(otherRow),
        waitFor({ id: "task-line", text: "Seedling order" }, 60_000),
        waitFor({ id: "composer-field" }, 60_000),
        notSee({ id: "composer-field", text: lit(draft) }),
        navBack(),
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
        homeRow({ id: `bot-${bot}` }),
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
    "#1680: on the engine: on iPhone, a run that has sent nothing for two minutes says how long after its line's phrase, in the desktop's words, seen and heard, and no more once something new comes",
    { tags: ["engine"] },
    async () => {
      const { bot, task, goOn } = await holdingBot("Mugwort", ENGINE_BRIEF);
      const key = await task("Think it over", "Quiet run");
      launch({ fresh: true, engine: true });
      await steps("quiet-open", [
        waitFor({ id: "home" }, 120_000),
        homeRow({ id: `bot-${bot}` }),
        ...openBotTasks(bot),
        waitFor({ id: `task-${lit(key)}` }),
        tap({ id: `task-${lit(key)}` }),
        waitFor({ id: "running-text", text: "Writing" }, 90_000),
      ]);
      // The held reply sends nothing more until it is told to go on. The count starts as the chat
      // sees the run.
      const quiet = (minutes: string) => `Writing · nothing new for ${minutes} min`;
      await steps("quiet-said", [
        waitFor({ id: "running-text", text: quiet("2") }, 180_000),
        see({ id: "running", text: `Mugwort, thinking: ${quiet("[23]")}\\.` }),
      ]);
      const form = isDuo ? "folded" : "iphone";
      await shoot(`quiet-line-${form}`);
      if (await shoot())
        try {
          textSize("accessibility-extra-extra-extra-large");
          await steps("quiet-said-largest", [
            still,
            see({ id: "running-text", text: quiet("\\d+") }),
          ]);
          await shoot(`quiet-line-${form}-largest`, "light");
        } finally {
          await reset(() => textSize("large"));
        }
      // The reply goes on: the words go at once.
      await goOn(key);
      await steps("quiet-cleared", [
        waitFor({ text: `${lit(HELD_GROWN)}.*` }, 60_000),
        see({ id: "running-text", text: "Writing" }),
      ]);
      await goOn(key);
      await steps("quiet-ended", [waitGone({ id: "running" }, 60_000)]);
    },
  );

  it(
    "on the engine: F-715: on iPhone, touching and holding a task pins and unpins it, pinned tasks come first with a pin, and a pin from another device shows live",
    { tags: ["engine"] },
    async () => {
      const { url, credential } = ownEngine();
      onTestFinished(() => engineRemoveBots(url, credential, ["Burdock"]));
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
          homeRow({ id: `bot-${burdock}` }),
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
        await picturedSteps("engine-task-pin-pinned", [
          { longPressOn: olderRow },
          waitFor("Pin", 10_000),
          see("Rename"),
          capture("engine-task-pin-menu", "dark"),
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
        await reset(() => simctlOnce(["ui", env.device, "appearance", "light"]));
      }
    },
  );
});

/**
 * The setup code's timing for one join, as one line: the size, and when the check's proxy took the
 * first new WebSocket upgrade, in ms from the code's expiry (negative before it). It says when the
 * proxy accepted the socket, not when the engine looked at the code.
 */
function joinTiming(size: string, openedAt: number | undefined, expiresAt: number): string {
  return openedAt !== undefined
    ? `Join timing (${size}): first new WebSocket upgrade at ${openedAt - expiresAt} ms from the code's expiry.`
    : `Join timing (${size}): No new WebSocket upgrade observed.`;
}
