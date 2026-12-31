// What a connection that hasn't said it understands retries is sent of a task: its turns and
// events as an app from before retries folds them. Such an app files a queued turn under its
// message and draws that message, then, as one waiting to be sent, with controls the engine
// refuses for a retry; and it never removes a queued retry that is cancelled. So, for it alone, a
// retry's own turn names its own id where it would name its message, which no message of the task
// has: the original stays once, in history, never waiting, and a queued retry's cancellation
// removes that turn the way the app removes any queued turn.
// - A RUNNING retry is drawn at the conversation's end, with its Stop, on that run alone.
// - An ENDED retry (failed, handed or not) is drawn ABOVE the original message on 0.2.18 and
//   0.2.25, live and reopened: those releases place a run whose anchor matches no message before
//   the first user message. Its Try again is refused by the app itself before anything is sent.
//   A safe representation of an ended retry is required before retries are offered to anyone.
// Nothing else changes: not the record, not a real message's id, not a receipt, and not an
// ordinary queued message.
import { DECLINES } from "@clawtrate/agents";
import { withQuotes } from "./turns/quotes.ts";
import { withoutUsed } from "./turns/usage.ts";
import type { StoredEvent } from "./types.ts";
import type { AgentRequest, AskedFile, Message, RequestAction, Turn } from "./wire/frames.ts";

/** A turn as such a connection is sent it: a retry's own names its own id as its message. */
export function olderTurn(turn: Turn): Turn {
  return turn.retryOf === undefined ? turn : { ...turn, messageId: turn.id };
}

/**
 * An event as such a connection is sent it, with its sequence and ids as stored:
 * - a retry's own turn queued names its own id as its message;
 * - a queued retry cancelled is that turn cancelled, its id as both turn and message.
 */
export function olderEvent(event: StoredEvent): StoredEvent {
  const { kind, payload } = event;
  if (kind === "turn.queued" && typeof payload.retryOf === "string") {
    return { ...event, payload: { ...payload, messageId: payload.turnId } };
  }
  if (kind === "turn.retry.cancelled" && typeof payload.retryTurnId === "string") {
    const turnId = payload.retryTurnId;
    return { ...event, kind: "turn.cancelled", payload: { turnId, messageId: turnId } };
  }
  return event;
}

/** A snapshot or a page of history, its turns as such a connection is sent them. */
export function olderTurns<T extends { turns: Turn[] }>(held: T): T {
  return held.turns.some((turn) => turn.retryOf !== undefined)
    ? { ...held, turns: held.turns.map(olderTurn) }
    : held;
}

/**
 * What a connection's app understands, as it said (`connection.understands`): `retries`, a retry's
 * own turn as kept; `recovery`, what a restart did to a turn (`Turn.recovery`); `quotes`, a
 * message's passages (`Message.quotes`).
 */
export interface View {
  retries: boolean;
  recovery: boolean;
  quotes: boolean;
  /** An email a bot asks to send, with its exact content (`RequestAction.mail`). */
  mail: boolean;
  /** The files a bot asks to send another bot (`AgentRequest.files`). */
  files: boolean;
  /** Which of a bot's words were on the way to its answer (`Message.progress`). */
  progress: boolean;
  /** The files that go with an email (`MailSend.files`). */
  mailFiles: boolean;
  /** The engine's cards for T3 Code, the message shown whole on them (`AgentRequest.byOwner`). */
  t3Code: boolean;
  /** A draft a bot asks to save, with its exact words (`RequestAction.draft`). */
  drafts: boolean;
}

/** The longest text of an approval that a released app shows whole. */
const OLDER_PROMPT_CHARS = 2_048;

/** What an app that can't show all of the files is told, in place of the bot's request. */
export const OLDER_FILES_PROMPT =
  "A bot wants to send files to another bot. Update Clawtrate to see the files and decide.";

