// What a live conversation shows, derived from the engine's state and nothing
// else. Every function here is pure: the engine owns the runs, the outbox and
// the cards, and the interface only decides how they read
// (docs/design/conversation.md, sections 4, 5, 15, 16 and 17).

import {
  APP_UNPUBLISHED,
  widgetCall,
  engineRowTitle,
  newTaskMade,
  neverRan,
  neverStarted,
  notRunCause,
  notRunRetryKey,
  notRunRetryRecorded,
  personRowFrom,
  replyAwaited,
  rowAt,
  repeatedNotRun,
  retryPlan,
  type NotRunCause,
  type RetryPlan,
  type TranscriptItem,
  actionWords,
  callFromStep,
  insideWords,
  onlyOthers,
  runWaits,
  takesAnswer,
  waitsForAnother,
  kindOf,
  kindPhrase,
  lineOf,
  phraseCall,
  readingContextOf,
  CREATE_TASK_TOOL,
  START_TASK_TOOL,
  type ActionCall,
  type Bot,
  type ConnectionState,
  type ReadingContext,
  activeRun,
  canGoQuiet,
  cutRow,
  endingPlace,
  stopNoteSaysCut,
  isActive,
  isTerminal,
  nothingNewWords,
  runningRunId,
  folderWords,
  questionPending,
  saidErrorRows,
  ATTEMPT_FAILURE_WORDS,
  reasonFromWords,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Step,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import type { FolderWords, HandoffStop, RecoveryReason } from "@clawtrate/core";
import { RUNS_ON_WORDS } from "./bots/runs-on-words.ts";
import { availableScreen, machineName, sentence, sessionMac, waitingForMac } from "./format.ts";
import { refusalWords } from "./refusal-words.ts";

/** The state avatar's states (section 4). */
export type AvatarState =
  | "idle"
  | "thinking"
  | "working"
  | "waiting"
  | "blocked"
  | "done"
  | "failed"
  | "stopped";

/** The task's run that is running, waiting or stopping. */
export function currentRun(transcript: Transcript | undefined): Run | undefined {
  return transcript ? activeRun(transcript) : undefined;
}

export { folderWords, questionPending };
export type { FolderWords };

export { refusalWords };

const folderMessage = (message: string | null | undefined) => message && refusalWords(message);

/** A folder can be back while the engine still has to leave it alone. */
export function folderNotice(words: FolderWords, error: string | null) {
  const title = "The folder is back.";
  const reason = "Clawtrate couldn't check its skill links yet.";
  return folderMessage(error) === `${title} ${reason}`
    ? { title, reason, error: null }
    : { ...words, error };
}

/** A refusal the bot's one missing-folder card already explains. */
export function folderExplains(words: FolderWords | undefined, message: string | null | undefined) {
  return words !== undefined && folderMessage(message) === `${words.title} ${words.reason}`;
}

/**
 * The status line while the gateway retries the model request by itself (F-082). Only a rate
 * limit is called one, and only the engine's `connection`, a request with no answer, a connection's
 * problem; any other reason is not put into words it did not give: the retry is said plainly, with
 * its attempt.
 */
export function retryPhrase(retry: NonNullable<Run["retry"]>): string {
  const attempt = `Retrying, attempt ${retry.attempt} of ${retry.of}`;
  if (retry.reason === "connection") return `Connection problem. ${attempt}`;
  return retry.reason === "rate_limit" ? `Rate limited. ${attempt}` : attempt;
}

/**
 * The call whose running words the status line says: the latest to start
 * while it runs, then the earliest still running (7.8), by the engine's
 * reading of each call. While none runs and no reply is being written, the last one still says its
 * words for a moment if it ended at once (`quick`, `useQuickSteps`).
 */
export function phraseCallOf(
  run: Run,
  ctx: ReadingContext = {},
  quick?: ReadonlySet<string>,
): ActionCall | null {
  const calls = run.steps
    .filter((step) => step.kind === "tool" && step.toolCallId)
    .map((step) => callFromStep(step, run));
  const last = calls.at(-1);
  const still = last && quick?.has(last.id) && !writes(run) ? asRunning(last) : null;
  return phraseCall(calls, ctx) ?? still;
}

/** `call` as it was while it ran, for its words and its state mark alone. */
export const asRunning = (call: ActionCall): ActionCall => ({
  ...call,
  status: "running",
  isError: false,
  text: null,
  details: null,
  endedAt: null,
});

/** While reply text arrives and the reply waits behind its dots, the bot is writing (#3080). */
const writes = (run: Run) => run.text.trim() !== "" && !run.textComplete;

/**
 * Which of the engine's own tools a call is, as the engine's record says its handler took it
 * (`ActionCall.engineTool`), and nothing else: never by the tool's name, nor by words in a message,
 * a command or a result. Another server's tool of the same name and an imported row are none. The
 * one place the call's identity is read, so the tool row's mark follows it alone.
 */
export function engineToolOf(call: ActionCall): string | null {
  return call.engineTool ?? null;
}

type ToolWords = [action: string, running: string, done: string];
const TOOL_WORDS = new Map<string, ToolWords>([
  ["rename_bot", ["rename the bot", "Renaming the bot", "Renamed the bot"]],
  [
    "set_bot_picture",
    ["change the bot's picture", "Changing the bot's picture", "Changed the bot's picture"],
  ],
  ["send_file", ["send a file", "Sending a file", "Sent a file"]],
  ["preview_page", ["preview a page", "Previewing a page", "Previewed a page"]],
  ["render_page", ["render an HTML page", "Rendering an HTML page", "Rendered an HTML page"]],
  ["ask_question", ["ask a question", "Asking a question", "Asked a question"]],
  ["start_task", ["start a task", "Starting a task", "Started a task"]],
  ["message_bot", ["message a bot", "Messaging a bot", "Messaged a bot"]],
  ["read_task", ["read a task", "Reading a task", "Read a task"]],
  ["list_tasks", ["list tasks", "Listing tasks", "Listed tasks"]],
  ["message_task", ["message a task", "Messaging a task", "Messaged a task"]],
  ["schedule_check_in", ["schedule a routine", "Scheduling a routine", "Scheduled a routine"]],
  ["list_routines", ["list routines", "Listing routines", "Listed routines"]],
  ["pause_routine", ["pause a routine", "Pausing a routine", "Paused a routine"]],
  ["resume_routine", ["resume a routine", "Resuming a routine", "Resumed a routine"]],
  [
    "change_routine_schedule",
    ["change when a routine runs", "Changing when a routine runs", "Changed when a routine runs"],
  ],
  [
    "change_routine_message",
    ["change a routine's message", "Changing a routine's message", "Changed a routine's message"],
  ],
  ["remove_routine", ["remove a routine", "Removing a routine", "Removed a routine"]],
  ["widget_guide", ["read the widget guide", "Reading the widget guide", "Read the widget guide"]],
  ["make_widget", ["make a widget", "Making a widget", "Made a widget"]],
  ["update_widget", ["update a widget", "Updating a widget", "Updated a widget"]],
  ["list_apps", ["look at your apps", "Looking at your apps", "Looked at your apps"]],
  ["read_app", ["read an app", "Reading an app", "Read an app"]],
  [
    "read_app_records",
    ["read an app's entries", "Reading an app's entries", "Read an app's entries"],
  ],
  [
    "change_app_records",
    ["change an app's entries", "Changing an app's entries", "Changed an app's entries"],
  ],
  ["make_app", ["make an app", "Making an app", "Made an app"]],
  ["revise_app", ["change an app's design", "Changing an app's design", "Changed an app's design"]],
  ["make_bot", ["create a bot", "Creating a bot", "Created a bot"]],
  ["copy_bot", ["copy a bot", "Copying a bot", "Copied a bot"]],
  ["delete_bot", ["delete a bot", "Deleting a bot", "Deleted a bot"]],
  ["put_back_bot", ["put a bot back", "Putting a bot back", "Put a bot back"]],
  ["list_bot_teams", ["list your bot teams", "Listing your bot teams", "Listed your bot teams"]],
  ["propose_bot_team", ["propose a bot team", "Proposing a bot team", "Proposed a bot team"]],
  ["remember", ["remember something", "Remembering", "Remembered"]],
  ["forget", ["forget something", "Forgetting", "Forgot"]],
  ["replace_memory", ["update something remembered", "Updating", "Updated"]],
  ["computer", ["use the computer", "Using the computer", "Used the computer"]],
  ["start_brief", ["gather your brief", "Gathering your brief", "Gathered your brief"]],
  ["publish_brief", ["write your brief", "Writing your brief", "Wrote your brief"]],
  ["propose_brief", ["propose a brief", "Proposing a brief", "Proposed a brief"]],
  ["check_bot", ["check a bot", "Checking a bot", "Checked a bot"]],
  [
    "list_subscriptions",
    ["list the subscriptions", "Listing the subscriptions", "Listed the subscriptions"],
  ],
  ["set_bot_model", ["change a bot's model", "Changing a bot's model", "Changed a bot's model"]],
  [
    "refresh_models",
    ["read the models again", "Reading the models again", "Read the models again"],
  ],
  [
    "remove_subscription",
    ["remove a subscription", "Removing a subscription", "Removed a subscription"],
  ],
  [
    "rename_subscription",
    ["rename a subscription", "Renaming a subscription", "Renamed a subscription"],
  ],
  ["add_subscription", ["add a subscription", "Adding a subscription", "Added a subscription"]],
  ["install_agent", ["install an agent", "Waiting for an agent to install", "Installed an agent"]],
  ["sign_in_agent", ["sign in to an agent", "Waiting for you to sign in", "Signed in to an agent"]],
  [
    "connect_app",
    [
      "look up what Clawtrate connects",
      "Looking up what Clawtrate connects",
      "Looked up what Clawtrate connects",
    ],
  ],
  ["check_for_update", ["look for an update", "Looking for an update", "Looked for an update"]],
  // It is set going: the task's own lines say whether it was made.
  [
    "update_clawtrate",
    ["set Clawtrate to update", "Setting Clawtrate to update", "Set Clawtrate to update"],
  ],
  ["cancel_update", ["call off the update", "Calling off the update", "Called off the update"]],
  ["remove_skill", ["change its skills", "Changing its skills", "Changed its skills"]],
  ["list_computers", ["list your computers", "Listing your computers", "Listed your computers"]],
  [
    "connect_computer_again",
    ["connect a computer again", "Connecting a computer again", "Connected a computer again"],
  ],
  ["rename_computer", ["rename a computer", "Renaming a computer", "Renamed a computer"]],
  ["add_computer", ["add a computer", "Adding a computer", "Added a computer"]],
  ["remove_computer", ["remove a computer", "Removing a computer", "Removed a computer"]],
  [
    "read_app_settings",
    ["read the app's settings", "Reading the app's settings", "Read the app's settings"],
  ],
  [
    "change_app_setting",
    ["change an app setting", "Changing an app setting", "Changed an app setting"],
  ],
  [
    "check_app_update",
    ["look for an app update", "Looking for an app update", "Looked for an app update"],
  ],
  [
    "open_voice_settings",
    ["wait for a speech key", "Waiting for a speech key", "Waited for a speech key"],
  ],
  [
    "list_devices",
    ["list your paired devices", "Listing your paired devices", "Listed your paired devices"],
  ],
  ["invite_someone", ["offer to open Invite", "Offering to open Invite", "Offered to open Invite"]],
  ["read_usage", ["read what was used", "Reading what was used", "Read what was used"]],
  ["rename_device", ["rename a device", "Renaming a device", "Renamed a device"]],
  ["remove_device", ["remove a device", "Removing a device", "Removed a device"]],
  ["turn_sharing_off", ["turn off sharing", "Turning off sharing", "Turned off sharing"]],
  ["save_gmail_draft", ["save a draft", "Saving a draft", "Saved a draft"]],
  [
    "set_t3_code",
    ["turn T3 Code on or off", "Turning T3 Code on or off", "Turned T3 Code on or off"],
  ],
  // A send and a start are their Messaged card once the engine has the record of it.
  [
    "list_t3_threads",
    ["list the T3 Code threads", "Listing the T3 Code threads", "Listed the T3 Code threads"],
  ],
  [
    "read_t3_thread",
    ["read a T3 Code thread", "Reading a T3 Code thread", "Read a T3 Code thread"],
  ],
  ["send_to_t3_thread", ["message T3 Code", "Messaging T3 Code", "Messaged T3 Code"]],
  [
    "start_t3_thread",
    ["start a T3 Code thread", "Starting a T3 Code thread", "Started a T3 Code thread"],
  ],
]);
const OTHER_TOOL: ToolWords = ["use a tool", "Using a tool", "Used a tool"];

/** Card and live line read the same name, only on an engine connection. */
export function ownToolWords(
  call: ActionCall,
  ctx: ReadingContext,
  engine: boolean,
): ToolWords | undefined {
  if (!engine) return undefined;
  const code = engineToolOf(call);
  if (!code || kindOf(call, ctx).kind !== "tool") return undefined;
  return TOOL_WORDS.get(code) ?? OTHER_TOOL;
}

/**
 * The engine's tools whose calls have a row of their own: the bot's status line at its desk, the
 * exchange with another bot, the question and the started task. These keep it.
 */
const OWN_ROW = new Set(["computer", "message_bot", "ask_question", "start_task"]);

/** A title as a row shows it (`engineRowTitle`): one line, at most 60 characters. */
function titleText(value: unknown): string | null {
  return typeof value === "string" ? engineRowTitle(value) : null;
}

/**
 * The tools a title can name, with the verbs said before it. The title is the one the engine's
 * record kept for the call (`ActionCall.engineTitle`), never the call's arguments or result. Any
 * other tool's row keeps its plain words.
 */
const TITLED: Record<string, [running: string, done: string]> = {
  render_page: ["Rendering", "Rendered"],
  send_file: ["Sending", "Sent"],
  schedule_check_in: ["Scheduling", "Scheduled"],
  pause_routine: ["Pausing", "Paused"],
  resume_routine: ["Resuming", "Resumed"],
  change_routine_schedule: ["Rescheduling", "Rescheduled"],
  change_routine_message: ["Rewording", "Reworded"],
  remove_routine: ["Removing", "Removed"],
  make_app: ["Making", "Made"],
  make_bot: ["Creating", "Created"],
  read_task: ["Reading task", "Read task"],
  message_task: ["Messaging task", "Messaged task"],
  remember: ["Remembering", "Remembered"],
  forget: ["Forgetting", "Forgot"],
  replace_memory: ["Updating", "Updated"],
};

/**
 * A Clawtrate tool row's words: the verb and the confirmed title, else the verb and object. `failed`,
 * for a failed call that may have done its work all the same, in place of "Couldn't ‹action›".
 */
export type ToolRow = {
  action: string;
  running: string;
  done: string;
  failed?: string;
  title: string | null;
};

/**
 * The Clawtrate tool row of a recognized engine tool that has no row of its own; null for any
 * other call, which keeps its own treatment: an unknown tool, a command, the computer, a message
 * to another bot.
 */
export function clawtrateToolRow(
  call: ActionCall,
  ctx: ReadingContext,
  engine: boolean,
): ToolRow | null {
  const words = ownToolWords(call, ctx, engine);
  const code = engineToolOf(call);
  if (!words || !code || !TOOL_WORDS.has(code) || OWN_ROW.has(code)) return null;
  const [action, running, done] = words;
  // Named by the engine from the call's start, and in every state: the page waits for the person.
  const agent = code === "sign_in_agent" ? titleText(call.engineTitle) : null;
  if (agent !== null)
    return {
      action: `sign in to ${agent}`,
      running: `Waiting for you to sign in to ${agent}`,
      done: `Signed in to ${agent}`,
      title: agent,
    };
  // A stopped run stopped waiting, never the install, so the words say it waits.
  const program = code === "install_agent" ? titleText(call.engineTitle) : null;
  if (program !== null)
    return {
      action: `install ${program}`,
      running: `Waiting for ${program} to install`,
      done: call.existed === true ? `Already installed ${program}` : `Installed ${program}`,
      // A failed call may have left its installer running.
      failed: `Tried to install ${program}`,
      title: program,
    };
  // Who the engine recorded the saved draft is to; an engine from before it kept that says no one.
  const to = code === "save_gmail_draft" ? titleText(call.engineTitle) : null;
  // It keeps that on a failed call only when Gmail never said no, so the draft may be there.
  if (to !== null)
    return {
      action,
      running,
      done: `${done} to ${to}`,
      failed: `Tried to ${action} to ${to}`,
      title: to,
    };
  // A list of no project's threads only looks whether T3 Code is on; the engine names it then.
  const t3 = code === "list_t3_threads" ? titleText(call.engineTitle) : null;
  // Which way it was asked to turn it, as the engine says it.
  const way = code === "set_t3_code" ? titleText(call.engineTitle) : null;
  if (way !== null)
    return {
      action: `turn T3 Code ${way}`,
      running: `Turning T3 Code ${way}`,
      done: call.existed === true ? `T3 Code was already ${way}` : `Turned T3 Code ${way}`,
      title: "T3 Code",
    };
  if (t3 !== null)
    return {
      action: `check whether ${t3} is on`,
      running: `Checking whether ${t3} is on`,
      done: `Checked whether ${t3} is on`,
      title: t3,
    };
  if (code === "make_widget" || code === "update_widget") {
    const title = titleText(widgetCall(call.engineTitle ?? "").name);
    if (title && !call.existed)
      return {
        action,
        running,
        done: `${code === "make_widget" ? "Made" : "Updated"} the widget ${title}`,
        title,
      };
  }
  // What changed, in full: "Added Bench press, 185 lb, to Workout tracker".
  const entries = code === "change_app_records" ? titleText(call.engineTitle) : null;
  if (entries !== null) return { action, running, done: entries, title: entries };
  const app = code === "revise_app" && call.existed !== true ? titleText(call.engineTitle) : null;
  if (app !== null) return { action, running, done: `New design for ${app}`, title: app };
  // Someone else's draft, which may be there too: who it is to is not said here.
  if (call.mayBeSaved === true)
    return { action, running, done, failed: `Tried to ${action}`, title: null };
  const titled = TITLED[code];
  const title = titled ? titleText(call.engineTitle) : null;
  // A call that found what it makes already there says so, as one that only suggested a bot does:
  // the row made nothing.
  const said = (made: string) => {
    if (call.existed !== true) return made;
    if (code === "make_bot") return "Suggested a bot";
    return code === "replace_memory"
      ? "Already remembered"
      : `Already ${made.charAt(0).toLowerCase()}${made.slice(1)}`;
  };
  if (!titled || title === null) return { action, running, done: said(done), title: null };
  const [now, then] = titled;
  return {
    action,
    running: `${now} “${title}”`,
    done: `${said(then)} “${title}”`,
    ...(code === "send_file" && { failed: `Couldn't send “${title}”` }),
    title,
  };
}

/**
 * A run that called a recognized Clawtrate tool (`clawtrateToolRow`): its actions fold under its
 * live row while it runs and under one line once it ends, with commands shown or hidden.
 */
export function callsClawtrateTool(run: Run, ctx: ReadingContext, engine: boolean): boolean {
  return (
    engine &&
    run.steps.some(
      (step) =>
        step.kind === "tool" &&
        step.toolCallId !== null &&
        clawtrateToolRow(callFromStep(step, run), ctx, true) !== null,
    )
  );
}

/**
 * The failed call a finished run that called a Clawtrate tool ended on, which stays in view with
 * its error while the rest fold: its id, and whether its row says why, as the record gives it
 * (#3339). Null for any other run.
 */
export function failedCallKept(
  run: Run,
  ctx: ReadingContext,
  engine: boolean,
): { callId: string; reasonShown: boolean } | null {
  if (!isTerminal(run.state) || !callsClawtrateTool(run, ctx, engine)) return null;
  return failedCallEndedOn(run, ctx);
}

/** Offer another check only for the latest request, after the bot has finished its own retries.
 * A later app call supersedes this one. Other actions, such as reading a file, do not. */
export function appToRetry(run: Run | undefined) {
  if (run?.state !== "completed") return;
  const step = run.steps.findLast(
    ({ engineTool }) => engineTool === "make_app" || engineTool === "revise_app",
  );
  const tool = step?.engineTool;
  if (
    (tool === "make_app" || tool === "revise_app") &&
    step?.status === "failed" &&
    step.toolCallId &&
    step.result?.text === APP_UNPUBLISHED[tool]
  )
    return { runId: run.id, callId: step.toolCallId };
}

/** A run's last call, when it failed (`failedCallKept`). */
export function failedCallEndedOn(
  run: Run,
  ctx: ReadingContext,
): { callId: string; reasonShown: boolean } | null {
  const last = run.steps.findLast((step) => step.kind === "tool" && step.toolCallId);
  if (last?.status !== "failed") return null;
  const detail = lineOf(callFromStep(last, run), ctx).detail.trim();
  const reasonShown = detail !== "" && detail === run.error?.message.trim();
  return { callId: last.toolCallId!, reasonShown };
}

/**
 * The calls of a finished run whose files never went (#9603), which stay in view so the person
 * knows of each. The record names the file of each call that failed, but not of one the person
 * said no to: its card says so. A file that went when the bot tried it again is not one of them.
 */
export function unsentFileCalls(run: Run, engine: boolean): string[] {
  if (!engine || !isTerminal(run.state)) return [];
  const last = new Map<string, Step>();
  for (const step of run.steps)
    if (step.engineTool === "send_file" && step.engineTitle && step.toolCallId)
      last.set(step.engineTitle, step);
  return [...last.values()].flatMap((step) => (step.status === "failed" ? [step.toolCallId!] : []));
}

/** What a Clawtrate tool acts on, as the bold line of an opened tool row names it with no title. */
const TOOL_NOUNS: Record<string, string> = {
  rename_bot: "The bot's name",
  set_bot_picture: "The bot's picture",
  send_file: "A file",
  preview_page: "A page",
  render_page: "An HTML page",
  read_task: "A task",
  list_tasks: "Tasks",
  message_task: "A task",
  schedule_check_in: "A routine",
  list_routines: "Routines",
  pause_routine: "A routine",
  resume_routine: "A routine",
  change_routine_schedule: "A routine",
  change_routine_message: "A routine",
  remove_routine: "A routine",
  widget_guide: "Widget guide",
  make_widget: "A widget",
  update_widget: "A widget",
  list_apps: "Your apps",
  read_app: "An app",
  read_app_records: "An app's entries",
  change_app_records: "An app's entries",
  make_app: "An app",
  revise_app: "An app",
  make_bot: "A new bot",
  list_bot_teams: "Your bot teams",
  propose_bot_team: "A bot team",
  remember: "A memory",
  forget: "A memory",
  start_brief: "Your brief",
  publish_brief: "Your brief",
  propose_brief: "Your brief",
  check_bot: "A bot",
  install_agent: "An agent",
  check_for_update: "Clawtrate",
  connect_app: "An app",
  update_clawtrate: "Clawtrate",
  cancel_update: "Clawtrate",
  sign_in_agent: "An agent's sign-in",
  save_gmail_draft: "A draft",
  set_t3_code: "T3 Code",
  list_t3_threads: "T3 Code threads",
  read_t3_thread: "A T3 Code thread",
  send_to_t3_thread: "T3 Code",
  start_t3_thread: "T3 Code",
};

/** The bold line of an opened Clawtrate tool row: its title, else what the tool acts on. */
export function clawtrateToolName(row: ToolRow, call: ActionCall): string {
  return row.title ?? TOOL_NOUNS[engineToolOf(call) ?? ""] ?? "A tool";
}

/** The status line's words for a running call: its card's running words (section 5). */
export function actionPhrase(call: ActionCall, ctx: ReadingContext = {}): string {
  const line = lineOf(call, ctx);
  return line.outcome === "review" ? actionWords.PHRASES.reviewing : line.running;
}

/**
 * The status line's words with "Show commands" on (7.11): a shell run says "Running commands", its
 * command shown in its card above; any other call says its card's running words. Only a client
 * that says whether commands are shown (`quiet: false`) reads it so; one that does not keeps each
 * command's own words.
 */
function commandsShownPhrase(call: ActionCall, ctx: ReadingContext): string {
  const { kind } = kindOf(call, ctx);
  if ((kind === "command" || kind === "terminal") && lineOf(call, ctx).outcome !== "review")
    return "Running commands";
  return actionPhrase(call, ctx);
}

/**
 * A call drawn as a Messaged, T3 Code or "Started a task" card, which stays in view with commands
 * hidden (7.11). A start is a card only when it asked for a task the person sees.
 */
function hasCardInView(call: ActionCall, ctx: ReadingContext): boolean {
  const { kind } = kindOf(call, ctx);
  return (
    kind === "message" ||
    kind === "t3" ||
    (call.name === START_TASK_TOOL && call.args.visible === true) ||
    call.name === CREATE_TASK_TOOL
  );
}

/** Status phases the gateway reports while no step runs (section 5). */
function phasePhrase(phase: string | null): string | null {
  if (!phase) return null;
  const value = phase.toLowerCase();
  if (/workspace|environment|sandbox/.test(value)) return "Setting up the workspace";
  if (/context|memory|compact|flush/.test(value)) return "Gathering context";
  return null;
}

export type StatusLineView = {
  /** The avatar's state. */
  state: AvatarState;
  /** The badge beside the avatar, when the state needs one. */
  badge: "waiting" | "blocked" | null;
  /** The phrase. Never empty. */
  phrase: string;
  /** The line names a call of the engine's own tool server. */
  ownTool?: boolean;
  /**
   * The call is a recognized Clawtrate tool with no row of its own (`clawtrateToolRow`): the line
   * is drawn as its tool row, the mark in place of the bot.
   */
  tool?: "clawtrate";
  /** Its accessible name, where it says nothing of the bot (a send on its way); else the bot's. */
  name?: string;
  /** The phrase's colour family: shimmering, warning or plain. */
  tone: "live" | "warn" | "muted";
  /** The run's reported start, for the elapsed time; null when it is hidden. */
  startedAt: number | null;
  /** The running call the phrase names, which the line brings into view; null when none. */
  callId: string | null;
  /**
   * With "Show thinking" on (7.11), what the bot is thinking right now: the
   * text of the reasoning the run ends on, while nothing has come after it.
   */
  thought?: string | null;
  /** It waits for someone else, whom the phrase says. */
  waitsForAnother?: true;
  /**
   * What stands beside the phrase: that the time limit comes (#7312), else how long the run has sent
   * nothing, once that is long enough to say (F-642); absent otherwise.
   */
  nothingNew?: string;
};

/** The last characters of what a bot is thinking, from a word's start: the status line shows its end. */
const THOUGHT_CHARS = 280;

/** The reasoning a running run ends on, with no reply text after it yet; null when none. */
export function liveThought(run: Run): string | null {
  const last = run.steps.at(-1);
  if (!last || last.kind !== "reasoning" || run.text.trim()) return null;
  const text = (last.output?.text ?? "").trim();
  if (!text) return null;
  if (text.length <= THOUGHT_CHARS) return text;
  const tail = text.slice(-THOUGHT_CHARS);
  return `…${tail.slice(tail.search(/\s/) + 1)}`;
}

/**
 * The first line of the run's latest progress note while nothing of the run came after it, for the
 * iPhone, which folds a marked note into the run's work. The Mac draws every note as a message.
 */
function liveNote(run: Run, transcript: Transcript): string | null {
  if (run.text.trim()) return null;
  const last = transcript.items.findLast((item) => item.runId === run.id);
  if (!last?.progress) return null;
  const text = last.blocks.find((block) => block.kind === "text")?.text.trim() ?? "";
  return text.split("\n", 1)[0]!.replace(/[*`]/g, "").trim() || null;
}

/**
 * The computer a bot waits for while someone has control of it, as the computer view names it.
 * Undefined while it goes on with work that doesn't need that computer.
 */
export const pausedOn = (
  task: Pick<Task, "macWaits">,
  bot: Bot,
  connection: ConnectionState,
): string | undefined =>
  !task.macWaits
    ? undefined
    : connection.otherComputer?.current
      ? sessionMac(connection)
      : (availableScreen(connection, bot) ?? machineName(connection));

/**
 * The status line of a run that is running, waiting or stopping: one phrase
 * and the avatar's state, by the table in section 5. While the connection is
 * lost it stops and says what was last seen; back on the connection, until the
 * open task has reloaded, it stays last seen without saying anything about the
 * connection.
 */
export function statusLineFor(
  run: Run,
  transcript: Transcript,
  options: {
    connected: boolean;
    engine?: boolean;
    /**
     * What this task shows is this connection's: false from a reconnect until the open task
     * has reloaded (or failed to). Defaults to true.
     */
    current?: boolean;
    interactive: boolean;
    reading?: ReadingContext | undefined;
    /** "Show commands" is off: the phrase says the kind of work (7.11). */
    quiet?: boolean;
    /** "Show thinking" is on: the thinking shows under the phrase (7.11). */
    thinking?: boolean;
    /** How this client reads a call before it words it: the iPhone scrubs its credentials. */
    readCall?: (call: ActionCall) => ActionCall;
    /** Whole minutes the run has sent nothing (`NothingNewWatch`), null below the bound (F-642). */
    nothingNewFor?: number | null;
    /** The Mac someone is using, or just the wait flag where the name isn't given. */
    personAtMac?: string | boolean | undefined;
    /** The computer the bot waits for while someone has control of it (`pausedOn`). */
    pausedOn?: string | undefined;
    /** The run waits while OpenCode loads the person's own tools (`Task.loadsTools`). */
    loadsTools?: boolean | undefined;
    /** The turn whose app the engine is checking, including before a tool receipt arrives. */
    checkingApp?: string | undefined;
    /** The minutes before the engine's time limit stops the run (`Task.limitIn`). */
    limitIn?: number | undefined;
    /** The calls that have just ended and still say they run (`phraseCallOf`). */
    quick?: ReadonlySet<string>;
  },
): StatusLineView {
  let view: StatusLineView;
  // Read as the cards read it: with what the gateway said of the task's tools and workspace.
  const ctx: ReadingContext = { ...options.reading, ...readingContextOf(transcript) };
  const found = phraseCallOf(run, ctx, options.quick);
  const call = found && options.readCall ? options.readCall(found) : found;
  // Only for the iPhone, which has no switches: the Mac's note stands in the chat, right above.
  const note = options.quiet === undefined ? liveNote(run, transcript) : null;
  const waits = runWaits(run, transcript);
  if (run.state === "stopping") {
    view = {
      state: "idle",
      badge: null,
      phrase: "Stopping…",
      tone: "muted",
      startedAt: null,
      callId: null,
    };
  } else if (
    waits === undefined
      ? run.state === "waiting" && !options.interactive
      : waits !== actionWords.PHRASES.waitingForYou
  ) {
    // Someone else's to answer; or the wait is reported, but this tier is not sent the card.
    view = {
      state: "thinking",
      badge: "blocked",
      phrase: waits ?? actionWords.PHRASES.waitingForAnswer,
      ...(waits !== undefined && { waitsForAnother: true as const }),
      tone: "muted",
      startedAt: null,
      callId: null,
    };
  } else if (
    run.pendingCards.length > 0 ||
    transcript.questions.some((card) => card.status === "pending" && card.runId === run.id)
  ) {
    view = {
      state: "waiting",
      badge: "waiting",
      phrase: "Waiting for you",
      tone: "warn",
      startedAt: null,
      callId: null,
    };
  } else if (run.retry) {
    // The gateway retries by itself first; the failed card comes only when the retries are used up.
    view = {
      state: "thinking",
      badge: null,
      phrase: retryPhrase(run.retry),
      tone: "live",
      startedAt: null,
      callId: null,
    };
  } else if (options.pausedOn || options.personAtMac) {
    view = {
      state: "thinking",
      badge: null,
      phrase: options.pausedOn
        ? `Paused on ${options.pausedOn}`
        : waitingForMac(typeof options.personAtMac === "string" ? options.personAtMac : "this Mac"),
      tone: "muted",
      startedAt: null,
      callId: null,
    };
  } else if (options.engine && options.checkingApp === run.id) {
    view = {
      state: "working",
      badge: null,
      phrase: "Still checking the app",
      ownTool: true,
      tool: "clawtrate",
      tone: "live",
      startedAt: null,
      callId: null,
    };
  } else if (call) {
    const words = ownToolWords(call, ctx, options.engine === true);
    const row = clawtrateToolRow(call, ctx, options.engine === true);
    view = {
      state: "working",
      badge: null,
      phrase:
        row?.running ??
        words?.[1] ??
        note ??
        (options.quiet
          ? kindPhrase(call, ctx)
          : options.quiet === false
            ? commandsShownPhrase(call, ctx)
            : actionPhrase(call, ctx)),
      ...(words ? { ownTool: true } : {}),
      ...(row ? { tool: "clawtrate" as const } : {}),
      tone: "live",
      startedAt: null,
      // Without commands shown an action has no card in view, but a Messaged or T3 Code card
      // always has one: the line brings that card into view (7.11).
      callId: !options.quiet || hasCardInView(call, ctx) ? call.id : null,
    };
  } else {
    // A bot asks for the guide before it writes an app's source, which can take most of the run. It may
    // still change an app it has, so the words fit both.
    const last = run.steps.findLast((step) => step.kind === "tool");
    const preparing =
      options.engine &&
      last?.engineTool === "list_apps" &&
      last.engineTitle === "App guide" &&
      last.status === "done";
    view = {
      state: "thinking",
      badge: null,
      phrase: writes(run)
        ? actionWords.PHRASES.writing
        : options.loadsTools
          ? actionWords.PHRASES.loadingTools
          : preparing
            ? "Working on an app"
            : (note ?? phasePhrase(run.phase) ?? actionWords.PHRASES.thinking),
      tone: "live",
      startedAt: null,
      callId: null,
    };
  }
  // A clock only for a start the gateway reported, never this client's own send time.
  view.startedAt = run.reportedStartAt;
  // "Show thinking" decides the thinking under the line, with commands shown or hidden (7.11).
  view.thought =
    options.thinking && view.tone === "live" && (view.state === "thinking" || options.quick?.size)
      ? liveThought(run)
      : null;
  if (!options.connected || options.current === false) {
    const last = view.phrase.replace(/…$/, "");
    const seen = `Last seen ${last.charAt(0).toLowerCase()}${last.slice(1)}`;
    return {
      state: "blocked",
      badge: "blocked",
      // Connected: still loading again, or its reload or live updates failed (the strip or the
      // conversation says which); never a word about the connection then.
      phrase: !options.connected
        ? `Reconnecting. ${seen}`
        : transcript.status === "error"
          ? seen
          : `Catching up. ${seen}`,
      tone: "muted",
      startedAt: null,
      callId: view.callId,
    };
  }
  // Reconnecting and catching up keep their own lines, above; a run waiting on someone, also on the
  // person at its Mac, or stopping is never called quiet.
  const minutes = options.nothingNewFor ?? null;
  if (
    options.limitIn !== undefined &&
    run.state !== "stopping" &&
    run.state !== "waiting" &&
    view.state !== "waiting" &&
    view.badge !== "blocked"
  )
    view.nothingNew = `time limit in ${options.limitIn} min`;
  else if (
    minutes !== null &&
    !options.pausedOn &&
    !options.personAtMac &&
    options.checkingApp !== run.id &&
    canGoQuiet(run, transcript)
  )
    view.nothingNew = nothingNewWords(minutes);
  return view;
}

/**
 * What a Start as new task whose answer never came says, once, in the conversation it was sent
 * from, with no Try again: the message may be in a task already. Whether its task was made comes
 * from the error's own field (`newTaskMade`), never from its words.
 */
export function unconfirmedNewTask(
  error: unknown,
  bot: string,
): { title: string; reason: string; wrap: true } {
  // Where to check is the point of it: it is said in full, never cut.
  return {
    title: "Couldn't confirm your message was sent.",
    reason: newTaskMade(error)
      ? "Check the new task before sending again."
      : `Check ${bot}'s tasks before sending again.`,
    wrap: true,
  };
}

/**
 * The status line while a message of yours goes, connected, to a task where nothing runs:
 * "Sending", once however many go, until a run takes the line. Null for a message going into or
 * after a run, and for one the engine never answered, which is not going any more.
 */
export function sendingLineFor(transcript: Transcript, connected: boolean): StatusLineView | null {
  const going = transcript.outbox.some(
    (message) => message.mode === "new" && message.status === "sending" && !message.unanswered,
  );
  if (!connected || !going) return null;
  const phrase = actionWords.VERBS.send[0];
  return {
    state: "thinking",
    badge: null,
    phrase,
    name: phrase,
    tone: "live",
    startedAt: null,
    callId: null,
  };
}

/**
 * The status line's accessible name: the bot, its state and the phrase, and what a press does
 * when it brings the running action's card into view (section 5).
 */
export function statusLineName(
  bot: Pick<Bot, "name">,
  view: Pick<StatusLineView, "state" | "phrase" | "waitsForAnother">,
  shows: boolean,
): string {
  if (view.waitsForAnother) return `${bot.name}, ${insideWords(view.phrase)}.`;
  const words = view.state === "waiting" ? "waiting for you" : view.state;
  // On the iPhone the phrase can be a note's first line, often with its stop.
  const phrase = sentence(view.phrase);
  if (shows) return `${bot.name}, ${words}: ${phrase} Show the action.`;
  return `${bot.name}, ${words}${view.phrase.toLowerCase() === words ? "." : `: ${phrase}`}`;
}

/** The lifecycle words the announcer speaks for a run (section 2). */
export function lifecycleWords(
  bot: Pick<Bot, "name">,
  run: Run | undefined,
  last: Run | undefined,
  waitingTitle?: string,
  /** Whom the run waits for (`runWaits`). */
  waits?: string,
): string | null {
  if (run) {
    if (run.state === "stopping") return "Stopping";
    if (run.state === "waiting" || run.pendingCards.length > 0)
      return waitingTitle || (waitsForAnother(bot.name, waits) ?? `${bot.name} is waiting for you`);
    return `${bot.name} is working`;
  }
  // An ending nothing established is not announced as one.
  if (!last || !last.outcomeKnown) return null;
  if (last.state === "stopped") return "Stopped";
  if (last.state === "completed") return `${bot.name} finished`;
  // Its machine dropped before its end was known: the engine's own line, never a failure.
  if (last.state === "failed" && last.error?.kind === "machine-away") return last.error.message;
  if (last.state === "failed") return `${bot.name} couldn't finish`;
  return null;
}

/** "0:42", "12:05", "1:04:09". */
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** "48s", "1m 12s", "1h 04m", for a duration the gateway reported. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 === 0 ? `${minutes}m` : `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** How long a run took, when both ends are known. */
export function runDuration(run: Run): string | null {
  return run.startedAt !== null && run.endedAt !== null && run.endedAt >= run.startedAt
    ? duration(run.endedAt - run.startedAt)
    : null;
}

/** What plain Enter does while a run is active (section 15). */
export type SendMode = "send" | "steer" | "queue" | "hold";

export type ComposerView = {
  placeholder: string;
  /** What plain Enter and Send do. */
  mode: SendMode;
  /** The run Stop stops, when Stop is offered. */
  stoppable: Run | null;
  /** True while the run is stopping: the composer says "Stopping…". */
  stopping: boolean;
  /** The mode word beside Send while a run is active, when there is text. */
  modeWord: "Now" | "After" | "Wait" | "Answer" | "Message" | null;
  /** The open question eligible for Send answer, even while Queue is selected. */
  answers: QuestionCard | null;
  /** The question that offers Queue, even when a chip prevents a typed answer. */
  queueQuestion: string | null;
  /** That question's run has ended: "Send as message" stands in Queue's place, and sends at once. */
  asMessage?: true;
  /** The menu's items. */
  menu: "run" | "idle" | "hold";
  offline: boolean;
};

/** The last run that wasn't cancelled. */
const lastRun = (transcript: Transcript | undefined) =>
  transcript?.runs.findLast((run) => run.state !== "cancelled");

/**
 * The oldest open question the person's words can answer. On the engine only one of the current run
 * or, with none, of the last: an older run's stays open, and is answered on its own card.
 */
export function openQuestion(
  transcript: Transcript | undefined,
  engine: boolean,
): QuestionCard | null {
  return openQuestions(transcript, engine)[0] ?? null;
}
/** All of those, the oldest first. */
function openQuestions(transcript: Transcript | undefined, engine: boolean): QuestionCard[] {
  const asker = currentRun(transcript) ?? lastRun(transcript);
  return (transcript?.questions ?? []).filter(
    (card) =>
      card.status === "pending" &&
      card.ordinary &&
      takesAnswer(card) &&
      (!engine || card.runId === asker?.id),
  );
}
const asksSecret = ({ questions }: QuestionCard) =>
  questions.some(({ secret, allowsOther }) => secret && allowsOther);
/**
 * Whether only the person can say which open question words are for: there are several, also on one
 * card, and one asks for a secret. The message box answers none of them then; each is answered on its
 * card.
 */
export function mustChoose(transcript: Transcript | undefined, engine: boolean): boolean {
  const open = openQuestions(transcript, engine);
  return open.flatMap(({ questions }) => questions).length > 1 && open.some(asksSecret);
}

/**
 * Whether nothing in the chat came after `card`, a question of the last run, which has ended: no
 * message, none waiting to go, and not the run's failure, which has a card of its own.
 */
function lastInChat(card: QuestionCard, transcript: Transcript): boolean {
  const { createdAt } = card;
  const { items, outbox } = transcript;
  const last = lastRun(transcript);
  return (
    createdAt !== null &&
    last !== undefined &&
    (last.state === "stopped" || last.state === "completed") &&
    items.every((item) => item.timestamp === null || item.timestamp <= createdAt) &&
    outbox.every(({ status }) => status === "cancelled" || status === "handled")
  );
}

/**
 * The open question, if any, that asks for a secret now, by id: words typed in the message box may be
 * its answer, also offline, beside a file or a chip, beside another question (`mustChoose`), and as
 * its run is being stopped, until its card has closed. None once the person chose to write a message
 * instead (`queueFor`).
 */
export function secretAsked(
  transcript: Transcript | undefined,
  options: Parameters<typeof composerFor>[1],
): string | null {
  // Offline nobody may answer, and the words are there again once connected.
  const may = options.canAnswer || !options.connected;
  const open = may ? openQuestions(transcript, options.engine === true) : [];
  const card = open.find(asksSecret);
  if (!transcript || !card) return null;
  const run = currentRun(transcript);
  if (open[0]!.id === options.queueFor && (!run?.steerable || options.queueSends)) return null;
  // Only the run that asked takes a secret.
  if (!run) return null;
  const waits = options.engine
    ? run.pendingCards.some(({ kind }) => kind === "question")
    : questionPending(transcript, run);
  return waits || run.state === "stopping" ? card.id : null;
}

/** What the box says while words typed there answer the question over it. */
const answerWords = ({ questions }: QuestionCard) =>
  questions[0]?.multiSelect ? "Type here, or choose above" : "Type your answer, or pick one above";

/**
 * The composer during a run, by the table in section 15. `chosen` is the mode
 * the person picked from the menu for this run, if any.
 */
export function composerFor(
  transcript: Transcript | undefined,
  options: {
    bot: string;
    connected: boolean;
    chosen: "steer" | "queue" | null;
    /** The question for which the person chose to queue this message instead of answering. */
    queueFor?: string | null;
    engine?: boolean;
    /** Send waits for the chat to sync (`holding`): offline, but nothing sends on reconnect. */
    holding?: boolean;
    /** This connection may answer a question; without it, an open question reads as before. */
    canAnswer?: boolean;
    /** The box holds words alone: with a file, a quote or a chip, Send holds it as a message. */
    wordsOnly?: boolean;
    /** The words begin with a command typed by hand: they never answer once the run has ended. */
    command?: boolean;
    /** The engine can make a message wait beside a turn that would take it (`queueSends`). */
    queueSends?: boolean;
  },
): ComposerView {
  const run = currentRun(transcript);
  const offline = !options.connected;
  // Held, the words stay the chat's own: Send's reason says why it waits.
  const away = offline && options.holding !== true;
  // The engine keeps a question answerable after its run ends. The gateway can still
  // take an ordinary message as an answer even when no run is shown.
  const pending = options.engine
    ? run?.pendingCards.find((card) => card.kind === "question")
    : undefined;
  const held = options.engine ? !!pending : !!transcript && questionPending(transcript, run);
  // Offline, a held message still waits for the reconnect, as before.
  const first =
    options.canAnswer && !offline ? openQuestion(transcript, options.engine === true) : null;
  const open = held ? first : null;
  const choose = open !== null && mustChoose(transcript, options.engine === true);
  const typed =
    !choose && open?.questions.length === 1 && open.questions[0]!.allowsOther ? open : null;
  const answers = options.wordsOnly === false ? null : typed;
  // Nothing above is the person's here to answer. The iPhone reads "Answer above" word for word.
  const forOthers = !!run && !!transcript && onlyOthers(run, transcript);
  const asking =
    open && !choose
      ? typed
        ? answerWords(typed)
        : "Pick an answer above"
      : forOthers
        ? `Message ${options.bot}`
        : `Answer above, or message ${options.bot}`;
  const holdWord = answers ? "Answer" : "Wait";
  // A secret may begin as a command does.
  const command = options.command === true && first?.questions[0]?.secret !== true;
  const message = options.wordsOnly === false || command;
  if (!run && transcript && options.engine && first && !message) {
    // Its run has ended, which the person can't see: words typed under the card still answer it.
    const [asked, more] = first.questions;
    const takesWords = !more && asked?.allowsOther && !asked.secret;
    if (takesWords && lastInChat(first, transcript)) {
      const instead = options.queueFor === first.id;
      return {
        placeholder: instead ? `Message ${options.bot}` : answerWords(first),
        mode: instead ? "send" : "hold",
        stoppable: null,
        stopping: false,
        modeWord: instead ? "Message" : "Answer",
        menu: "hold",
        offline,
        answers: first,
        queueQuestion: first.id,
        asMessage: true,
      };
    }
  }
  if (!run || !transcript) {
    return {
      placeholder: away
        ? "Offline. Messages send when you reconnect."
        : held
          ? asking
          : `Message ${options.bot}`,
      mode: held ? "hold" : "send",
      stoppable: null,
      stopping: false,
      modeWord: !offline && held ? holdWord : null,
      menu: held ? "hold" : "idle",
      offline,
      answers,
      queueQuestion: null,
    };
  }
  if (run.state === "stopping") {
    return {
      placeholder: away
        ? "Offline. Messages send when you reconnect."
        : `Queue a message for ${options.bot}`,
      mode: "queue",
      stoppable: null,
      stopping: true,
      modeWord: null,
      menu: "run",
      offline,
      answers: null,
      queueQuestion: null,
    };
  }
  const waiting = run.state === "waiting" || held || run.pendingCards.length > 0;
  // A turn that queues messages by default still takes answers. Only the menu pick overrides it.
  const queueQuestion =
    pending && (!run.steerable || options.queueSends) ? (open?.id ?? pending.id) : null;
  const queueInstead = queueQuestion !== null && queueQuestion === options.queueFor;
  const mode: SendMode = held ? (queueInstead ? "queue" : "hold") : (options.chosen ?? "steer");
  const prompt = queueInstead ? `Queue a message for ${options.bot}` : asking;
  return {
    placeholder: away
      ? "Offline. Messages send when you reconnect."
      : waiting
        ? prompt
        : `Message ${options.bot}`,
    mode,
    // Offline the composer is its offline form: Send alone.
    // Only one current run, as the engine establishes it (`runningRunId`), is offered Stop.
    stoppable:
      isActive(run.state) && !offline && runningRunId(transcript, run.id) === run.id ? run : null,
    stopping: false,
    modeWord: offline ? null : mode === "hold" ? holdWord : mode === "queue" ? "After" : "Now",
    menu: held ? "hold" : "run",
    offline,
    answers,
    queueQuestion,
  };
}

/**
 * The question that words typed into an empty message box answer now, by id; null for none. Also
 * offline, as the words are there again once connected. One that asks for a secret has rules of its
 * own (`secretAsked`), and one that takes no words is never answered from the box.
 */
export function boxQuestion(
  transcript: Transcript | undefined,
  options: Parameters<typeof composerFor>[1],
): string | null {
  const { mode, answers } = composerFor(transcript, {
    ...options,
    canAnswer: options.canAnswer === true || !options.connected,
    ...{ connected: true, holding: false, wordsOnly: true, command: false, queueFor: null },
  });
  return mode === "hold" && answers !== null && !answers.questions[0]?.secret ? answers.id : null;
}

/** Under a waiting message that nothing else holds. `runsHeld`: the engine is updating. */
export const queuedWords = (runsHeld: boolean) =>
  runsHeld ? "Sends after the update" : "Sends when it's done";
export const pausedOnTeam = (bot: string) => `${bot} is paused on this team. Sends after Resume.`;

/** The Send button's name: what it will do. */
export function sendName(mode: SendMode): string {
  switch (mode) {
    case "send":
      return "Send";
    case "steer":
      return "Tell it now";
    case "queue":
      return "Send when it's done";
    case "hold":
      return "Wait for my answer";
  }
}

/** A queued message the gateway refused to start: it stays on the shelf, "Couldn't start". */
export function couldNotStart(message: OutgoingMessage): boolean {
  return message.status === "failed" && message.mode === "queue";
}

/**
 * What a message on its way to the engine says while the engine client asks for it back, sends it
 * again, or hears nothing.
 */
export const ON_ITS_WAY_WORDS = {
  unconfirmed: "Send unconfirmed",
  takingBack: "Taking it back…",
  again: "Sending again…",
  still: "Still sending…",
} as const;

/** How long a message goes with nothing said of it. */
export const STILL_SENDING_MS = 5_000;

/**
 * A message on its way to the engine with nothing said of it: after `STILL_SENDING_MS`, its row
 * says it is still sending.
 */
export const goesUnsaid = (message: OutgoingMessage, connected: boolean): boolean =>
  message.onItsWay === true &&
  message.status === "sending" &&
  !message.unanswered &&
  connected &&
  !message.carried;

/** Messages shown as your bubbles at the foot of the transcript, in the order sent. */
export function outgoingBubbles(transcript: Transcript): OutgoingMessage[] {
  return transcript.outbox.filter(
    (message) =>
      message.status !== "queued" &&
      message.status !== "held" &&
      message.status !== "not-sent" &&
      message.status !== "cancelled" &&
      message.status !== "handled" &&
      !couldNotStart(message),
  );
}

/**
 * Rows on the shelf above the pill, oldest first: queued and held messages,
 * those left after a confirmed Stop, and queued ones the gateway refused to
 * start. None of them is in the transcript, because none was sent.
 */
export function shelfMessages(transcript: Transcript | undefined): OutgoingMessage[] {
  return (transcript?.outbox ?? []).filter(
    (message) =>
      message.status === "queued" ||
      message.status === "held" ||
      message.status === "not-sent" ||
      couldNotStart(message),
  );
}

/** A run's ending, said as section 16 and 17 say it. */
export type RunEnding =
  | {
      kind: "stopped";
      after: string | null;
      elsewhere: boolean;
      /** This client stopped it after that many tool calls in a row timed out (F-101). */
      timeouts: number | null;
      /** This client stopped it as the gateway's own turn after a Stop of the one before (#645). */
      followUp: boolean;
    }
  | { kind: "finished-before-stop" }
  /** Stop was asked for, and the run has ended, but nothing the gateway sent says how. */
  | { kind: "stop-unknown" }
  /** This client stopped the run at the person's "Turn time limit" (F-100), once confirmed. */
  | { kind: "turn-limit"; minutes: number }
  /** The gateway ended the run at a time limit of its own (its run's `timeoutPhase`). */
  | { kind: "gateway-timeout"; reason: string | null }
  /** The gateway failed the run's message before any run of it started (#663): why, if it said. */
  | { kind: "not-run"; cause: NotRunCause | null }
  /** The gateway accepted the message, then ended it with no run and no word (#663). */
  | { kind: "not-started" }
  | { kind: "failed"; reason: string };

/** The ways forward a not-run line offers before "Try again": the bot's model, its account. */
export type NotRunWay = "model" | "account";

export type NotRunWords = { title: string; reason: string; ways: NotRunWay[] };

/** The connection's word on where it is: the engine, and the machine its bots live on. */
export type EngineConnection = { engine?: true | undefined; computer?: string | undefined };

/** The engine's not-run line: no gateway, and the machine named where the fault was its. */
function engineNotRunWords(
  ending: Extract<RunEnding, { kind: "not-run" | "not-started" }>,
  bot: string,
  earlier: boolean,
  connection: EngineConnection,
): NotRunWords {
  const title = earlier ? "An earlier message didn't run" : "This message didn't run";
  const cause = ending.kind === "not-run" ? ending.cause : null;
  switch (cause?.kind) {
    case "still-setting-up":
      // "Try again." follows on the card only where Try again is offered (`turnErrorOf`).
      return { title, reason: "The task was still being set up.", ways: [] };
    case "passing-fault":
      return {
        title,
        reason: `A passing fault on ${machineName(connection)} stopped it.`,
        ways: [],
      };
    case "other":
      return namesModel(cause)
        ? { title, reason: "Try again, or choose another model for this bot.", ways: ["model"] }
        : { title, reason: "The reason is under Details.", ways: [] };
    case undefined:
    case "unsaid":
      return { title, reason: "No reason was given.", ways: [] };
    default:
      // The rest are the gateway's account routing and its Codex plugin: their words stay.
      return { ...notRunWords(ending, bot, earlier), title };
  }
}

/**
 * What the line under a message the gateway couldn't run says (#663, F-480): the gateway's reason
 * in plain words and what to do, or its own words when they are none of the known kinds. Nothing
 * is said that the gateway did not.
 */
export function notRunWords(
  ending: Extract<RunEnding, { kind: "not-run" | "not-started" }>,
  bot: string,
  earlier = false,
  /** The connection the message went on: on the engine, its own words. */
  connection?: EngineConnection,
): NotRunWords {
  if (connection?.engine === true) return engineNotRunWords(ending, bot, earlier, connection);
  if (ending.kind === "not-started")
    return {
      title: "The gateway didn't start a run for this message",
      reason: "It didn't say why.",
      ways: [],
    };
  const title = earlier
    ? "The gateway couldn't run an earlier message"
    : "The gateway couldn't run this message";
  const cause = ending.cause;
  switch (cause?.kind) {
    case "needs-api-key":
      return {
        title,
        reason: `${bot} is set to a model that needs a provider API key, but the account it uses is a sign-in. Choose a model that works with that sign-in, or add an API key.`,
        ways: ["model", "account"],
      };
    case "needs-sign-in":
      return {
        title,
        reason: `${bot} is set to a model that needs a subscription sign-in, but the account it uses is an API key. Choose a model that works with that key, or sign in.`,
        ways: ["model", "account"],
      };
    case "account-missing":
      return {
        title,
        reason: `The account ${bot} is set to isn't available on the gateway. Choose another account.`,
        ways: ["account"],
      };
    case "account-other-provider":
      return {
        title,
        reason: `The account ${bot} is set to isn't set up for its model's provider. Choose an account for that provider, or another model.`,
        ways: ["account", "model"],
      };
    case "model-unknown":
      return {
        title,
        reason: `The gateway doesn't know ${bot}'s model. Choose another model.`,
        ways: ["model"],
      };
    case "no-account":
      return {
        title,
        reason: `The gateway found no account it can use for the provider of ${bot}'s model. Add an account, or choose another model.`,
        ways: ["account", "model"],
      };
    case "computer-use-timeout":
      return {
        title,
        reason: "Codex couldn't finish checking Computer Use, so your message didn't run.",
        ways: [],
      };
    case "still-setting-up":
      return {
        title,
        // "Try again." follows on the card only where Try again is offered (`RunEnding`).
        reason: "The gateway was still setting up this task, so this message didn't run.",
        ways: [],
      };
    case "passing-fault":
      return {
        title,
        // "Try again." follows on the card only where Try again is offered (`turnErrorOf`).
        reason: "The gateway had a passing fault, so this message didn't run.",
        ways: [],
      };
    case "process-permission":
      return {
        title,
        reason:
          "The gateway isn't allowed to inspect its own Codex processes, so this message didn't run.",
        ways: [],
      };
    case "other":
      return namesModel(cause)
        ? { title, reason: "Try again, or choose another model for this bot.", ways: ["model"] }
        : { title, reason: "The gateway's reason is under Details.", ways: [] };
    default:
      return { title, reason: "The gateway didn't say why.", ways: [] };
  }
}

