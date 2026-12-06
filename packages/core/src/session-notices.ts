// OpenClaw's notice to a bot's main task that a task it watches changed: one line per changed
// task, `Session "<key>" changed (other actor). Reconcile before acting: session_status sessionKey
// "<key>" changesSince <n>.` (`sessionStateNoticeText`, OpenClaw 2026.10.6
// `dist/session-state-events-*.mjs` and 2026.11.10 `dist/session-state-notices-*.mjs`), joined by
// line breaks when several are run at once. The gateway runs it as a turn of its own (#1061), so a
// task's list row can preview it. The bot didn't say it and no person wrote it: the conversation
// draws it as the gateway's line, and it is never a task's preview or the reason a task is
// unread. On 2026.10.6 the row's provenance says the gateway wrote it from the session event source
// only this notice uses (`mapping.ts`, `sessionNoticeOf`), and its text is recognised by this exact
// form only. On 2026.11.10 a client's `wake` uses that source too, so there it stays the event
// line it is today (docs/decisions.md, "The gateway's system events").

/** The `sourceTool` the gateway gives the notice's row: its session-event source (`source: "session"`). */
export const SESSION_NOTICE_SOURCE = "session";

const NOTICE_LINE =
  /^Session "([^"\s]+)" changed \(other actor\)\. Reconcile before acting: session_status sessionKey "\1" changesSince \d+\.$/;

/** Whether a row's text is the notice and nothing else: each of its lines one notice, exactly. */
export const isSessionNoticeText = (text: string): boolean =>
  text.split("\n").every((line) => NOTICE_LINE.test(line));

/** How a task's listed preview of the notice starts: what makes it worth reading the task's end. */
export const SESSION_NOTICE_PREVIEW = /^Session "[^"\s]+" changed \(other actor\)\. Reconcile/;
