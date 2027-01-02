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
  "apps/desktop/src/host",
];

/** Collections kept outside the registry's fields: why each one is bounded. */
const ALLOWED: Record<string, string> = {
  "packages/core/src/app-session.ts:createAppSession>listeners":
    "one per subscriber until it unsubscribes or the app closes",
  "packages/core/src/app-session.ts:createAppSession>frames":
    "one per open frame until it or the app closes",
  "packages/core/src/app-session.ts:createAppSession>records":
    "one app's records, at most MAX_APP_RECORDS on the engine, cleared on close",
  "packages/core/src/app-session.ts:createAppSession>recent":
    "at most MOST_WRITES times in the last WRITES_WITHIN_MS",
  "packages/core/src/apps.ts:APP_ICONS": "static, the icons an app may have",
  "packages/core/src/apps.ts:pageValueChanges>before":
    "one frame's last snapshot, at most MAX_PAGE_VALUE_KEYS and MAX_PAGE_VALUE_BYTES until it closes",
  "packages/core/src/apps.ts:TAKEN": "static, the field names reserved for the record",
  // Capped: what the app keeps of the Computers requests an engine sent it (#3873).
  "apps/desktop/src/host/computer-requests.ts:carryOn>kept":
    "capped, the last MAX_KEPT_REQUESTS request ids of one engine, gone with its client",
  "apps/desktop/src/host/computer-requests.ts:carryOn>running":
    "at most one entry for each kind of change (TURN_OF), out again once it has ended",
  "apps/desktop/src/host/home-clients.ts:onEachHome>attached":
    "one entry for each engine client the app holds, gone with that client",
  // What the app keeps of its own settings a bot changes (#3873).
  "apps/desktop/src/host/app-settings.ts:carryOn>kept":
    "capped, the last MAX_KEPT_REQUESTS request ids of one engine, gone with its client",
  "apps/desktop/src/host/app-settings.ts:pageSettings>waiting":
    "one entry for each request the page was asked, gone once it answered or its time was over",
  "packages/core/src/app-settings.ts:PAGE_SETTINGS":
    "static, the settings the app's page changes for a bot",
  "apps/desktop/src/main/notification-settings.ts:NOTIFICATION_SETTINGS":
    "static, the notification settings a bot changes",
  "apps/desktop/src/main/update/update-settings.ts:UPDATE_SETTINGS":
    "static, the one setting of the app's updates a bot changes",
  "apps/desktop/src/main/speech-key-asks.ts:speechKeyAsks>lines":
    "one line for a chat and a speech service, gone with a key for it or as the person closes it",
  // The files added to a message, kept on the disk over a restart (#6134).
  "apps/desktop/src/host/waiting-files.ts:filesIn>stored":
    "one entry per saved file id, including copies whose draft lost its reference, dropped with the window",
  "apps/desktop/src/host/waiting-files.ts:filesIn>damaged":
    "one id per failed direct file validation while listing is blocked, cleared on listing, release or rewrite",
  "apps/desktop/src/host/waiting-files.ts:store>full":
    "local to one call: those of its ids, at most MAX_PENDING_ATTACHMENTS, that found the disk full",
  "apps/desktop/src/main/unsent-words.ts:unsentWords>drafts":
    "one entry per part of an unsent message or a theme in the page's storage, one storage's worth at most",
  "apps/desktop/src/main/unsent-words.ts:unsentWords>only":
    "one receipt per app entry kept only on disk, removed with the entry or when browser storage takes it",
  // Static: built once from constants, never grown.
  "apps/desktop/src/host/computer-requests.ts:CARRIED.list.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.list.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.connect-again.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.connect-again.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.rename.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.rename.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.find.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.find.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.add.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.add.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:ADD_CALLS":
    "static, the calls an add makes, in order",
  "packages/core/src/engine-address.ts:LOOPBACK":
    "static, the three host spellings that identify this device",
  "packages/core/src/people.ts:PERSON_ROLES": "static, the three roles a person can have",
  "packages/core/src/claude-code.ts:CLAUDE_PLANS": "static, the plan names Claude Code reports",
  "packages/core/src/bridge.ts:SERVICE_WAIT_DECISIONS":
    "static, the answers to what waits from Slack and Discord",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.removal.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.removal.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.remove.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.remove.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.forget.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.forget.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.ask-add.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.ask-add.may":
    "static, the fields a request may have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.ask-remove.fields":
    "static, the fields a request must have",
  "apps/desktop/src/host/computer-requests.ts:CARRIED.ask-remove.may":
    "static, the fields a request may have",
  "apps/desktop/src/main/machines/transport.ts:readShownKey>args":
    "the arguments of one call, made for it and gone with it",
  "packages/core/src/ssh-machines.ts:AFTER_SERVICE":
    "static, the steps of a removal once the service there is off",
  "apps/desktop/src/host/computer-requests.ts:carryOn>asks":
    "one entry for each of an engine's requests that asks the person, at most one of which waits, gone once it ended",
  "apps/desktop/src/host/computer-asks.ts:computerAsking>listeners":
    "one per follower, removed by its unfollow",
  "apps/desktop/src/main/notifications.ts:startNotifications>own":
    "the notification of the one question that waits, gone with that question, those in `several`, and all at stop",
  "packages/core/src/starter-bots.ts:STARTER_BOTS":
    "static, the four starter bots first setup offers",
  "packages/core/src/bounds.ts:NO_POOLS": "static, empty and frozen by type, never grown",
  "packages/core/src/bounds.ts:EMPTY_BEFORE": "static, empty and frozen by type, never grown",
  "packages/core/src/memory.ts:ROOT_MEMORY": "static, two workspace filenames",
  "packages/core/src/quotes.ts:sheetMarks": "static, how eight marks of a sheet's name are sent",
  "packages/core/src/quotes.ts:originalMarks": "static, the same eight marks read back",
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
  "packages/core/src/bot-names.ts:PLACEHOLDERS": "static, the template's two name placeholders",
  "packages/core/src/bot-names.ts:QUIET_TOOLS":
    "static, the tools whose result is no outside content",
  "packages/core/src/bot-names.ts:FILE_TOOLS": "static, the file tools a source is named for",
  "packages/core/src/bot-names.ts:CONVERSATION_TOOLS":
    "static, the tools that return another conversation's history or results",
  "packages/core/src/bot-names.ts:NAME_WRITES": "static, the tools that write the name line",
  "packages/core/src/approvals.ts:JOINING_SCRIPTS": "static, the scripts whose letters join",
  "packages/core/src/send-marker.ts:ABORT_WORDS": "static, the gateway's 43 stop words",
  "packages/core/src/open-chat.ts:OPEN": "static, the states a bot asked in a team's chat works in",
  "packages/core/src/open-chat.ts:URGENT": "static, the states of a bot, which counts first",
  "packages/core/src/open-chat.ts:SILENT":
    "static, the states a bot asked in a team's chat ends in with no answer",
  "packages/core/src/open-chat.ts:closingsOf>haltedAt":
    "one drawing of a team's chat, one for each bot its retained Stops name",
  "packages/core/src/open-chat.ts:openChat>from":
    "one drawing of a team's chat, MAX_INTER_SESSION entries",
  "packages/core/src/open-chat.ts:openChat>index":
    "one drawing of a team's chat, MAX_HISTORY_ITEMS entries",
  "packages/core/src/open-chat.ts:openChat>stepAt":
    "one drawing of a team's chat, two for each retained step",
  "packages/core/src/open-chat.ts:openChat>starts":
    "one drawing of a team's chat, one for each retained run",
  "packages/core/src/action-feed.ts:callSteps>byCall":
    "one drawing of a task's chat, one for each retained tool step",
  "packages/core/src/openclaw-update.ts:UPDATE_PHASES": "static, the gateway's eight update phases",
  "apps/desktop/src/main/sends-going.ts:SENDS":
    "static, the commands that carry a person's words to a bot",
  "apps/desktop/src/main/sends-going.ts:createSendsGoing>going":
    "one per send the windows wait on, gone with its answer",
  "apps/desktop/src/main/sends-going.ts:createSendsGoing>untold":
    "one per send cut off as the app quits, gone with the app",
  "apps/desktop/src/main/mac-install.ts:RESULTS": "static, the helper's eight result lines",
  "apps/desktop/src/main/mac-install.ts:HELPER_STEPS": "static, the helper's eleven step names",
  "apps/desktop/src/main/own-mark-commands.ts:KINDS":
    "static, the five commands about this device's own mark",
  "packages/core/src/origins.ts:OTHER_TOOL_VIA":
    "static, the gateway's five createdVia values for other tools",
  "packages/core/src/origins.ts:OTHER_TOOL_CLASS":
    "static, the gateway's eleven route classes of other surfaces",
  "packages/core/src/stop-words.ts:STOP_NOW": "static, the three ways of typing Stop now",
  "packages/core/src/file-paths.ts:FILE_TOOLS": "static, four tool names",
  "packages/core/src/file-paths.ts:CHANGE_TOOLS": "static, three tool names",
  "packages/core/src/file-paths.ts:COMMAND_TOOLS": "static, one tool name",
  "packages/core/src/action-words.ts:MEDIA.image_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:MEDIA.video_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:MEDIA.music_generate": "static, three words for one medium",
  "packages/core/src/action-words.ts:SCHEDULE.weekdays": "static, the seven weekday names",
  "packages/core/src/actions.ts:ARG_KEYS": "static, the argument keys the reading reads",
  "packages/core/src/command-title.ts:BEFORE": "static, ten shell words that can precede a command",
  "packages/core/src/command-title.ts:AFTER": "static, four shell words that close a group",
  "packages/core/src/command-title.ts:WRAPPERS":
    "static, eight programs that introduce another command",
  "packages/core/src/command-title.ts:SHELLS":
    "static, five shells whose command strings the parser reads",
  "packages/core/src/command-title.ts:DELETES": "static, eight names for deletion commands",
  "packages/core/src/command-title.ts:MOVES": "static, three names for move commands",
  "packages/core/src/command-title.ts:QUIET": "static, 22 commands omitted beside a deletion",
  "packages/core/src/command-title.ts:READS":
    "static, the allowed flags and arguments for eleven read commands",
  "packages/core/src/command-title.ts:SAYS":
    "static, four commands that only print or return success",
  "packages/core/src/command-title.ts:commandsIn>commands":
    "one parse, bounded by the command segments in its input",
  "packages/core/src/command-title.ts:commandsIn>command.words":
    "one command, at most its words in the input",
  "packages/core/src/command-title.ts:commandsIn>command.writes":
    "one command, at most its output redirections",
  "packages/core/src/command-title.ts:commandsIn>command.given":
    "one command, at most its here-document bodies",
  "packages/core/src/command-title.ts:commandsIn>givens":
    "one parse, at most one pending delimiter per here-document in the input",
  "packages/core/src/file-paths.ts:filePathsOf>paths":
    "one call's paths, at most `MAX_STEP_PATHS`, returned to the caller",
  "packages/core/src/mapping.ts:NOT_FILES": "static, six block types that are never a file",
  "packages/core/src/mapping.ts:KNOWN_FILES": "static, three block types that hand a file over",
  "packages/core/src/no-reply.ts:namesHeld":
    "weak: one entry for each version of a chat's runs, gone with it",
  "packages/core/src/no-reply.ts:roundsHeld":
    "weak: one entry for each version of a chat's runs, gone with it",
  "packages/core/src/not-run.ts:PREFIXES":
    "static, three patterns the gateway puts before a reason",
  "packages/core/src/pictures.ts:SIGNATURES.image/png": "static, one byte signature",
  "packages/core/src/pictures.ts:SIGNATURES.image/jpeg": "static, one byte signature",
  "packages/core/src/pictures.ts:SIGNATURES.image/gif": "static, two byte signatures",
  "packages/core/src/pictures.ts:SIGNATURES.image/webp": "static, one byte signature",
  "packages/core/src/files.ts:PICTURE_EXTENSIONS": "static, nine extensions",
  "packages/core/src/draft-copy.ts:THEMES": "static, the eight entries a choice of theme writes",
  "packages/core/src/files.ts:AUDIO_EXTENSIONS": "static, nine extensions",
  "packages/core/src/files.ts:VIDEO_EXTENSIONS": "static, six extensions",
  "packages/core/src/files.ts:SCRIPT_EXTENSIONS": "static, four extensions",
  "packages/core/src/files.ts:DOCUMENT_EXTENSIONS": "static, twenty-three extensions",
  "packages/core/src/handed-files.ts:KINDS":
    "static, the three kinds of artifact the task's file list keeps (file, audio, video)",
  "packages/core/src/approvals.ts:DECISIONS": "static, three decisions",
  "packages/core/src/runs.ts:TERMINAL_RUN_STATES": "static, the terminal run states",
  "packages/core/src/runs.ts:TIMEOUT_PHASES": "static, five phases",
  "packages/core/src/runs.ts:HARD_TIMEOUT_PHASES": "static, three phases",
  "packages/core/src/runs.ts:UNORDINARY_QUESTION_FIELDS":
    "static, the eight question fields the ordinary card cannot show",
  "packages/core/src/scopes.ts:READ_SCOPES": "static, one scope",
  "packages/core/src/scopes.ts:INTERACTIVE_SCOPES": "static, four scopes",
  "packages/core/src/scopes.ts:ADMIN_SCOPES": "static, five scopes",
  "packages/core/src/accounts.ts:SIGN_IN_BILLING":
    "static, the gateway's sign-ins known to be a plan or per token",
  "packages/core/src/bot-copy.ts:COPY_ITEMS": "static, the four items Duplicate can copy",
  "packages/core/src/bot-copy.ts:COPY_ROWS": "static, the eleven rows of a copy",
  "packages/core/src/chat-service.ts:CHAT_SERVICES": "static, the two services a bot can answer in",
  "packages/core/src/cards.ts:T3_WATCHES":
    "static, the six words the engine has for a T3 Code thread",
  "packages/core/src/bridge.ts:COPY_STATUSES": "static, the five words a copy's row can have",
  "packages/core/src/bridge.ts:THERMAL_STATES": "static, the five thermal states a Mac reports",
  "packages/core/src/bot-file.ts:PICTURE_TYPES": "static, the four picture types a file can carry",
  "packages/core/src/bot-file.ts:TOP_FIELDS": "static, a Clawtrate file's four fields",
  "packages/core/src/bot-file.ts:BOT_FIELDS": "static, the six fields of a file's bot",
  "packages/core/src/bot-file.ts:FILE_FIELDS": "static, the two instruction files a file can hold",
  "packages/core/src/bot-file.ts:GIVEN_FIELDS": "static, the two fields of a file given to the bot",
  "packages/core/src/scopes.ts:IMPLIED_BY_WRITE": "static, the scopes write implies",
  // Static templates: initial or empty values inside plain objects, copied, never grown.
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.exec": "static, three decisions",
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.plugin": "static, two decisions",
  "packages/core/src/approvals.ts:DEFAULT_DECISIONS.system-agent": "static, two decisions",
  "packages/core/src/runs.ts:emptyActivity.runs": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.outbox": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.questions": "static, an empty list copied on write",
  "packages/core/src/runs.ts:emptyActivity.approvals": "static, an empty list copied on write",
  "packages/core/src/types.ts:initialConnectionState.scopes":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialConnectionState.gatewayRequestedScopes":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.bots": "static, an empty list copied on write",
  "packages/core/src/types.ts:GOOGLE_ABILITIES":
    "static, the three Google abilities, never written",
  "packages/core/src/types.ts:GOOGLE_GROUPS":
    "static, the two Google sign-in groups, never written",
  "packages/core/src/types.ts:initialState.unroutedApprovals":
    "static, an empty list copied on write",
  "packages/core/src/types.ts:initialState.creations": "static, an empty list copied on write",
  "packages/core/src/late-questions.ts:ON_ITS_WAY":
    "static, the outbox statuses still on their way",
  "packages/core/src/types.ts:initialState.openQuestions.open":
    "static, an empty list copied on write",
  "packages/core/src/notifications.ts:createNotifier>told":
    "at most `MAX_REQUESTS_TOLD` requests told of, each with its engine and task, the oldest let go first; cleared on stop",
  "packages/core/src/notifications.ts:createNotifier>held":
    "at most one task key for each task the state lists, with a timer and its notice, until the timer fires, the task's status changes or the task goes",
  "apps/desktop/src/main/call-listen.ts:listenCall>answers":
    "the pauses and resumes a call's helper has not answered yet: one it doesn't answer within `QUIET_MS` ends the listening, and all go with it",
  "apps/desktop/src/main/dictate-record.ts:record>recording.samples":
    "one recording's sound, at most `MAX_RECORDING_BYTES` (ten minutes), gone with that recording",
  "apps/desktop/src/main/speech-request.ts:TOO_FAST":
    "static, the services' codes for a pace that is too fast",
  "apps/desktop/src/main/opening-window.ts:openingWindow>placed":
    "per window, the logo and at most one line; both go with the cover, once its page is there",
  "apps/desktop/src/main/opening-window.ts:openingWindow>timers":
    "per window, its two waits; cleared once its page is there, a start fails or the window closes",
  "apps/desktop/src/main/window-used.ts:MODIFIERS": "static, the four keys held with another",
  "apps/desktop/src/main/notifications.ts:NONE_FOR_A_WHILE.bots":
    "static, an empty list copied on write",
  "apps/desktop/src/main/notifications.ts:NONE_FOR_A_WHILE.tasks":
    "static, an empty list copied on write",
  "apps/desktop/src/main/notifications.ts:startNotifications>off":
    "at most `MAX_NOTIFICATIONS_OFF` bot ids of at most `MAX_NOTIFY_BOT_ID_CHARS` plus a 33-character home prefix and a creation time of up to 17 characters, further switches refused",
  "apps/desktop/src/main/notifications.ts:startNotifications>tasks":
    "at most `MAX_TASK_NOTIFY_CHOICES` tasks' own settings, three ids of at most `MAX_NOTIFY_GATEWAY_ID_CHARS` and `MAX_NOTIFY_TASK_ID_CHARS` each; a new one beyond it is refused",
  "apps/desktop/src/main/notifications.ts:startNotifications>shown":
    "at most `MAX_NOTICES_SHOWN` notifications, the oldest that is up closed first; each goes when chosen, failed, closed or its request no longer waits, but on Windows a closed one stays as it stays in Action Center; on macOS also at most `MAX_REQUESTS_KEPT` questions' and approvals', an earlier launch's included",
  "apps/desktop/src/main/notifications.ts:startNotifications>early":
    "at most `MAX_REQUESTS_KEPT` notices while the switches are unread, oldest dropped first, cleared on a successful read or quit",
  "apps/desktop/src/main/notifications.ts:startNotifications>waiting":
    "at most `MAX_NOTICES_SHOWN` notices, the oldest dropped first, only while every one shown on Windows waits for its toast; one whose request no longer waits is dropped",
  "apps/desktop/src/main/notifications.ts:startNotifications>ending":
    "at most `MAX_REQUESTS_KEPT` notifications marked to close once made, oldest released first. Each leaves when made and closed, failed or chosen. Kept through stop on both platforms and through computer removal on Windows",
  "apps/desktop/src/main/notifications.ts:startNotifications>choices":
    "on macOS, whether each of the last `MAX_REQUESTS_KEPT` notifications with an id was chosen or taken away, the oldest let go first",
  "apps/desktop/src/main/notifications.ts:startNotifications>systemClosed":
    "on macOS, at most `MAX_REQUESTS_KEPT` questions' and approvals' notifications the system closed, the oldest let go first; each goes when chosen, given back by Notification Center or its request no longer waits",
  "apps/desktop/src/main/notifications.ts:startNotifications>late":
    "on macOS, the ids of questions' and approvals' notifications closed lately, each dropped after its `LATE_LOOKS` looks, one every `LATE_LOOK_MS`",
  "apps/desktop/src/main/notifications.ts:startNotifications>several":
    "at most `MAX_NOTICES_SHOWN` notifications for several things, the oldest closed first; each goes when chosen, once nothing it counts waits, or when a later one covers what does",
  "apps/desktop/src/main/notifications.ts:startNotifications>toldAt":
    "when each of the last `MAX_REQUESTS_KEPT` requests was told of, the oldest let go first",
  "apps/desktop/src/main/notifications.ts:startNotifications>notifiers":
    "one notifier per home client with its last read of waiting requests, dropped when that home goes away or the host stops",
  "apps/desktop/src/main/notifications.ts:<anonymous>>missed":
    "the missed requests on computers that answered, kept only while choosing what to notify in this pass",
  "packages/core/src/routines.ts:BRIEF_READS": "static, the four kinds of records a brief can read",
  "packages/core/src/routines.ts:ROUTINE_SKIPS": "static, the five reasons an engine skips a run",
  "packages/core/src/routines.ts:MISSED_WHYS": "static, the two reasons nothing ran a routine",
  "packages/core/src/routines.ts:RUN_WAITS": "static, the five things a run waits for",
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
  "packages/core/src/usage.ts:initialUsage.budgets": "static, an empty list copied on write",
  "packages/core/src/usage.ts:initialUsage.counts": "static, an empty list copied on write",
  "packages/core/src/usage.ts:initialUsage.limits.providers":
    "static, an empty list copied on write",
  "packages/core/src/usage.ts:USAGE_RANGES": "static, the four spans a usage history is read for",
  "packages/core/src/widgets.ts:fill>letters":
    "one line while it fills, at most two characters past the display limit",
  "packages/core/src/widgets.ts:LOCK": "static, the Lock Screen's places",
  "packages/core/src/widgets.ts:WIDGET_ALIGNS": "static, a widget's words for its layout",
  "packages/core/src/widgets.ts:WIDGET_FILLS": "static, a widget's words for its layout",
  "packages/core/src/widgets.ts:WIDGET_GAPS": "static, a widget's words for its layout",
  "packages/core/src/widgets.ts:WIDGET_SIZES": "static, the sizes a widget has",
  "packages/core/src/widgets.ts:WIDGET_TEXT_STYLES": "static, a widget's words for its layout",
  "packages/core/src/widgets.ts:WIDGET_TIMES": "static, the ways a widget shows a time",
  "packages/core/src/widgets.ts:WIDGET_TONES": "static, a widget's words for its layout",
  // Values that go into the bounded state, captured only by an update that runs at once.
  "packages/core/src/runs.ts:applyQuestionRequested>card.settledBy":
    "the new question card's settling records, empty; kept only in the card, under its bound",
  // Weak: an entry lives only as long as the object it is keyed by.
  "packages/core/src/bounds.ts:bounded": "weak, keyed by retained objects",
  "packages/core/src/bounds.ts:draws": "weak, keyed by bounds, which are static",
  "packages/core/src/row-places.ts:held": "weak, keyed by retained lists of rows",
  "packages/core/src/runs.ts:saidRows": "weak, keyed by retained transcripts",
  "apps/desktop/src/main/index.ts:pageCommits": "weak, one number for each window's contents",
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
  "packages/core/src/runs.ts:settleJoinedSteerRuns>joined":
    "one call; the steer ids of one task's ended runs, at most `MAX_RUN_LIST` × `MAX_STEERS_PER_RUN`, dropped when it returns",
  // The renderer's side of the web bridge, in a browser tab, not the host.
  "packages/core/src/remote-bridge.ts:createRemoteBridge>listeners":
    "renderer; one per subscription, removed by its unsubscribe",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>pending":
    "renderer; commands awaiting an answer, each answered by the host or rejected when the socket closes",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>wanted":
    "renderer; the tasks the host accepted as open, at most `MAX_VIEWER_OPEN_TASKS`, plus opens in flight",
  "packages/core/src/remote-bridge.ts:createRemoteBridge>reopens":
    "renderer; one per listener for reopen results, removed by its unsubscribe",
  // Hosts.
  "apps/desktop/src/main/dock-count.ts:dockCount>counts":
    "rebuilt with at most one count per computer still listed, cleared before taking a window's count",
  "apps/desktop/src/main/menu-bar.ts:restartQuestion>covered":
    "one restart's; the lost drafts and app entries its last question named, replaced with each answer",
  "apps/desktop/src/main/index.ts:startInterface>sessions":
    "one bridge session per open window, removed when it closes",
  "apps/desktop/src/main/index.ts:startInterface>coveredChats":
    "one weak key per page with a covered chat, removed when the chat shows again or the page is collected",
  "apps/desktop/src/main/secret-box.ts:LINUX_KEYRINGS":
    "static, the four Linux backends that keep safeStorage's key in a keyring",
  "apps/desktop/src/main/secret-box.ts:safeStorageBox>followers":
    "one entry per follower of the box's keyring answer, the app's one machines host, removed when it stops",
  "apps/desktop/src/main/save.ts:replacing":
    "one tail per destination comparing and renaming a save, removed when its last turn ends",
  "apps/desktop/src/main/index.ts:startInterface>handedSaves":
    "the handed files being saved, one alone or several into a folder, keyed by task and file, removed when their save ends",
  "apps/desktop/src/web-host/server.ts:<anonymous>>chunks":
    "one upload's body while it arrives, within its declared length, dropped at the deadline",
  "apps/desktop/src/web-host/server.ts:startWebHost>unasked":
    "one per open connection nothing was asked on yet, so never more than the server's open connections; removed at its first request or upgrade, or when it closes, and the host's close destroys the rest",
  "apps/desktop/src/engine/computer.ts:computerOnPort>counts":
    "one per stopped typing request until the Mac replies or its 250 ms timer fires",
  "apps/desktop/src/engine/computer.ts:computerOnPort>retired":
    "weak keys disappear when the engine drops each session’s Stop callback",
  "apps/desktop/src/engine/process.ts:startEngineProcess>pausing":
    "one per pause of the runs the engine hasn't confirmed, removed on its confirmation, the two-second timeout, exit or once the runs are let go",
  "apps/desktop/src/engine/process.ts:startEngineProcess>pendingWork":
    "at most two local work replies so Leave can overlap a read, removed on reply, failed post, ten-second timeout, stop or exit",
  "apps/desktop/src/engine/scripted-agents.ts:openSession>turns":
    "the engine mode's scripted agent: one session's scripts, one a turn it starts, gone with the session",
  "apps/desktop/src/engine/scripted-agents.ts:SCRIPTED_TOOLS":
    "static, the nine made-up tools a scripted session says it has",
  "apps/desktop/src/engine/login-path.ts:NAMES": "static, the four names read from a login shell",
  "apps/desktop/src/engine/login-path.ts:KEPT":
    "static, the three names kept of a login shell's answer",
  "apps/desktop/src/engine/login-path.ts:STARTS":
    "static, the calls of an adapter that start its program or look for it",
  "apps/desktop/src/engine/login-path.ts:DEBUG_TRAP_SHELLS": "static, five shell names",
  "apps/desktop/src/engine/mode.ts:REAL_KINDS": "static, the two agent kinds a run may name",
  "apps/desktop/src/main/update/computer-versions.ts:computerVersions>saved":
    "last known version for offline homes, one per current home plus homes awaiting discovery from the 256 KiB file, removed when a known home goes away",
  "apps/desktop/src/main/update/computer-versions.ts:computerVersions>previous":
    "to tell a removed home from one still loading, only the home ids from the last observation",
  "apps/desktop/src/main/update/computers.ts:startUpdateList>checks":
    "to avoid repeat calls on reconnect, one entry per engine start asked since the last desktop feed read, cleared on the next read or close",
  "apps/desktop/src/main/update/computers.ts:startUpdateList>seen":
    "to join dropped routes and date disconnects, the last live start and version per current home, pruned at every observation",
  "apps/desktop/src/main/update/feed.ts:FILE_KEYS": "static, the three artifacts a feed names",
  "apps/desktop/src/main/update/this-mac-note.ts:STEPS":
    "static, the steps of an update from the chat its note may name",
  "apps/desktop/src/main/update/this-mac.ts:thisMacUpdate>refusals":
    "one count per engine version refused since this start, kept only until the app quits",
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
  "apps/desktop/src/main/machines/transport.ts:dialledForward>args":
    "static, what each `ssh` of one forward is started with",
  "apps/desktop/src/main/machines/stream-forward.ts:streamForward>running":
    "one entry for each `ssh` that runs, removed when it exits; `close` ends them all",
  "apps/desktop/src/main/machines/transport.ts:settingsText>files":
    "one call's settings files, at most 64, handed to the caller when it ends",
  "apps/desktop/src/main/machines/transport.ts:<anonymous>>chunks":
    "one program's output stream, at most its limit in bytes, gone when it ends",
  // The desktop host: the machines it reaches, the computers it pairs, their saved views (#3990).
  "apps/desktop/src/host/device-marks.ts:deviceNews>followed":
    "one per computer in the app's list, let go when it leaves the list or at stop",
  "apps/desktop/src/host/device-marks.ts:deviceNews>told":
    "one key per device of the person's a followed engine told of this launch, so at most their devices on those engines",
  "apps/desktop/src/host/device-marks.ts:deviceNews>waiting":
    "at most `MAX_WAITING` (8) to say, the oldest dropped first",
  "apps/desktop/src/host/device-marks.ts:deviceNews>lately":
    "at most `MAX_WAITING` (8) said lately, the oldest dropped first",
  "apps/desktop/src/host/device-marks.ts:markedAlready>looking":
    "one per computer added for the first time this launch, until its engine's devices are read, or at stop",
  "apps/desktop/src/host/device-marks.ts:markedAlready>waiting":
    "one per computer added this launch whose engine has other marked devices, until a window says so",
  "apps/desktop/src/host/engine-program.ts:ENGINE_LINES.start":
    "static, the arguments of one engine command, never added to",
  "apps/desktop/src/host/engine-program.ts:ENGINE_LINES.update":
    "static, the arguments of one engine command, never added to",
  "apps/desktop/src/host/engine-program.ts:ENGINE_LINES.back":
    "static, the arguments of one engine command, never added to",
  "apps/desktop/src/host/engine-program.ts:SHELL_NAMES":
    "static, the four names read from a login shell",
  "apps/desktop/src/host/engine-runtime.ts:HOST_ONLY":
    "static, the three commands a window may not send",
  "apps/desktop/src/host/google.ts:OUTCOMES.disconnect":
    "static, the four outcomes of a disconnect",
  "apps/desktop/src/host/google.ts:OUTCOMES.forget": "static, the two outcomes of a forget",
  "apps/desktop/src/host/cancelled-devices.ts:cancelledDevices>held":
    "up to 100 pairings or unsaved removals across all computers, released on connection, a pairing that makes no device, removal or a sealed write",
  "apps/desktop/src/host/cancelled-devices.ts:cancelledDevices>confirmed":
    "one hashed name per confirmed removal until its sealed file and temporary copies are deleted",
  "apps/desktop/src/host/cancelled-devices.ts:cancelledDevices>reading":
    "one per active startup or retry read, dropped on abort, completion, confirmation or a matching save",
  "apps/desktop/src/host/cancelled-devices.ts:cancelledDevices>notices":
    "one per sealed or held removal, dropped on confirmation or a matching saved sign-in",
  "apps/desktop/src/host/cancelled-devices.ts:cancelledDevices>writes":
    "one per file being sealed or deleted, dropped as soon as that operation settles",
  "apps/desktop/src/host/machines.ts:withMachines>endings":
    "one per engine still ending a cancelled pairing, dropped when the wait, removal and forward close finish",
  "apps/desktop/src/host/machines.ts:STARTS_NEXT":
    "static, the four failures Connect again answers by starting Clawtrate there first",
  "apps/desktop/src/host/machines.ts:withMachines>dials":
    "weak, one way in per client, gone with that client",
  "apps/desktop/src/host/machines.ts:withMachines>machines":
    "one per machine the person added and kept; a removal or Forget takes its entry out",
  "apps/desktop/src/host/machines.ts:withMachines>places":
    "one per task a window kept a place for on the computer in use; a task gone from its engine's own list and shown in no window takes its entry out, and all go when another computer comes into use",
  "apps/desktop/src/host/machines.ts:withMachines>pairedMachines":
    "rebuilt from `machines` as the list comes and at each refresh, one id per kept machine",
  "apps/desktop/src/host/machines.ts:withMachines>sidebars":
    "one saved sidebar per paired computer, read at launch; each goes once its engine's own list is read or it has no client",
  "apps/desktop/src/host/machines.ts:withMachines>sessions":
    "one bridge session per window, removed when it is disposed",
  "apps/desktop/src/host/machines.ts:withMachines>listed":
    "one entry per machine kept, as `machines`",
  "apps/desktop/src/host/machines.ts:withMachines>inFile":
    "two ids per machine in the list last written",
  "apps/desktop/src/host/other-computer.ts:sealedListStore>aside":
    "the entries the file held that couldn't be used, read once at load",
  "apps/desktop/src/host/other-computer.ts:sealedListStore>carried":
    "the computers the file held, none of them this run's; each one saved here drops one",
  "apps/desktop/src/host/other-computer.ts:sealedListStore>saves":
    "the marks of each computer this run saved; a save that failed adds none",
  "apps/desktop/src/host/other-computer.ts:sealedListStore>opened":
    "the copies that opened this run or the list says were used; a write that lands removes them",
  "apps/desktop/src/host/other-computer.ts:sealedListStore>restored":
    "the computers the first load found in copies; a write that lands empties it",
  "apps/desktop/src/host/other-computer.ts:<anonymous>>left":
    "one write's copies that couldn't be removed, at most those in `opened`, which it replaces",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>remotes":
    "one per computer kept, by its id; its removal takes it out",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>listed":
    "the computers kept, one entry each; a removal or a revoke takes its entry out",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>inFile":
    "one per computer in the list last written",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>replaced":
    "one per fresh code whose session isn't connected yet; its first connection, its removal or a quit takes it out",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>seen":
    "capped, when each of the latest `SEEN_CODES` (8) codes was first seen, the oldest dropped first",
  "apps/desktop/src/host/other-computer.ts:withOtherComputer>sessions":
    "one bridge session per window, removed when it is disposed",
  "apps/desktop/src/host/phone-wifi.ts:LOOK_REASONS":
    "static, the seven reasons a look at Tailscale fails",
  "apps/desktop/src/host/phone-wifi.ts:ON_REASONS": "static, those seven and three more",
  "apps/desktop/src/host/phone-wifi.ts:OFF_REASONS": "static, those seven and one more",
  "apps/desktop/src/host/phone-wifi.ts:phoneWifiHost>made":
    "capped by `keep`, the ids of the latest `KEPT_CODES` (8) codes made here",
  "apps/desktop/src/host/phone-wifi.ts:phoneWifiHost>joined":
    "capped by `keep`, the latest `KEPT_CODES` (8) phones that joined with those codes; Remove takes one out",
  "apps/desktop/src/host/saved-view.ts:savedViews>pending":
    "one per pairing with a write pending, the newest, emptied as that write begins",
  "apps/desktop/src/host/saved-view.ts:savedViews>removals":
    "one count per pairing whose saved view was cleared or forgotten this launch",
  "apps/desktop/src/host/saved-view.ts:savedViews>gone":
    "one per pairing forgotten this launch, so a late write can't bring its records back",
  "apps/desktop/src/host/saved-view.ts:savedViews>written":
    "what was last written to each record still on disk, dropped with it, so within `SAVED_TOTAL_BYTES` after each eviction",
  "apps/desktop/src/host/saved-view.ts:savedViews>sidebarAt":
    "one time per pairing whose sidebar was written this launch",
  "apps/desktop/src/host/saved-view.ts:savedViews>from":
    "one per chat record written, until its task is no longer listed or its pairing goes",
  "apps/desktop/src/host/saved-view.ts:savedViews>heard":
    "one number or null per pairing whose engine said its chats changed, until the pairing is cleared or forgotten",
  "apps/desktop/src/host/this-mac.ts:UPDATES_OVER":
    "static, the five engine states an update shows over",
  "apps/desktop/src/host/this-mac.ts:NOT_LATER":
    "static, the two reasons that end once some time has passed",
  "apps/desktop/src/host/this-mac.ts:CONNECTS": "static, the seven offers Connect is pressed on",
  "apps/desktop/src/host/this-mac.ts:AWAY": "static, the three states of an engine that is away",
  "apps/desktop/src/host/this-mac.ts:openThisMac>replaced":
    "one per session of this Mac's engine that a new one replaced in the list this launch",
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
  "packages/core/src/guides.ts:SECTION_FIRST_LINES":
    "static, the first line of each section a build has written (two)",
  "packages/core/src/guides.ts:SECTION_LAST_LINES":
    "static, the last line of each section a build has written (two)",
  // Scripted stand-ins for a call's speech (call-speech.ts): made by a check, never by a host.
  "packages/core/src/call-speech.ts:scriptedVoice>spoken":
    "a check's record; one text for each reply one scripted voice was asked to read, dropped with it",
  "packages/core/src/call-speech.ts:scriptedVoice>given":
    "a check's record; the voice and speed each of those replies was asked for in, dropped with it",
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