/**
 * Words of the gateway's own that name a model: only then does the card point at the model. Its
 * settings' "Models" section, as in "Sign in again under Models", names none.
 */
function namesModel(cause: NotRunCause | null): boolean {
  return /\bmodels?\b|^Models?\b/.test(cause?.words ?? "");
}

/**
 * A failed run no message is known to have started (#686): it has no keyed anchor
 * (`Run.anchorKeyed`) and this client holds none it sent. Its line is said to be for an earlier
 * message and offers no Try again: the latest message by position may be another one, already
 * answered.
 */
export function forEarlierMessage(run: Run, transcript: Pick<Transcript, "outbox">): boolean {
  // Only a keyed anchor says which message it was; a position drawn for it says nothing (#686).
  return !run.anchorKeyed && !transcript.outbox.some((message) => message.id === run.messageId);
}

/** The failed-turn card's title: for an earlier turn when no message is known to have started it. */
export function failedTurnTitle(bot: string, earlier: boolean): string {
  return earlier ? `${bot} couldn't finish an earlier turn` : `${bot} couldn't finish this turn`;
}

/** A run's calls, by their ids. */
function callIds(run: Run): Set<string> {
  return new Set(run.steps.flatMap((step) => (step.toolCallId ? [step.toolCallId] : [])));
}

