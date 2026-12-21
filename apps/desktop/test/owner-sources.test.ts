// The second guard on what the host keeps works on the source, not on live
// objects: every collection that can outlive the call that made it (a
// `new Map`, `Set`, `WeakMap` or `WeakSet`, an array, or one a factory call
// makes, kept in a class field, at module level, or in a variable a
// later-running function captures, directly or inside a plain object)
// must be either a field the retention registry names (`owners.ts`) or on the
// allowlist below, each entry with its bound or its lifetime in one line.
// `owner-scan.ts` finds them. A false alarm is the intended cost: it adds a line here.

import { ownerClassFields } from "@clawtrate/core";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scan, scanFile, scanText } from "./owner-scan.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
/** The engine, and the hosts that hold its bridge. */
const SCANNED = [
  "packages/core/src",
  "apps/desktop/src/web-host",
  "apps/desktop/src/main",
  "apps/desktop/src/engine",
];

/** Collections kept outside the registry's fields: why each one is bounded. */
const ALLOWED: Record<string, string> = {
  // Static: built once from constants, never grown.
  "packages/core/src/claude-code.ts:CLAUDE_PLANS": "static, the plan names Claude Code reports",
  "packages/core/src/starter-bots.ts:STARTER_BOTS":
    "static, the four starter bots first setup offers",
  "packages/core/src/des.ts:IP": "static, DES's initial permutation",
  "packages/core/src/des.ts:FP": "static, DES's final permutation",
  "packages/core/src/des.ts:E": "static, DES's expansion",
  "packages/core/src/des.ts:P": "static, DES's round permutation",
  "packages/core/src/des.ts:PC1": "static, DES's first key permutation",
  "packages/core/src/des.ts:PC2": "static, DES's second key permutation",
  "packages/core/src/des.ts:SHIFTS": "static, DES's key shifts",
  "packages/core/src/des.ts:S": "static, DES's eight S-boxes",
  "packages/core/src/bounds.ts:NO_POOLS": "static, empty and frozen by type, never grown",
  "packages/core/src/bounds.ts:EMPTY_BEFORE": "static, empty and frozen by type, never grown",
  "packages/core/src/memory.ts:ROOT_MEMORY": "static, two workspace filenames",
  "packages/core/src/bot-profile.ts:INSTRUCTION_FILES": "static, two workspace filenames",
  "packages/core/src/instructions.ts:SHORTEN_STEPS":
    "static, the five share steps for instructions over the save limit",
  "packages/core/src/diagnostics-bot.ts:WORDS":
    "static, the gateway's fixed sentences for each failure reason",
  "packages/core/src/diagnostics.ts:HELP_CHECK_IDS": "static, the six checks of Get help",
  "packages/core/src/connect-errors.ts:NAMED_CONNECT_CODES":
    "static, the pinned protocol's connect codes",
  "packages/core/src/connect-errors.ts:SYSTEM_CONNECT_CODES":
    "static, the recognized system codes and their failure kinds",
  "packages/core/src/connect-errors.ts:STAGES": "static, the three stages an attempt reaches",
  "packages/core/src/connect-errors.ts:KINDS": "static, the eight kinds of failed attempt",
  "packages/core/src/diagnostics.ts:APPROVAL_CODES":
    "static, the six typed refusals that need approval again",
  "packages/core/src/diagnostics.ts:CHECKED_OPENCLAW_VERSIONS":
    "static, the OpenClaw versions this build was checked with",
  "packages/core/src/bot-name-write.ts:GATEWAY_PLACEHOLDERS":
    "static, the placeholder values the gateway ignores on an identity line",
  "packages/core/src/bot-name-write.ts:IDENTITY_LABELS":
    "static, the six labels the gateway reads as identity fields",
  "packages/core/src/bot-names.ts:PLACEHOLDERS": "static, the template's two name placeholders",
  "packages/core/src/bot-names.ts:QUIET_TOOLS":
    "static, the tools whose result is no outside content",
  "packages/core/src/bot-names.ts:FILE_TOOLS": "static, the file tools a source is named for",
  "packages/core/src/bot-names.ts:CONVERSATION_TOOLS":
    "static, the tools that return another conversation's history or results",
  "packages/core/src/bot-names.ts:NAME_WRITES": "static, the tools that write the name line",
  "packages/core/src/bot-names.ts:SOURCES": "static, the five sources a record entry may name",
  "packages/core/src/bot-names.ts:WHOSE":
    "static, the three classifications a record entry may hold",
  "packages/core/src/send-marker.ts:ABORT_WORDS": "static, the gateway's 43 stop words",
  "packages/core/src/send-marker.ts:MARKER_SENTENCES": "static, the marker's two sentences",
  "packages/core/src/task-names.ts:NAMING_MODELS":
    "static, the providers that name a task and their small models",
  "packages/core/src/task-names.ts:conversationSource>sections":
    "one call's messages of one history page the gateway answered, returned as one string",
  "packages/core/src/task-names.ts:conversationSource>chosen":
    "one call's choice among those messages, within 1000 characters, returned as one string",
  "packages/core/src/computer-node.ts:COMPUTER_CAPS": "static, the node's two capabilities",
  "packages/core/src/computer-node.ts:COMPUTER_COMMANDS": "static, the node's two commands",
  "packages/core/src/computer-node.ts:COMPUTER_ACTIONS": "static, the fifteen actions it declares",
  "packages/core/src/computer-node.ts:COMMON": "static, the four fields every action may carry",
  "packages/core/src/computer-node.ts:REFERENCES": "static, the contract's four window fields",
  "packages/core/src/computer-node.ts:NUMBERS": "static, the four coordinate fields",
  "packages/core/src/computer-node.ts:COUNTS": "static, the four whole-number fields",
  "packages/core/src/node/computer-hands.ts:helperHands>listeners":
    "who is told of the helper's end: the one running node, removed when it stops",
  "packages/core/src/node/computer-hands.ts:helperHands>waitingOn":
    "each helper process's own unanswered requests, weakly, gone with the process",
  "packages/core/src/node/computer-hands.ts:started>pending":
    "one helper process's unanswered requests, each removed on its answer, its 30 s limit or that process's end",
  "packages/core/src/openclaw-update.ts:UPDATE_PHASES": "static, the gateway's eight update phases",
  "packages/core/src/openclaw-update.ts:RUN_STATUSES": "static, the gateway's five run statuses",
  "packages/core/src/openclaw-update.ts:UPDATE_ASK_WAITS_MS":
    "static, the four waits between asks about a press whose answer was lost",
  "packages/core/src/openclaw-update.ts:SETTLED": "static, the five outcomes that are final",
  "packages/core/src/openclaw-update.ts:CANNOT_UPDATE":
    "static, the reason codes a gateway gives for not updating itself",
  "apps/desktop/src/main/mac-install.ts:RESULTS": "static, the helper's eight result lines",
  "apps/desktop/src/main/mac-install.ts:HELPER_STEPS": "static, the helper's eleven step names",
  "packages/core/src/approvals.ts:APPROVAL_KINDS": "static, three kinds",
  "packages/core/src/setup.ts:INSTALL_OPENCLAW_VERSIONS":
    "static, the OpenClaw versions setup installs or has installed",
  "packages/core/src/origins.ts:OTHER_TOOL_VIA":
    "static, the gateway's five createdVia values for other tools",
  "packages/core/src/origins.ts:OTHER_TOOL_CLASS":
    "static, the gateway's eleven route classes of other surfaces",
  "packages/core/src/computer.ts:BUSY_REASONS": "static, the plugin's five busy codes",
  "packages/core/src/computer-words.ts:SCREEN_CONTROL_STEPS":
    "static, the four steps that turn on screen control",
  "packages/core/src/desktop.ts:VIEW_ONLY_MESSAGES":
    "static, the RFB client messages a watching viewer may send",
  "packages/core/src/stop-words.ts:STOP_NOW": "static, the three ways of typing Stop now",
  "packages/core/src/file-paths.ts:FILE_TOOLS": "static, four tool names",
  "packages/core/src/file-paths.ts:CHANGE_TOOLS": "static, three tool names",
  "packages/core/src/file-paths.ts:COMMAND_TOOLS": "static, one tool name",
  "packages/core/src/action-words.ts:MEDIA.image_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:MEDIA.video_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:MEDIA.music_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:SCHEDULE.weekdays": "static, the seven weekday names",
  "packages/core/src/actions.ts:ARG_KEYS": "static, the argument keys the reading reads",
  "packages/core/src/file-paths.ts:filePathsOf>paths":
    "one call's paths, at most `MAX_STEP_PATHS`, returned to the caller",
  "packages/core/src/files.ts:TASK_PICTURE_TYPES": "static, five media types",
  "packages/core/src/mapping.ts:NOT_FILES": "static, six block types that are never a file",
  "packages/core/src/mapping.ts:KNOWN_FILES": "static, three block types that hand a file over",
  "packages/core/src/mapping.ts:RUN_STATE_FIELDS":
    "static, the two run-state fields of a session row",
  "packages/core/src/not-run.ts:PREFIXES":
    "static, three patterns the gateway puts before a reason",
  "packages/core/src/pictures.ts:SIGNATURES.image/png": "static, one byte signature",
  "packages/core/src/pictures.ts:SIGNATURES.image/jpeg": "static, one byte signature",
  "packages/core/src/pictures.ts:SIGNATURES.image/gif": "static, two byte signatures",
  "packages/core/src/pictures.ts:SIGNATURES.image/webp": "static, one byte signature",
  "packages/core/src/files.ts:PICTURE_EXTENSIONS": "static, nine extensions",
  "packages/core/src/files.ts:AUDIO_EXTENSIONS": "static, nine extensions",
  "packages/core/src/files.ts:VIDEO_EXTENSIONS": "static, six extensions",
  "packages/core/src/files.ts:SCRIPT_EXTENSIONS": "static, four extensions",
  "packages/core/src/files.ts:DOCUMENT_EXTENSIONS": "static, twenty-three extensions",
  "packages/core/src/handed-files.ts:KINDS":
    "static, the three kinds of artifact the task's file list keeps (file, audio, video)",
  "packages/core/src/approvals.ts:DECISIONS": "static, three decisions",
  "packages/core/src/actions.ts:T3_CODE_TOOLS": "static, T3 Code's seven tool names",
  "packages/core/src/client.ts:CLIENT_CAPS": "static, one cap",
  "packages/core/src/client.ts:APPROVAL_CAPS": "static, three caps",
  "packages/core/src/client.ts:APPROVAL_SOURCES": "static, three list readers",
  "packages/core/src/client.ts:OFFER_ANSWERS": "static, the five answers to the full-control offer",
  "packages/core/src/runs.ts:TERMINAL_RUN_STATES": "static, the terminal run states",
  "packages/core/src/runs.ts:TIMEOUT_PHASES": "static, five phases",
  "packages/core/src/runs.ts:HARD_TIMEOUT_PHASES": "static, three phases",
  "packages/core/src/approval-refusals.ts:REFUSED_DECISION_ANSWERS":
    "static, the six answers that establish a decision was not applied",
  "packages/core/src/approval-refusals.ts:LEGACY": "static, two method names",
  "packages/core/src/runs.ts:UNORDINARY_QUESTION_FIELDS":
    "static, the eight question fields the ordinary card cannot show",
  "packages/core/src/scopes.ts:READ_SCOPES": "static, one scope",
  "packages/core/src/scopes.ts:INTERACTIVE_SCOPES": "static, four scopes",
  "packages/core/src/scopes.ts:ADMIN_SCOPES": "static, five scopes",
  "packages/core/src/scopes.ts:FULL_SCOPES": "static, six scopes",
  "packages/core/src/accounts-engine.ts:CERTAIN_REFUSALS": "static, seven error codes",
  "packages/core/src/accounts.ts:KIND_RECORDS": "static, the four kinds Clawtrate records",
  "packages/core/src/accounts.ts:SIGN_IN_BILLING":
    "static, the gateway's sign-ins known to be a plan or per token",
  "packages/core/src/machines.ts:NODE_APPROVALS_COMMANDS": "static, two command names",
  "packages/core/src/machines.ts:DEFAULTS_CHOICES":
    "static, the four choices of a machine's defaults",
  "packages/core/src/machines.ts:KNOWN_HOSTS": "static, the four exec hosts",
  "packages/core/src/machines.ts:PLACEMENT_PARTS": "static, the five parts of a bot's placement",
  "packages/core/src/machines.ts:readMachines>places":
    "one read's command place per listed bot, at most `MAX_BOTS`, gone when it returns",
  "packages/core/src/bot-copy.ts:COPY_ITEMS": "static, the four items Duplicate can copy",
  "packages/core/src/bot-copy.ts:COPY_ROWS": "static, the eleven rows of a copy",
  "packages/core/src/bot-copy.ts:sourceValues>wanted":
    "one copy's settings to write, at most six, gone when it returns",
  "packages/core/src/bridge.ts:COPY_STATUSES": "static, the five words a copy's row can have",
  "packages/core/src/bridge.ts:THERMAL_STATES": "static, the five thermal states a Mac reports",
  "packages/core/src/bot-copy.ts:importBot>wanted":
    "one import's settings to write, at most four, gone when it returns",
  "packages/core/src/bot-file.ts:PICTURE_TYPES": "static, the four picture types a file can carry",
  "packages/core/src/bot-file.ts:TOP_FIELDS": "static, a Clawtrate file's four fields",
  "packages/core/src/bot-file.ts:BOT_FIELDS": "static, the six fields of a file's bot",
  "packages/core/src/bot-file.ts:FILE_FIELDS": "static, the two instruction files a file can hold",
  "packages/core/src/bot-copy.ts:COPIED_LIMITS.tools.byProvider":
    "static, the fixed list's shape for a tool policy by provider",
  "packages/core/src/bot-copy.ts:COPIED_LIMITS.tools.codeMode":
    "static, the fixed list's three shapes of code mode",
  "packages/core/src/bot-copy.ts:COPIED_LIMITS.tools.swarm":
    "static, the fixed list's two shapes of swarm",
  "packages/core/src/bot-copy.ts:retryBotCopy>values.files":
    "an import's retry, which writes no file: always empty, gone when it returns",
  "packages/core/src/accounts-engine.ts:complete>missing":
    "one creation's steps that did not land, at most four, gone when it returns",
  "packages/core/src/accounts-engine.ts:complete>errors":
    "the words for those steps, one each, gone when it returns",
  "packages/core/src/accounts-engine.ts:readAll>sent":
    "one accounts read's number per listed bot, as its request was sent, at most `MAX_BOTS`, gone when it returns",
  "packages/core/src/accounts-engine.ts:readViews>views":
    "one accounts read's view per listed bot, at most `MAX_BOTS`, gone when it returns",
  "packages/core/src/accounts-engine.ts:writeModel>paths":
    "one model write's replaced paths, one, gone when it returns",
  "packages/core/src/scopes.ts:IMPLIED_BY_WRITE": "static, the scopes write implies",
  "packages/core/src/state-bounds.ts:SESSION_ROW_FIELDS": "static, the twenty-one fields read",
  "packages/core/src/state-bounds.ts:SESSION_ROW_IDS": "static, five field names",
  "packages/core/src/state-bounds.ts:TASK_MODEL_ROW_FIELDS": "static, four field names",
  // Static templates: initial or empty values inside plain objects, copied, never grown.
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.exec": "static, three decisions",
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.plugin": "static, two decisions",
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.system-agent": "static, two decisions",
  "packages/core/src/approvals.ts:NO_ATTEMPTS.inFlight": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.runs": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.outbox": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.questions": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.approvals": "static, an empty list copied on write",
  "packages/core/src/types.ts:initialScopeUpgrade.scopes": "static, an empty list copied on write",
  "packages/core/src/types.ts:initialConnectionState.scopes":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialConnectionState.requestedScopes":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.bots": "static, an empty list copied on write",
  "packages/core/src/device-approval.ts:initialDeviceRequests.requests":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.unroutedApprovals":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.creations": "static, an empty list copied on write",
  "packages/core/src/late-questions.ts:ON_ITS_WAY":
    "static, the outbox statuses still on their way",
  "packages/core/src/types.ts:initialState.openQuestions.open":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.computer.control":
    "static, an empty list copied on write",
  "packages/core/src/computer.ts:initialComputerState.control":
    "static, an empty list copied on write",
  "packages/core/src/computer.ts:readTabs>tabs":
    "one answer; the tabs it lists, cut to `MAX_COMPUTER_TABS` before they are kept in the pane",
  "packages/core/src/computer.ts:readNativeTabs>tabs":
    "one answer of the gateway's own route; the task's tabs it lists, cut to `MAX_COMPUTER_TABS` before they are kept in the pane",
  "packages/core/src/computer.ts:stopTask>sent.runIds":
    "the empty list while the stop is sent; the answer replaces it, never grows it",
  "packages/core/src/computer.ts:stopTask>stop.runIds":
    "one answer; the runs it names, cut to `MAX_STOPPED_RUNS` before they are kept in the pane",
  "packages/core/src/notifications.ts:createNotifier>told":
    "at most `MAX_REQUESTS_TOLD` requests told of, each with its engine and task, the oldest let go first; cleared on stop",
  "packages/core/src/notifications.ts:createNotifier>held":
    "at most `MAX_NOTICES_HELD` task keys with a timer and their notice each, until the timer fires or the task's status changes",
  "apps/desktop/src/main/notifications.ts:startNotifications>off":
    "at most `MAX_NOTIFICATIONS_OFF` bot ids of at most `MAX_NOTIFY_BOT_ID_CHARS` plus a 33-character home prefix, further switches refused",
  "apps/desktop/src/main/notifications.ts:startNotifications>tasks":
    "at most `MAX_TASK_NOTIFY_CHOICES` tasks' own settings, three ids of at most `MAX_NOTIFY_GATEWAY_ID_CHARS` and `MAX_NOTIFY_TASK_ID_CHARS` each; a new one beyond it is refused",
  "apps/desktop/src/main/notifications.ts:startNotifications>shown":
    "at most `MAX_NOTICES_SHOWN` notifications, the oldest that is up closed first; each goes when chosen, failed, closed or its request no longer waits, but on Windows a closed one stays as it stays in Action Center",
  "apps/desktop/src/main/notifications.ts:startNotifications>waiting":
    "at most `MAX_NOTICES_SHOWN` notices, the oldest dropped first, only while every one shown on Windows waits for its toast; one whose request no longer waits is dropped",
  "apps/desktop/src/main/notifications.ts:startNotifications>ending":
    "at most `MAX_REQUESTS_KEPT` notifications marked to close once made, the oldest let go first; each goes when made and closed, failed or closed, a home's when that home goes, and all at stop",
  "apps/desktop/src/main/notifications.ts:startNotifications>notifiers":
    "one notifier per home client, stopped and dropped when that home goes away or the host stops",
  "packages/core/src/routines.ts:BRIEF_READS": "static, the four kinds of records a brief can read",
  "packages/core/src/routines.ts:ROUTINE_SKIPS": "static, the four reasons an engine skips a run",
  "packages/core/src/routines.ts:ROUTINE_FAILURES": "static, the eleven kinds of failed run",
  "packages/core/src/routines.ts:initialRoutinesState.routines":
    "the empty list before the first read; the state replaces it, never grows it",
  "packages/core/src/accounts.ts:initialAccountsState.accounts":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.methods":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.keyProviders":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.models":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.modelsCut":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.bindings":
    "static, an empty list copied on write",
  "packages/core/src/accounts.ts:initialAccountsState.modelsRefused":
    "static, an empty list copied on write",
  "packages/core/src/gateway-settings.ts:SETTINGS_OWNED_ELSEWHERE":
    "static, the design's thirteen settings other parts of Clawtrate write",
  "packages/core/src/gateway-settings.ts:CLOSED_SUBTREES":
    "static, the three subtrees All OpenClaw settings never changes",
  "packages/core/src/gateway-settings.ts:REACH_SETTINGS":
    "static, the one setting outside them that decides who can reach OpenClaw",
  "packages/core/src/gateway-settings.ts:RELOAD_KINDS":
    "static, the three reload kinds OpenClaw answers",
  "packages/core/src/gateway-settings.ts:SENSITIVE_KEY_PATTERNS":
    "static, OpenClaw's seven key-name patterns for a secret",
  "packages/core/src/gateway-settings.ts:NOT_SENSITIVE_SUFFIXES":
    "static, OpenClaw's ten names that look like a secret and aren't",
  "packages/core/src/gateway-schema.ts:indexSchema>out":
    "one schema's settings, at most MAX_INDEXED_SETTINGS, kept by the engine (`schemaSettings`)",
  "packages/core/src/gateway-settings.ts:initialGatewaySettings.staged":
    "static, an empty list copied on write",
  "packages/core/src/gateway-settings.ts:patchFor>replacePaths":
    "one patch's arrays, at most the setting's value of MAX_SETTING_VALUE_CHARS",
  "packages/core/src/gateway-settings.ts:write>save.current":
    "an empty list in a save's record, bounded in the state by MAX_STAGED_SETTINGS",
  "packages/core/src/usage.ts:initialUsage.budgets": "static, an empty list copied on write",
  "packages/core/src/usage.ts:initialUsage.counts": "static, an empty list copied on write",
  "packages/core/src/usage.ts:initialUsage.limits.providers":
    "static, an empty list copied on write",
  // One read: what a usage report or a count gathers while it is read, returned and dropped.
  "packages/core/src/usage-engine.ts:inTurn>out":
    "one read: the answers of one batch of usage requests, returned to its caller",
  "packages/core/src/usage-engine.ts:sources>named":
    "one read: the runs the sending tasks' results name, dropped when the report is answered",
  // Values that go into the bounded state, captured only by an update that runs at once.
  "packages/core/src/client.ts:completeCreation>message.attachments":
    "the new outgoing message's files, empty; kept only in the outbox, under its bound",
  "packages/core/src/runs.ts:applyQuestionRequested>card.settledBy":
    "the new question card's settling records, empty; kept only in the card, under its bound",
  // Weak: an entry lives only as long as the object it is keyed by.
  "packages/core/src/client.ts:connectionWrites":
    "weak, keyed by the host storage shared by its clients",
  "packages/core/src/bounds.ts:bounded": "weak, keyed by retained objects",
  "packages/core/src/bounds.ts:draws": "weak, keyed by bounds, which are static",
  "packages/core/src/runs.ts:sizes": "weak, keyed by retained objects",
  "packages/core/src/runs.ts:saidRows": "weak, keyed by retained transcripts",
  "apps/desktop/src/main/index.ts:lastSentState":
    "weak, keyed by each window's contents, cleared when it commits a new document",
  "packages/core/src/bounds.ts:drawsOn>out":
    "static, one set of pool names per bound, kept in `draws`",
  // One call: made and dropped within one pure function.
  "packages/core/src/action-feed.ts:groupFeed>owner":
    "one call; the owner of each reasoning entry of the record being grouped",
  "packages/core/src/bounds.ts:walk>out":
    "one call; the trimmed copy of one list, returned in place of it or dropped",
  "packages/core/src/actions.ts:readableOf>rows": "one call; the rows of one opened card",
  "packages/core/src/actions.ts:readCache":
    "a WeakMap keyed by call objects: each entry goes when its call is no longer held",
  // Capped.
  "packages/core/src/bounds.ts:unknownKeys":
    "capped at `MAX_UNKNOWN_KEYS` (64) keys of 96 characters",
  // One read: kept while one list read is in flight, then dropped.
  "packages/core/src/client.ts:afterActivityOnce>steered":
    "transient, the held messages released as steers in one synchronous update, at most the task's outbox (16)",
  "packages/core/src/runs.ts:settleJoinedSteerRuns>joined":
    "one call; the steer ids of one task's ended runs, at most `MAX_RUN_LIST` × `MAX_STEERS_PER_RUN`, dropped when it returns",
  "packages/core/src/client.ts:keepLinkedRuns>linked":
    "one call; the run ids other followed tasks' sends name, at most `MAX_TRACKED_TASKS` × `MAX_LINKED_RUNS`, dropped when it returns",
  "packages/core/src/client.ts:backfillApprovalKind>pendingBefore":
    "one list read; the task's pending approvals, at most `MAX_PENDING_APPROVAL_COUNT`",
  "packages/core/src/client.ts:backfillApprovalKind>mine":
    "one list read; the bounded cards of that list that belong to the task",
  "packages/core/src/client.ts:backfillQuestions>pendingBefore":
    "one list read; the task's pending questions, at most `MAX_PENDING_QUESTIONS_PER_TASK`",
  "packages/core/src/client.ts:readRecipientRuns>historyIds":
    "one history read; the run ids that read established, at most 40 messages' runs, dropped when it returns",
  "packages/core/src/client.ts:readRecipientRuns>activeBefore":
    "one history read; the run ids active before it was asked, at most the named ids', dropped when it returns",
  "packages/core/src/client.ts:resumeUpgrade>granted":
    "one hello; the gateways named by the access waiters it grants, at most `MAX_ACCESS_WAITERS`, dropped once its identity answers",
  "packages/core/src/client.ts:botDeleteContext>listedUnder":
    "one delete; the bot each listed task is under as the delete is sent, at most `MAX_LISTED_TASKS`, dropped with the context",
  "packages/core/src/client.ts:readTranscript>settled":
    "one history read; its skill notes' verdicts, at most `MAX_SKILL_VERDICTS`, then the task's `skillVerdicts` value, counted there",
  "packages/core/src/client.ts:readRecipientRuns>inferred":
    "one history read; the run ids whose end that read does not establish, at most 40 messages' runs, dropped when it returns",
  // The renderer's side of the web bridge, in a browser tab, not the host.
  "packages/core/src/remote-bridge.ts:createRemoteBridge>listeners":
    "renderer; one per subscription, removed by its unsubscribe",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>pending":
    "renderer; commands awaiting an answer, each answered by the host or rejected when the socket closes",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>wanted":
    "renderer; the tasks the host accepted as open, at most `MAX_VIEWER_OPEN_TASKS`, plus opens in flight",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>reopenRefusals":
    "renderer; one per listener for refused reopens, removed by its unsubscribe",
  // Hosts.
  "apps/desktop/src/main/index.ts:startInterface>sessions":
    "one bridge session per open window, removed when it closes",
  "apps/desktop/src/main/index.ts:startInterface>handedSaves":
    "one save of a handed file at a time, keyed by its task and file, removed when that save ends",
  "apps/desktop/src/web-host/server.ts:<anonymous>>chunks":
    "one upload's body while it arrives, within its declared length, dropped at the deadline",
  "apps/desktop/src/web-host/server.ts:startWebHost>unasked":
    "one per open connection nothing was asked on yet, so never more than the server's open connections; removed at its first request or upgrade, or when it closes, and the host's close destroys the rest",
  "apps/desktop/src/engine/computer.ts:computerOnPort>retired":
    "weak keys disappear when the engine drops each session’s Stop callback",
  "apps/desktop/src/engine/scripted-agents.ts:openSession>turns":
    "the engine mode's scripted agent: one session's scripts, one a turn it starts, gone with the session",
  "apps/desktop/src/engine/scripted-agents.ts:SCRIPTED_TOOLS":
    "static, the nine made-up tools a scripted session says it has",
  "apps/desktop/src/engine/login-path.ts:NAMES": "static, the four names read from a login shell",
  "apps/desktop/src/engine/login-path.ts:DEBUG_TRAP_SHELLS": "static, five shell names",
  "apps/desktop/src/engine/mode.ts:REAL_KINDS": "static, the two agent kinds a run may name",
  "apps/desktop/src/main/update/feed.ts:FILE_KEYS": "static, the three artifacts a feed names",
  "apps/desktop/src/main/update/windows-feed.ts:ROOT_FIELDS":
    "static, the fields a Windows feed has",
  "apps/desktop/src/main/update/windows-feed.ts:FILE_FIELDS":
    "static, the fields of a Windows feed's file",
  "apps/desktop/src/main/windows-install.ts:WINDOWS_INSTALLER_ARGUMENTS":
    "static, the three arguments the Windows installer is started with",
  "apps/desktop/src/main/computer-inbox.ts:computerInbox>seen":
    "the latest scan of at most 64 invitation names, cleared on close",
  "apps/desktop/src/main/update/address.ts:GITHUB_RELEASE_ASSETS.assetOrigins":
    "static, the one host GitHub redirects a release download to",
  "packages/engine/src/desktop-transfer.ts:REDIRECTS": "static, the five redirect statuses",
  "apps/desktop/src/main/machines/transport.ts:settingsText>files":
    "one call's settings files, at most 64, handed to the caller when it ends",
  "apps/desktop/src/main/machines/transport.ts:<anonymous>>chunks":
    "one program's output stream, at most its limit in bytes, gone when it ends",
  // The engine update illustration has a fixed set of parts and keeps no frame history.
  "packages/core/src/engine-scene/motion.ts:strokes": "static, the wrench's keyframes",
  "packages/core/src/engine-scene/motion.ts:pulls": "static, six ratchet pulls",
  "packages/core/src/engine-scene/motion.ts:starts": "static, three turns of the starter",
  "packages/core/src/engine-scene/motion.ts:blinks": "static, the Clawling's blink times",
  "packages/core/src/engine-scene/motion.ts:playRepair>last":
    "one pose per mounted illustration, replaced each frame and dropped when the player stops",
  // The avatar spec (avatar.ts): constant part lists, geometry and keyframes, and one bounded cache.
  "packages/core/src/avatar.ts:BEFORE_PALETTE": "static, eight PNG chunk types",
  "packages/core/src/avatar.ts:BEFORE_DATA": "static, six PNG chunk types",
  "packages/core/src/avatar.ts:AFTER_PALETTE": "static, three PNG chunk types",
  "packages/core/src/avatar.ts:AVATAR_FAMILIES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:CLAWLING_BODIES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:CLAWLING_EYES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:CLAWLING_CLAWS": "static, one claw's two factors",
  "packages/core/src/avatar.ts:SHELLFOLK_SHELLS": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:LANTERN_BODIES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:LANTERN_LURES": "static, one lure's ball",
  "packages/core/src/avatar.ts:LANTERN_EYES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:AVATAR_STATES": "static, one avatar part or state list",
  "packages/core/src/avatar.ts:PNG_SIGNATURE": "static, the eight bytes that start a PNG",
  "packages/core/src/avatar.ts:read": "the pictures already read, at most 64, oldest dropped first",
  "packages/core/src/avatar.ts:SMOOTH": "static, one easing curve",
  "packages/core/src/avatar.ts:EASE_IN_OUT": "static, one easing curve",
  "packages/core/src/avatar.ts:EASE_OUT": "static, one easing curve",
  "packages/core/src/avatar.ts:IN": "static, one easing curve",
  "packages/core/src/avatar.ts:OUT": "static, one easing curve",
  "packages/core/src/avatar.ts:BOUNCE": "static, one easing curve",
  // The tiny desk, the question and the done hop's motions (#3128).
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.set-down.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.hinge.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.stow.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.shut.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.ask.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.hello.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.spark.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.blink.easing":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.blink-large.easing":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.bob.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.hop.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:BODY_AT.working": "static, one point on the grid",
  "packages/core/src/avatar.ts:BODY_AT.waiting": "static, one point on the grid",
  "packages/core/src/avatar.ts:BODY_AT.done": "static, one point on the grid",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.glow.easing":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:AVATAR_MOTIONS.glow.frames":
    "static, one motion's keyframes or easing",
  "packages/core/src/avatar.ts:CLAWLING_BODY.dome.shoulders":
    "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.dome.stalks": "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.tall.shoulders":
    "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.tall.stalks": "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.wide.shoulders":
    "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.wide.stalks": "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.round.shoulders":
    "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_BODY.round.stalks": "static, one body's three coordinates",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.even.left": "static, one claw's two factors",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.even.right": "static, one claw's two factors",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.fiddler.left": "static, one claw's two factors",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.fiddler.right": "static, one claw's two factors",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.big.left": "static, one claw's two factors",
  "packages/core/src/avatar.ts:CLAWLING_CLAW.big.right": "static, one claw's two factors",
  "packages/core/src/avatar.ts:LANTERN_BODY.round.eyes": "static, one body's eye coordinates",
  "packages/core/src/avatar.ts:LANTERN_BODY.bell.eyes": "static, one body's eye coordinates",
  "packages/core/src/avatar.ts:LANTERN_BODY.oval.eyes": "static, one body's eye coordinates",
  "packages/core/src/avatar.ts:LANTERN_BODY.box.eyes": "static, one body's eye coordinates",
  "packages/core/src/avatar.ts:LANTERN_LURE.hook.ball": "static, one lure's ball",
  "packages/core/src/avatar.ts:LANTERN_LURE.flick.ball": "static, one lure's ball",
  "packages/core/src/avatar.ts:LANTERN_LURE.wave.ball": "static, one lure's ball",
  "packages/core/src/avatar.ts:LANTERN_LURE.reach.ball": "static, one lure's ball",
  // What a Claw wears (#302): the slot lists, the hat's tip, the Lantern's headphone cups, and one pose's worn shapes.
  "packages/core/src/avatar.ts:AVATAR_HEADWEAR": "static, one accessory list",
  "packages/core/src/avatar.ts:AVATAR_FACEWEAR": "static, one accessory list",
  "packages/core/src/avatar.ts:AVATAR_NECKWEAR": "static, one accessory list",
  "packages/core/src/avatar.ts:SLOTS": "static, the three accessory slots",
  "packages/core/src/avatar.ts:WEAR_KEYS": "static, the three slots and the trim",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.round.left": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.round.right":
    "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.bell.left": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.bell.right": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.oval.left": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.oval.right": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.box.left": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:LANTERN_HEADPHONES.box.right": "static, one headphone cup's centre",
  "packages/core/src/avatar.ts:wornAt>placed": "per call, at most three shapes for one pose",
  "packages/core/src/computer-node.ts:REFUSAL_KINDS":
    "static, the fixed words of each kind of refusal the computer node gives",
  "packages/core/src/computer-node.ts:KIND_BY_MESSAGE":
    "static, each of the node's own refusals by its message, to its fixed kind",
  "packages/core/src/this-mac.ts:THIS_MAC_NOTES":
    "static, the fixed words of this Mac's set-up notes for the app's log",
  "packages/core/src/guides.ts:SECTION_FIRST_LINES":
    "static, the first line of each section a build has written (two)",
  "packages/core/src/guides.ts:SECTION_LAST_LINES":
    "static, the last line of each section a build has written (two)",
  "packages/core/src/guides.ts:readGuidesLimits>shown":
    "one call; the bot ids of the one agents.list its caller read, held by the limit function that call returns",
  // Scripted stand-ins for a call's speech (call-speech.ts): made by a check, never by a host.
  "packages/core/src/call-speech.ts:scriptedVoice>spoken":
    "a check's record; one text for each reply one scripted voice was asked to read, dropped with it",
  "packages/core/src/call-speech.ts:listen>mine.timers":
    "one listening's pending timers; each leaves as it fires and all are cleared when it ends",
};