/** A name with each character that may not show written as its code, such as "[U+3164]". */
const withCodes = (name: string): string =>
  name.replace(
    /[\p{Default_Ignorable_Code_Point}\u2800]/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
  );

/** A file's size in words: "640 KB", "8.2 MB". */
const sizeWords = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * A request, or its `request.changed` payload, as an app that doesn't read a request's files is
 * sent it: every file by name and size ahead of the bot's request, in the words it shows. When they
 * would be more than such an app shows whole, it is offered only Don't allow: a yes is for files
 * the person was shown.
 */
function withoutFiles<T extends { prompt?: unknown; options?: unknown; files?: unknown }>(
  request: T,
): T {
  if (request.files === undefined) return request;
  const { files, ...rest } = request;
  const named = (files as AskedFile[]).map(
    ({ name, size }) => `${JSON.stringify(withCodes(name))} (${sizeWords(size ?? 0)})`,
  );
  const prompt = `Files to send: ${named.join(", ")}. ${String(request.prompt)}`;
  return prompt.length <= OLDER_PROMPT_CHARS
    ? ({ ...rest, prompt } as T)
    : ({
        ...rest,
        prompt: OLDER_FILES_PROMPT,
        options: [{ id: "decline", label: "Don't allow" }],
      } as unknown as T);
}

/** What an app that doesn't read emails is told of one, in place of the bot's request. */
export const olderMailPrompt = (from: string): string =>
  `A bot wants to send an email from ${from}. Update Clawtrate to see the email and decide.`;

/**
 * A request, or its `request.changed` payload, as an app that doesn't read emails is sent it: no
 * email, and only Don't send, which it draws as a Deny. Such an app can't show what would go, so it
 * is never offered Send. Any other request is as kept.
 */
function withoutMail<T extends { prompt?: unknown; options?: unknown; action?: unknown }>(
  request: T,
): T {
  const action = request.action as RequestAction | undefined;
  if (action?.mail === undefined) return request;
  const { mail, ...rest } = action;
  return {
    ...request,
    prompt: olderMailPrompt(mail.from),
    options: [{ id: "decline", label: "Don't send" }],
    action: rest,
  };
}

/**
 * A request, or its `request.changed` payload, as an app that isn't sent a draft's words is sent it:
 * the same request with its Allow and Decline, and nothing of the draft but its account. Any other
 * request is as kept.
 */
function withoutDraft<T extends { action?: unknown }>(request: T): T {
  if ((request.action as RequestAction | undefined)?.draft === undefined) return request;
  const { action: _action, ...rest } = request;
  return rest as unknown as T;
}

/** What an app that doesn't show the engine's cards for T3 Code whole is told of a yes to one. */
export const T3_CARD_ELSEWHERE =
  "Allow this in Clawtrate on a computer, where you can see all of it.";

/**
 * An open card for T3 Code, or its `request.changed` payload, as an app that doesn't say it shows
 * them is sent it: such an app may leave out the message a yes would send, so it is offered the no
 * alone, and told where the yes is. Any other request is as kept, one that offers no yes included
 * (`devices/accounts.ts`).
 */
function withoutT3Yes<
  T extends { prompt?: unknown; options?: unknown; status?: unknown; byOwner?: unknown },
>(request: T): T {
  if (request.byOwner !== true || request.status !== "open") return request;
  const given = request.options as AgentRequest["options"];
  const options = given.filter(({ id }) => DECLINES.has(id));
  if (options.length === given.length) return request;
  return { ...request, prompt: `${String(request.prompt)}\n${T3_CARD_ELSEWHERE}`, options };
}

/**
 * A turn as an app that doesn't read `recovery` is sent it: work whose outcome is not known after
 * a restart is an ordinary stopped turn, with nothing that offers to send its message again, which
 * such an app offers for any turn stopped at a restart. Every other turn is as kept.
 */