/** A row of the run's own, by id: it holds one of the run's calls, or it is the run's error row. */
function ownRow(run: Run, calls: ReadonlySet<string>, item: TranscriptItem): boolean {
  return (
    item.id === run.errorItemId ||
    item.blocks.some((block) => block.kind === "tool-call" && calls.has(block.callId))
  );
}

/**
 * A run whose calls no history row draws (#2611): none holds one of its calls or names the run, and
 * no reply follows its message before your next. On the engine, whose rows never hold a call, that
 * is a run stopped or failed mid-call before it said anything: only the engine's record can draw
 * its actions. A message of its own after a steer draws them instead, in their places.
 */
export function callsWithoutRow(run: Run, items: readonly TranscriptItem[]): boolean {
  const calls = callIds(run);
  const at = rowAt(items, run.anchorItemId);
  if (calls.size === 0 || at === -1) return false;
  const next = personRowFrom(items, at + 1);
  return (
    !items
      .slice(at + 1, next === -1 ? undefined : next)
      .some((item) => item.role === "assistant") &&
    !items.some(
      (item) => ownRow(run, calls, item) || (item.role === "assistant" && item.runId === run.id),
    )
  );
}

/**
 * Where the foot's block of a finished run with no message on the page moves, whole and unchanged
 * (#1373): before the message of the next run on the page, when row order and ids alone settle
 * it. The run has a row of its own on the page; after the last of them comes, before any other
 * person's message, another run's row or a row naming no run, a message that another run on the
 * page answers. Between them are only rows no id ties to another run, such as its reply or a
 * compaction, and every other run with no message on the page has a row of its own there, so none
 * of them can be one of its turns. Null otherwise: the block stays at the foot, as it always was.
 */