describe("the source keeps no collection outside the registry", () => {
  const found = scan(
    SCANNED.map((dir) => `${root}${dir}`),
    root,
  );
  found.push(...scanFile(`${root}packages/engine/src/desktop-transfer.ts`, root));
  const fields = ownerClassFields();

  it("every class field holding a collection is one the registry names", () => {
    const unnamed = found
      .filter((each) => each.kind === "field")
      .filter((each) => !(fields[each.owner!] ?? []).includes(each.name))
      .map((each) => each.where);
    expect([...new Set(unnamed)]).toEqual([]);
  });

  it("every collection kept at module level or in a closure is on the allowlist, with its reason", () => {
    const unlisted = found
      .filter((each) => each.kind !== "field" && !(each.where in ALLOWED))
      .map((each) => `${each.where} (line ${each.line})`);
    expect(unlisted).toEqual([]);
  });

  it("names nothing that is no longer there", () => {
    const where = new Set(found.map((each) => each.where));
    expect(Object.keys(ALLOWED).filter((each) => !where.has(each))).toEqual([]);
    for (const [name, list] of Object.entries(fields)) {
      for (const field of list)
        expect(
          where.has(found.find((each) => each.owner === name && each.name === field)?.where ?? ""),
          `${name}.${field}`,
        ).toBe(true);
    }
  });

  it("finds a collection a closure keeps, as the review's hidden store map did", () => {
    const text = `
      export function createStore() {
        let value = 0;
        const hidden = new Map<string, string>();
        return { get: () => { hidden.set("k", "v"); return value; } };
      }
      export function local(items: number[]) {
        const seen = new Set<number>();
        items.forEach((item) => seen.add(item));
        return seen.size;
      }
      class Grown { private readonly added: string[] = []; }
      const moduleLevel = new WeakSet<object>();
    `;
    expect(scanText("probe.ts", text).map((each) => each.where)).toEqual([
      "probe.ts:createStore>hidden",
      "probe.ts:Grown.added",
      "probe.ts:moduleLevel",
    ]);
  });

  it("finds a collection held inside a plain object, and one a factory call makes, as the review's bypasses did", () => {
    const text = `
      const reviewBox = { kept: new Map<string, string>(), deeper: { list: [] as string[] } };
      const made = Array.from({ length: 0 }, () => "");
      const table = Object.fromEntries([["a", 1]]);
      export function createNormalizer() {
        const box = { seen: new Set<string>() };
        return (value: string) => { box.seen.add(value); return value; };
      }
      class Holder { private readonly state = { queue: new Map<string, number>() }; }
    `;
    expect(scanText("probe.ts", text).map((each) => each.where)).toEqual([
      "probe.ts:reviewBox.kept",
      "probe.ts:reviewBox.deeper.list",
      "probe.ts:made",
      "probe.ts:table",
      "probe.ts:createNormalizer>box.seen",
      "probe.ts:Holder.state.queue",
    ]);
  });
});