function withoutRecovery(turn: Turn): Turn {
  if (turn.recovery?.outcome !== "unknown") return turn;
  const { recovery: _recovery, ...rest } = turn;
  return { ...rest, failureKind: null };
}

/** An event as such an app is sent it: such a turn's end is an ordinary stop. */
function eventWithoutRecovery(event: StoredEvent): StoredEvent {
  const { kind, payload } = event;
  const recovery = payload.recovery as { outcome?: unknown } | undefined;
  if (kind !== "turn.ended" || recovery?.outcome !== "unknown") return event;
  const { recovery: _recovery, failureKind: _failure, ...rest } = payload;
  return { ...event, payload: rest };
}

/**
 * A message, or its `message.sent` payload, as an app that doesn't read quotes is sent it: such an
 * app drops `quotes`, so its passages and comments come as text before its own words, as its bot
 * is given them. A quote-only message is then not empty.
 */
function withoutQuotes<T extends { text?: unknown; quotes?: unknown }>(message: T): T {
  if (message.quotes === undefined) return message;
  const { quotes, ...rest } = message;
  return { ...rest, text: withQuotes(String(message.text), quotes as Message["quotes"]) } as T;
}

/**
 * A message as an app that doesn't ask for the mark is sent it: such an app may fold marked words
 * away, and everything a bot says stays in the chat (#4730).
 */
function withoutProgress(message: Message): Message {
  if (message.progress === undefined) return message;
  const { progress: _progress, ...rest } = message;
  return rest;
}

/** An event that puts or drops a file kept for an email's card (`tools/put.ts`). */
export const cardFile = ({ kind, payload }: StoredEvent): boolean =>
  (kind === "file.put" || kind === "file.dropped") && payload.requestId !== undefined;

/**
 * Whether a connection with `view` is sent an event at all. Only one that asks is sent the mark; that
 * a message isn't marked any more goes to all, as an app can hold marks an engine from before this
 * sent it. An app that isn't sent an email's files whole is sent nothing of them, not even that
 * there are any.
 */
export const sentTo = (event: StoredEvent, view: View): boolean =>
  (view.progress || event.kind !== "message.progress" || event.payload.progress !== true) &&
  ((view.mail && view.mailFiles) || !cardFile(event));

/**
 * A request, or its `request.changed` payload, with its `address` as the last line of its words for
 * `owners`, the owner's own devices; any other connection is sent none of it, nor the files of a card
 * that only the owner may allow.
 */
function withAddress<
  T extends {
    prompt?: unknown;
    address?: unknown;
    ownerOnly?: unknown;
    files?: unknown;
    text?: unknown;
    textCut?: unknown;
  },
>(request: T, owners: boolean): T {
  if (!owners && request.ownerOnly === true && request.files !== undefined) {
    // The ordinary tool approval can repeat a file name in its caption or message too.
    const { files: _files, address: _address, text: _text, textCut: _cut, ...rest } = request;
    return {
      ...rest,
      prompt: "Only the computer's owner can approve these files.",
    } as unknown as T;
  }
  if (request.address === undefined) return request;
  const { address, ...rest } = request;
  if (!owners) return rest as unknown as T;
  return {
    ...rest,
    prompt: `${String(request.prompt)}\nAddress: ${String(address)}`,
  } as unknown as T;
}

/** A request, or its `request.changed` payload, as a connection with `view` is sent it. */
function viewRequest<
  T extends { prompt?: unknown; options?: unknown; action?: unknown; files?: unknown },
>(request: T, view: View): T {
  // One that reads emails and not their files would show Send without what goes with it.
  const { mail } = (request.action as RequestAction | undefined) ?? {};
  const whole = view.mail && (view.mailFiles || mail?.files === undefined);
  const mailed = whole ? request : withoutMail(request);
  // A draft's words go where an email's do, to an app that shows both.
  const drafted = view.mail && view.drafts ? mailed : withoutDraft(mailed);
  const shown = view.t3Code ? drafted : withoutT3Yes(drafted);
  return view.files ? shown : withoutFiles(shown);
}