export function earlierPlace(
  run: Run,
  transcript: Pick<Transcript, "items" | "runs">,
): string | null {
  const items = transcript.items;
  const others = transcript.runs
    .filter((other) => other !== run)
    .map((other) => ({ run: other, calls: callIds(other) }));
  const othersRow = (item: TranscriptItem) =>
    others.some(
      (other) => other.run.anchorItemId === item.id || ownRow(other.run, other.calls, item),
    );
  const placedOnPage = (other: Run) =>
    other.state === "queued" ||
    other.state === "cancelled" ||
    (other.anchorItemId !== null && items.some((item) => item.id === other.anchorItemId)) ||
    items.some((item) => ownRow(other, callIds(other), item));
  if (!others.every((other) => placedOnPage(other.run))) return null;
  const calls = callIds(run);
  const own = items.flatMap((item, at) => (ownRow(run, calls, item) ? [at] : []));
  if (own.length === 0) return null;
  for (const item of items.slice(own[0], own.at(-1)! + 1)) {
    if (ownRow(run, calls, item)) continue;
    if (othersRow(item) || item.runless === true) return null;
  }
  for (const item of items.slice(own.at(-1)! + 1)) {
    if (othersRow(item))
      return item.role === "user" && others.some((other) => other.run.anchorItemId === item.id)
        ? item.id
        : null;
    if (item.role === "user" || item.runless === true) return null;
  }
  return null;
}

/**
 * The first row after a run's message that starts another run, such as a routine's or another
 * bot's message queued behind it, whatever that run's state (#2485): the run's live block ends
 * above it, after the run's own rows. Null where none follows, the run's message is not on the
 * page, or that row is not a message the conversation draws endings before.
 */
export function nextRunRow(
  run: Run,
  transcript: Pick<Transcript, "items" | "runs">,
): string | null {
  const at = rowAt(transcript.items, run.anchorItemId);
  if (at < 0) return null;
  const starts = new Set(
    transcript.runs.filter((each) => each !== run).map((each) => each.anchorItemId),
  );
  const next = transcript.items.slice(at + 1).find((item) => starts.has(item.id));
  return next?.role === "user" ? next.id : null;
}

/**
 * Steers the gateway accepted into `run` that history does not hold yet, drawn as bubbles: the
 * run's ending is drawn under them, in the foot, until history holds them (#1244). A steer is the
 * run's while it is an alias of the run (through a rename, `queueAliases`), or once the gateway
 * said it joined it; one that became a run of its own is not.
 */
export function steersOutside(run: Run, transcript: Transcript): OutgoingMessage[] {
  const alias = (id: string) => {
    const target = transcript.steerAliases[id];
    return target === undefined ? null : (transcript.queueAliases[target] ?? target);
  };
  return outgoingBubbles(transcript).filter(
    (message) =>
      message.mode === "steer" &&
      message.status === "sent" &&
      !transcript.runs.some((each) => each.id === message.id) &&
      (alias(message.id) === run.id || (message.steer === "joined" && message.runId === run.id)),
  );
}