/** An event as a connection with `view` is sent it. `owners`: it is one of the owner's own devices. */
export function viewEvent(given: StoredEvent, view: View, owners = false): StoredEvent {
  // Who said it or named it and whose words a brief's list holds (`turns/speaker.ts`), the first
  // message it came from (`turns/first-message.ts`), which instructions a conversation has
  // (`turns/made-on.ts`), which messages a bot is given of an open chat (`turns/chat-note.ts`), the
  // chats a Google account was read in that it is from (`connections/google-models.ts`) and which
  // files two devices may have in a draft (`tools/put.ts`) are the engine's own record: no client is
  // sent them.
  const {
    speaker: _speaker,
    titledBy: _titled,
    firstMessageId: _first,
    givenHash: _given,
    readService: _read,
    readUnproven: _unproven,
    chatNote: _note,
    googleFrom: _google,
    twoDrafts: _drafts,
    ...payload
  } = given.payload;
  const own = [
    "speaker",
    "titledBy",
    "firstMessageId",
    "givenHash",
    "readService",
    "readUnproven",
    "chatNote",
    "googleFrom",
    "twoDrafts",
  ].some((key) => key in given.payload);
  const event = own ? { ...given, payload } : given;
  const kept = withoutUsed(event);
  const retried = view.retries ? kept : olderEvent(kept);
  const recovered = view.recovery ? retried : eventWithoutRecovery(retried);
  const asked =
    recovered.kind === "request.changed"
      ? viewRequest(withAddress(recovered.payload, owners), view)
      : recovered.payload;
  const mailed = asked === recovered.payload ? recovered : { ...recovered, payload: asked };
  return view.quotes || mailed.kind !== "message.sent"
    ? mailed
    : { ...mailed, payload: withoutQuotes(mailed.payload) };
}

/** A snapshot or a page of history as a connection with `view` is sent it; `owners` as `viewEvent`. */
export function viewHeld<
  T extends { turns: Turn[]; messages: Message[]; requests?: AgentRequest[] },
>(held: T, view: View, owners = false): T {
  const asked =
    held.requests === undefined
      ? held
      : {
          ...held,
          requests: held.requests.map((each) => viewRequest(withAddress(each, owners), view)),
        };
  const retried = view.retries ? asked : olderTurns(asked);
  const marked = view.progress
    ? retried
    : { ...retried, messages: retried.messages.map(withoutProgress) };
  const quoted = view.quotes ? marked : { ...marked, messages: marked.messages.map(withoutQuotes) };
  if (view.recovery || !quoted.turns.some((turn) => turn.recovery?.outcome === "unknown")) {
    return quoted;
  }
  return { ...quoted, turns: quoted.turns.map(withoutRecovery) };
}

type Marked = { notRun?: string };

/** A routine without the mark of its daily run limit; one the weekly limit marked is as kept. */
function withoutDailyMark<T extends Marked>(checkIn: T): T {
  if (checkIn.notRun !== "run-limit") return checkIn;
  const { notRun: _, ...rest } = checkIn;
  return rest as T;
}

/**
 * A `checkin.get` or `checkins.list` answer as an app that doesn't read a one-time routine's mark
 * for its bot's daily run limit (`notRun: "run-limit"`, `connection.understands` with
 * `dailyNotRun`) is sent it. Such an app knows only the weekly limit's mark, and would say the
 * weekly limit stopped it; without the mark it shows as any one-time routine that is off, as it
 * did before. Every other answer is as kept.
 */
export function viewCheckIns(kind: string, value: unknown): unknown {
  if (kind === "checkin.get") return withoutDailyMark(value as Marked);
  if (kind !== "checkins.list") return value;
  const page = value as { checkIns: Marked[] };
  return { ...page, checkIns: page.checkIns.map(withoutDailyMark) };
}