/**
 * How a finished run ended, when the transcript says more than its text. A stop is this
 * client's only when its own Stop of that run stands (`stopRequestedAt`, cleared when the gateway
 * refused it; a typed `/stop` marks the exact runs its answer names).
 */
export function endingOf(
  run: Run,
  _transcript?: Transcript,
  connection?: EngineConnection,
): RunEnding | null {
  if (run.state === "completed" && run.finishedBeforeStop) return { kind: "finished-before-stop" };
  if (neverStarted(run)) return { kind: "not-started" };
  if (run.state === "stopped") {
    if (!run.outcomeKnown) return run.stopRequestedAt !== null ? { kind: "stop-unknown" } : null;
    if (run.turnLimit !== undefined && run.turnLimit > 0)
      return { kind: "turn-limit", minutes: run.turnLimit };
    return {
      kind: "stopped",
      after: runDuration(run),
      elsewhere: run.stopRequestedAt === null,
      // 0: the automatic stop failed, so this stop is not the timeouts'.
      timeouts: run.stoppedForTimeouts ? run.stoppedForTimeouts : null,
      followUp: run.stoppedAsFollowUp === true,
    };
  }
  if (run.state === "failed") {
    const beforeRun = neverRan(run);
    const cause = beforeRun ? notRunCause(run.error?.message) : null;
    if (run.ending?.timeoutPhase && cause?.kind !== "computer-use-timeout")
      return { kind: "gateway-timeout", reason: run.error?.message ?? null };
    if (beforeRun) return { kind: "not-run", cause };
    return {
      kind: "failed",
      reason:
        run.error?.message ||
        (connection?.engine === true ? "No reason was given." : "The gateway gave no reason."),
    };
  }
  return null;
}

/**
 * A terminal run's reply is shown from the engine only until history holds its message, and its
 * reply's row where that row's place is known (`replyAwaited`).
 */
export function heldByEngine(run: Run, transcript: Transcript): boolean {
  return (
    (run.messageId !== null && transcript.outbox.some((message) => message.id === run.messageId)) ||
    replyAwaited(run, transcript.items)
  );
}

/**
 * A reply the engine holds was cut off, and no stop note says so: not complete when its run
 * stopped or failed.
 */
export function replyCutOff(
  run: Pick<Run, "state" | "textComplete" | "outcomeKnown" | "turnLimit">,
): boolean {
  return (
    !run.textComplete &&
    (run.state === "stopped" || run.state === "failed") &&
    !stopNoteSaysCut(run)
  );
}

/**
 * Where a finished run that history holds draws its ending (#1244): before the item `at` (null:
 * last), or in the foot under the steers of it history doesn't hold yet (`foot`, non-empty); and,
 * either way, the row of it the ending speaks for (`cutRow`).
 */
export function historyEnding(
  run: Run,
  transcript: Transcript,
): { at: string | null; foot: OutgoingMessage[]; cut: ReturnType<typeof cutRow> } {
  const at = endingPlace(run, transcript);
  return { at, foot: steersOutside(run, transcript), cut: cutRow(run, transcript.items, at) };
}

/** A bot's name from one of its session keys (`agent:<bot>:…`), or the key's bot id. */
export function botOfSession(bots: readonly Pick<Bot, "id" | "name">[], key: string): string {
  const id = /^agent:([^:]+):/.exec(key)?.[1] ?? key;
  return bots.find((each) => each.id === id)?.name ?? id;
}

/** Each of `each` once, in the order it first comes, with how often it does. */
function counted(each: readonly string[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const one of each) times.set(one, (times.get(one) ?? 0) + 1);
  return times;
}

/** A bot stopped with a run: its name, and how many of its runs were when more than one. */
const withRuns = (name: string, runs: number) => (runs === 1 ? name : `${name} (${runs} runs)`);

/** "a, b and c". */
function listed(words: string[]): string {
  return words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

export const stopFailure = (bot: string, refusal: string | null) =>
  refusal === null
    ? {
        title: `${bot} may still be working.`,
        reason: "Clawtrate couldn't confirm that it stopped.",
      }
    : { title: `Couldn't stop ${bot}.`, reason: refusal };

/**
 * The notice of a Stop of `run` that didn't go through (#1313), or null. Its id is that one
 * refusal's, by when it came: once it is dismissed, the next one is said, also in the same words.
 */
export function stopNotice(run: Run, bot: string) {
  if (!run.stopError) return null;
  return {
    id: `${run.id}:${run.stopErrorAt ?? ""}:${run.stopError}`,
    ...stopFailure(bot, run.stopUnconfirmed ? null : run.stopError),
  };
}

/**
 * The lines under a stop's note: every helper run and bot run the gateway reported stopped with
 * the run, each recipient whose stop it refused or did not answer, and each message whose delivery
 * is not known (F-298). No process is named: the gateway does not say which run started one.
 */
export function stoppedWithLines(run: Run, nameOf: (sessionKey: string) => string): string[] {
  if (run.handoffs) return handoffWords(handoffLines(run.handoffs, nameOf));
  const also = run.stoppedWith;
  if (!also) return [];
  const lines: string[] = [];
  const stopped: string[] = [];
  if (also.helpers > 0)
    stopped.push(also.helpers === 1 ? "1 helper run" : `${also.helpers} helper runs`);
  for (const [name, runs] of counted(also.bots.map(nameOf))) stopped.push(withRuns(name, runs));
  if (stopped.length > 0) lines.push(`Also stopped: ${listed(stopped)}.`);
  for (const key of also.refused)
    lines.push(`The gateway refused to stop ${nameOf(key)}'s run for this message.`);
  for (const key of also.unanswered)
    lines.push(`${nameOf(key)}'s run for this message may still be going: its stop got no answer.`);
  for (const key of also.uncertain)
    lines.push(`The message to ${nameOf(key)} may or may not have been delivered.`);
  for (const key of also.followUps)
    lines.push(
      `Then stopped: the turn the gateway started here on its own once ${nameOf(key)}'s run was stopped.`,
    );
  if (also.omitted > 0)
    lines.push(
      `${also.omitted} more ${also.omitted === 1 ? "run was" : "runs were"} asked to stop, not listed here.`,
    );
  return lines;
}

/**
 * On the engine, the lines for the runs a run's messages to other bots started, each as the
 * engine's record says what a person's Stop did to it. Under a stopped run's note (`source`
 * `stopped`), the confirmed stops come first, together on one line ("Also stopped: …"), then
 * each other outcome on a line of its own. Beside a run that completed or failed instead (`ended`),
 * each run has its own line, the confirmed stops first, each saying that run stopped, and nothing
 * says the run itself was stopped. Within each group the runs are in the order they were started. Each
 * run is the task it started, so two of one bot's are two runs. `nameOf` takes a bot id; a bot with
 * no name there is "another bot", never its id.
 */
export function handoffLines(
  handoffs: NonNullable<Run["handoffs"]>,
  nameOf: (id: string) => string | null | undefined,
  source: "stopped" | "ended" = "stopped",
): HandoffLine[] {
  const name = (id: string, first: boolean) =>
    nameOf(id)?.trim() || (first ? "Another bot" : "another bot");
  const confirmed = handoffs.filter((each) => each.stop === "stopped");
  const lines: HandoffLine[] = [];
  if (source === "stopped" && confirmed.length > 0) {
    lines.push({
      stopped: [...counted(confirmed.map((each) => each.botId))].map(([botId, runs]) => ({
        botId,
        text: withRuns(name(botId, false), runs),
      })),
    });
  }
  const others = handoffs.filter((each) => each.stop !== "stopped");
  for (const { taskId, botId, stop } of source === "stopped" ? others : [...confirmed, ...others]) {
    const say = (text: string) => lines.push({ text, stop, taskId, botId });
    if (stop === "stopped") say(`${name(botId, true)}'s run for this message stopped.`);
    if (stop === "pending") say(`Asked ${name(botId, false)} to stop.`);
    if (stop === "cancelled")
      say(`Cancelled ${name(botId, false)}'s run for this message before it started.`);
    if (stop === "finished") say(`${name(botId, true)}'s run for this message had already ended.`);
    if (stop === "refused") say(`Couldn't stop ${name(botId, false)}'s run for this message.`);
    if (stop === "uncertain")
      say(`Couldn't confirm whether ${name(botId, false)}'s run for this message stopped.`);
  }
  return lines;
}

/** The lines as words: the confirmed stops' line joined as a sentence. */
export function handoffWords(lines: readonly HandoffLine[]): string[] {
  return lines.map((line) =>
    "stopped" in line
      ? `Also stopped: ${listed(line.stopped.map((each) => each.text))}.`
      : line.text,
  );
}

/**
 * One handoff line: the confirmed stops together ("Also stopped: …"), each bot once with its words
 * and its id, or one run's outcome, as the engine's record says it, with its words, its task and its
 * bot's id. The task tells two runs of one bot apart; it is never shown.
 */
export type HandoffLine =
  | { stopped: { botId: string; text: string }[] }
  | { text: string; stop: HandoffStop; taskId: string; botId: string };

/**
 * A steer of a stopped run left for the gateway and never showed as taken in: the gateway may
 * still run it. Its parent as Stop found it: a send that got no answer names it only by alias.
 */
export function steersMayRun(run: Run, transcript: Transcript): boolean {
  return transcript.outbox.some(
    (message) =>
      (message.runId === run.id || transcript.steerAliases[message.id] === run.id) &&
      message.mode === "steer" &&
      message.leftAt !== null &&
      message.steer === undefined,
  );
}

/** An ending the failed-turn card says: a failure, a time limit, or a message the gateway couldn't run. */
export type TurnErrorEnding = Exclude<
  RunEnding,
  { kind: "stopped" | "stop-unknown" | "finished-before-stop" }
>;

/** A failed turn's line when its reason is only in Details; left out where it is in view (#3339). */
export const REASON_UNDER_DETAILS = "The reason is under Details.";
const SHORT_REASON_MAX_CHARS = 160;
/** A path, or a system's error code: the system's words, which say nothing a person can use. */
const SYSTEM_WORDS =
  /(?:^|[\s'"(])(?:\/[^\s/]+\/|[A-Za-z]:\\)|\bE(?:ACCES|PERM|NOENT|NOTDIR|NOSPC|DQUOT|ROFS|IO|BUSY|MFILE|NFILE|AGAIN|INVAL|LOOP|PIPE|CONN[A-Z]+|TIMEDOUT|NOTFOUND|(?:HOST|NET)UNREACH)\b/;

/**
 * What is under Details, for the card to say itself, as the routine's page says it; null for one
 * that is long, or has a program's data or markup or the system's own words in it, which stays there.
 */
export function shortReason(details: string | null): string | null {
  const text = details?.trim() ?? "";
  return text === "" ||
    text.length > SHORT_REASON_MAX_CHARS ||
    /\{|<[a-z!/]/i.test(text) ||
    SYSTEM_WORDS.test(text)
    ? null
    : text;
}

/**
 * On the engine, a failure whose message is the engine's line, saying what to do instead: a
 * conversation too long to go on, a rule the bot's agent can't be held to, or a program that ended
 * and may have the message. The program's own words, or that line again, are beside it.
 */
const saysWhatToDo = (run: Pick<Run, "error">): boolean =>
  (run.error?.kind === "other" || run.error?.kind === "process-ended") &&
  run.error.detail !== undefined;

/**
 * The words of a program that never reached its model's provider: a system's code for a name not
 * found or a network with no way there (Claude Code: "Can't reach the API server … (ENOTFOUND)"),
 * or Codex's own "Connection failed: …". A connection refused or reset was answered, and is neither.
 */
const NOT_REACHED =
  /\b(?:ENOTFOUND|EAI_AGAIN|ENETDOWN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT)\b|^Connection failed:/;

/** Why a usage-limited run stopped, where no used-up card says it: its free models, for now. */
export const usageLimitReason = ({ free, resetsAt, message }: NonNullable<Run["error"]>): string =>
  free && resetsAt === undefined ? message : RUNS_ON_WORDS.turnUsageLimit;

/** The summary a failed turn shows on both clients. The gateway's or program's words are in Details. */
export function failedTurnReason(
  run: Pick<Run, "error">,
  reason: string,
  connection?: EngineConnection,
): string {
  const engine = connection?.engine === true;
  // On the engine its record's kind says first; the program's words only where it says no more.
  if (engine) {
    if (saysWhatToDo(run)) return run.error!.message;
    switch (run.error?.kind) {
      case "busy":
        return "Try again in a moment.";
      case "process-ended":
        return "The agent program stopped before the turn finished.";
      case "usage-limit":
        return usageLimitReason(run.error);
      case "not-found":
        return `The agent program isn't on ${machineName(connection)}.`;
      case "not-signed-in":
        return `The agent program isn't signed in on ${machineName(connection)}.`;
      case "auth-required":
        return "This model needs a sign-in with its provider.";
      case "other":
        if (NOT_REACHED.test(reason))
          return `Couldn't reach the model's provider. Check the internet connection on ${machineName(connection)}.`;
    }
  }
  const known = run.error?.reason ?? reasonFromWords(reason);
  if (known) return ATTEMPT_FAILURE_WORDS[known];
  if (reason.startsWith("No answer was returned.")) return "No answer was returned.";
  if (/^The model provider is overloaded\./.test(reason))
    return "The model provider is overloaded.";
  if (/^(?:The connection dropped\b|Connection error\b)/i.test(reason))
    return "The connection to the model's provider dropped.";
  // A refusal is the gateway's own classification: the engine records none.
  if (engine) return run.error?.message ? REASON_UNDER_DETAILS : "No reason was given.";
  return "The model's provider refused the request.";
}

/** Engine failure kinds whose card says to change something first: the same send fails again. */
const CHANGE_FIRST = new Set([
  "model-refused",
  "not-found",
  "not-signed-in",
  "auth-required",
  "choice-needed",
  "home-changed",
]);

/** What Try again sends: the message again, the copy the host holds, or its words. */
export type Resend = Extract<NonNullable<RetryPlan>, { kind: "again" | "retained" | "text" }>;

function turnLimitReason(engine: boolean, limitPage?: string) {
  if (limitPage !== undefined)
    return engine
      ? `Clawtrate stopped it at the time limit set in Settings › ${limitPage}. ${GO_ON}`
      : `Clawtrate stopped it at the time limit set in Settings › General, and the gateway confirmed. ${GO_ON}`;
  return engine
    ? "Clawtrate stopped this reply."
    : `The gateway confirmed that Clawtrate stopped this reply. ${GO_ON}`;
}

/**
 * What the failed-turn card says, and what its Try again sends (section 17; #663, #686): its title
 * and reason, a message the gateway couldn't run in plain words (`notRun`), whether it happened on
 * the previous attempt too, and the not-run retry already on its way (`retried`).
 */
export function turnErrorOf(
  run: Run,
  ending: TurnErrorEnding,
  transcript: Transcript,
  taskKey: string,
  bot: string,
  /** On the engine: its own words, and its limit stopped it, set now perhaps to another length. */
  connection?: EngineConnection,
  /** A caller without a Change the limit button supplies the page to name instead. */
  limitPage?: string,
) {
  const engine = connection?.engine === true;
  // No message is known to have started it: said to be for an earlier one, with no Try again.
  const earlier = forEarlierMessage(run, transcript);
  const instead =
    engine && (ending.kind === "failed" || ending.kind === "not-run") && saysWhatToDo(run);
  const words =
    ending.kind === "not-run" || ending.kind === "not-started"
      ? notRunWords(ending, bot, earlier, connection)
      : null;
  const notRun = words && instead ? { ...words, reason: run.error!.message, ways: [] } : words;
  // A message the gateway couldn't run while the task was still being set up is a race of its own
  // (#1314): a second one is no sign that sending again won't help, and says the same.
  const repeated =
    ending.kind === "not-run" &&
    ending.cause?.kind !== "still-setting-up" &&
    ending.cause?.kind !== "passing-fault" &&
    repeatedNotRun(run, transcript.runs, transcript.items);
  const cause = ending.kind === "not-run" ? ending.cause : null;
  const busy = engine && ending.kind === "failed" && run.error?.kind === "busy";
  // The app's own limit and the gateway's are worded apart: each says who ended the turn.
  const title = notRun
    ? notRun.title
    : ending.kind === "turn-limit"
      ? engine
        ? `${bot}'s turn reached the time limit`
        : `${bot}'s turn reached its ${ending.minutes} minute limit`
      : ending.kind === "gateway-timeout"
        ? `${bot}'s turn reached the gateway's time limit`
        : failedTurnTitle(bot, earlier);
  const retry = retryPlan(run, transcript);
  const sentAgain = notRun ? resendOf(run, transcript, taskKey) : null;
  const resend: Resend | null =
    !sentAgain?.recorded &&
    (retry?.kind === "again" || retry?.kind === "retained" || retry?.kind === "text")
      ? retry
      : null;
  const reason = notRun
    ? !instead &&
      cause?.kind === "other" &&
      namesModel(cause) &&
      (repeated || !resend) &&
      !run.retryGatewayChanged
      ? "Choose another model for this bot."
      : (cause?.kind === "still-setting-up" || cause?.kind === "passing-fault") && resend
        ? `${notRun.reason} Try again.`
        : notRun.reason
    : ending.kind === "turn-limit"
      ? turnLimitReason(engine, limitPage)
      : ending.kind === "gateway-timeout"
        ? `The gateway ended the turn so it would not hang. ${GO_ON}`
        : ending.kind === "failed"
          ? failedTurnReason(run, ending.reason, connection)
          : null;
  const details =
    cause?.words ?? (ending.kind === "failed" && run.error?.message ? run.error.message : null);
  // The message is on its way again, or its send is recorded and speaks for itself: the
  // conversation shows that send, and no card (`resentCopies`).
  const resentAway = sentAgain?.away === true;
  // A not-run retry that left and has not settled as a failure.
  const sending = sentAgain?.sending === true;
  // Try again leads only where sending the same again can work (#3774).
  const retryLeads =
    !repeated &&
    reason !== "Choose another model for this bot." &&
    !instead &&
    !(engine && CHANGE_FIRST.has(run.error?.kind ?? ""));
  // The engine's line said again under Details says nothing the card doesn't: no Details then.
  const own = run.error?.detail ?? null;
  return {
    earlier,
    notRun,
    repeated,
    cause,
    title: busy ? ending.reason : title,
    retry,
    resend,
    sending,
    reason,
    details: busy ? own : instead ? (own === reason ? null : own) : details,
    resentAway,
    retryLeads,
  };
}

/**
 * The send again of a message the gateway couldn't run, under its key (`notRunRetryKey`): its
 * copy here, whether history or a run of it is recorded, and whether its own message is here to
 * be drawn (`away`): on its way from this device, or in history. A run of it alone, as another
 * device first learns of it, is not: the message would be left with nothing in its place.
 * Null for a run whose message ran.
 */
function resendOf(run: Run, transcript: Transcript, taskKey: string) {
  const ending = endingOf(run);
  if (ending?.kind !== "not-run" && ending?.kind !== "not-started") return null;
  const id = notRunRetryKey(taskKey, run.id);
  const copy = transcript.outbox.find((message) => message.id === id);
  const recorded = !copy && notRunRetryRecorded(transcript, id);
  // A copy that left and has not settled as a failure.
  const sending =
    copy !== undefined && !["failed", "unknown", "not-sent", "cancelled"].includes(copy.status);
  // Still going: one the gateway accepted with nothing in history since (`unconfirmed`) is drawn
  // as its own message, with its Retry and Delete.
  const going = sending && copy.status !== "unconfirmed" && copy.status !== "handled";
  const inHistory = transcript.items.some(
    (item) => item.idempotencyKey === id || item.idempotencyKey === `${id}:user`,
  );
  return { id, copy, recorded, sending, inHistory, away: going || inHistory };
}

/**
 * A message sent again for one the gateway couldn't run is drawn once. While the send again is on
 * its way or in history, the failed run draws nothing (`runs`) and the message's copy held here is
 * left out (`messages`). Once the send again is in history, history's row of the message is left
 * out too (`items`), and search finds the send again: the one kept is then the send again's, as
 * the gateway ran it, its reply and files are its own, and it sits where and when it went. Until
 * then that row stands for it, and the send again's copy here waits unseen. When it failed to go,
 * the failed message and its card are back. A message the person sent twice is two.
 */
export function resentCopies(transcript: Transcript, taskKey: string) {
  const runs = new Set<string>();
  const messages = new Set<string>();
  const items = new Set<string>();
  for (const run of transcript.runs) {
    const sent = resendOf(run, transcript, taskKey);
    if (!sent) continue;
    if (!sent.away) {
      if (sent.copy && !sent.sending) messages.add(sent.copy.id);
      continue;
    }
    runs.add(run.id);
    if (run.messageId) messages.add(run.messageId);
    const anchor = run.anchorKeyed
      ? transcript.items.find((item) => item.id === run.anchorItemId)
      : undefined;
    if (anchor?.role !== "user") continue;
    if (sent.inHistory) items.add(anchor.id);
    else messages.add(sent.id);
  }
  return { runs, messages, items };
}

/**
 * The transcript without the rows its failed runs' cards say (`saidErrorRows`), nor a message's
 * failed copy its send again stands for (`resentCopies`), for search.
 */
export function withoutSaidErrors(transcript: Transcript): Transcript {
  const said = saidErrorRows(transcript);
  const resent = resentCopies(transcript, transcript.sessionKey).items;
  return {
    ...transcript,
    items: transcript.items.filter((item) => !said.has(item.id) && !resent.has(item.id)),
  };
}

/**
 * The transcript as the conversation draws it on the engine: a bot's question is a card only while
 * it is open. Answered, the person's answer stands in its place as their own message, under the
 * question (`TranscriptItem.answers`); skipped or closed, it leaves nothing. An approval drawn as a
 * question card keeps its card. The same transcript elsewhere, and on a gateway. With `keepsPrivate`,
 * a private answer, which no message has, keeps its card, which says what became of it.
 */
export function withOpenQuestions(
  transcript: Transcript,
  engine: boolean,
  keepsPrivate = false,
): Transcript {
  if (!engine) return transcript;
  const questions = transcript.questions.filter(
    (card) =>
      card.status === "pending" ||
      (card.raw as { kind?: unknown } | null)?.kind !== "question" ||
      (keepsPrivate &&
        card.status === "answered" &&
        card.delivery !== undefined &&
        card.delivery !== "not-given"),
  );
  return questions.length === transcript.questions.length
    ? transcript
    : { ...transcript, questions };
}

/**
 * Why a restart didn't carry a run on, from the record's reasons alone:
 * "its model and folder changed while the engine was off", "its time limit passed while the engine
 * was off", "the engine restarted three times in five minutes", joined with "and". `withPrefix`
 * reads it as "Not resumed: …", for a run whose message never reached its agent; without, as a
 * sentence of its own, for work whose outcome is unknown. Undefined for no reason.
 */
export function recoveryReasonLine(
  reasons: readonly RecoveryReason[] | undefined,
  withPrefix: boolean,
): string | undefined {
  if (reasons === undefined || reasons.length === 0) return undefined;
  const names: Partial<Record<RecoveryReason, string>> = {
    model: "model",
    account: "account",
    folder: "folder",
  };
  const moved = reasons.flatMap((reason) => names[reason] ?? []);
  const off = [
    ...(moved.length > 0 ? [`its ${joinedWithAnd(moved)} changed`] : []),
    ...(reasons.includes("time-limit") ? ["its time limit passed"] : []),
  ];
  const clauses = [
    ...(off.length > 0 ? [`${off.join(" and ")} while the engine was off`] : []),
    ...(reasons.includes("restarts") ? ["the engine restarted three times in five minutes"] : []),
  ];
  if (clauses.length === 0) return undefined;
  const said = clauses.join(", and ");
  return withPrefix ? `Not resumed: ${said}.` : `${said[0]!.toUpperCase()}${said.slice(1)}.`;
}

/** "a", "a and b", "a, b and c". */
function joinedWithAnd(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** How a run that ended part way goes on: with the person's next message. */
export const GO_ON = "Send a message to pick up where it left off.";

/** What a run's restart note says, from its recovery alone: its lines, and what it offers. */
export type RestartNote = {
  kind: "not-resumed" | "unknown" | "waiting" | "resumed";
  /** The note's first line, bold; none for a run waiting on its question, which says nothing. */
  title: string;
  /** Its further lines, each a sentence. */
  lines: string[];
  /** Try again, which sends the run's own message: only for a run whose message never reached its agent. */
  sendAgain: boolean;
  /** Review work, which takes the person to the last affected action or partial answer. */
  review: boolean;
  /** `GO_ON` stands under it for whoever can write there: it began, and nothing sends it again. */
  goesOn?: true;
};

/**
 * A run's restart note, from the record (`Run.recovery`), never from words; undefined for a run with
 * none, which an earlier engine's restart stop (`restarted` alone) draws as it did.
 */
export function restartNoteOf(run: Run, bot: string): RestartNote | undefined {
  const recovery = run.recovery;
  if (recovery === undefined) return undefined;
  switch (recovery.outcome) {
    case "resumed":
      return {
        kind: "resumed",
        title: `${bot} picked up where it left off after the engine restarted.`,
        lines: [],
        sendAgain: false,
        review: false,
      };
    case "waiting":
      // Its question's card, answerable, and the bar that says it asked, say it all.
      return { kind: "waiting", title: "", lines: [], sendAgain: false, review: false };
    case "not-resumed": {
      const reason = recoveryReasonLine(recovery.reasons, true);
      return {
        kind: "not-resumed",
        title: `${bot} stopped when Clawtrate restarted.`,
        lines: reason === undefined ? [] : [reason],
        sendAgain: true,
        review: false,
      };
    }
    case "unknown": {
      const reason = recoveryReasonLine(recovery.reasons, false);
      return {
        kind: "unknown",
        title: `${bot} couldn't continue after the engine restarted.`,
        lines: [
          ...(recovery.action === true ? ["Check whether the last action finished."] : []),
          ...(reason === undefined ? [] : [reason]),
        ],
        sendAgain: false,
        review: recovery.target !== undefined,
        goesOn: true,
      };
    }
  }
}
