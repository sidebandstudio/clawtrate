// A bot's answer on its way to Slack or Discord (#4187): in as many posts as it needs, in order,
// each at most once. Every post has an id of its own, written down before it is sent, and the
// service takes an id once. A post whose answer was lost is asked for again under the same id, and
// the service says what became of it. After that, or a restart, each post is known to be there, known
// not to be, or uncertain, and an uncertain one is never sent again.
import {
  CHAT_PART_MAX,
  chatLength,
  type ChatSend,
  type ChatSendFailure,
  type ChatSendOutcome,
} from "@clawtrate/core/chat-service";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../schema.ts";
import type { ServerClock } from "../server.ts";
import type { TaskFile } from "../wire/frames.ts";
import type { ChatOutcome, ChatPost, ChatReply } from "./chat.ts";
import { filesGoing, staysLine, type ChatFiles, type HandedOver } from "./service-files.ts";
import type { ChatCallResult, ChatSocket } from "./service-socket.ts";
import { splitAnswer } from "./service-split.ts";
import { withoutTables } from "./service-tables.ts";

/** An answer ready while the service can't be reached waits this long for it to come back. */
export const CHAT_HOLD_MS = 10 * 60_000;

/** The reply token of a Discord command, or of a message handed over where the app isn't. */
export interface ReplyToken {
  token: string;
  until: number;
}

const FAILURES: ReadonlySet<string> = new Set([
  "not-linked",
  "app-removed",
  "sign-in-ended",
  "permission-missing",
  "place-gone",
  "too-long",
  "too-late",
  "slow-down",
  "away",
  "refused",
]);

/** What became of a send. Anything the service wasn't to answer is uncertain. */
export function outcomeOf(result: ChatCallResult): ChatSendOutcome | "unsent" {
  if (result === "unsent") return result;
  if (result === "lost") return { outcome: "uncertain" };
  // Refused before the id was taken.
  if (result.ok === false) return { outcome: "failed", why: "refused" };
  const value = result.ok === true ? (result.value as Partial<ChatSendOutcome> | null) : null;
  if (value?.outcome === "posted") return { outcome: "posted" };
  if (value?.outcome === "failed" && FAILURES.has(String((value as { why?: unknown }).why)))
    return value as ChatSendOutcome;
  return { outcome: "uncertain" };
}

/** The outcome of a hand-over that is itself the post. */
const posted = (given: HandedOver): ChatSendOutcome =>
  given === "unsent" || "id" in given
    ? { outcome: "uncertain" }
    : (outcomeOf({ t: "answer", id: "", ok: true, value: given }) as ChatSendOutcome);

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface ChatOutOptions {
  db: DatabaseSync;
  clock: ServerClock;
  /** What the service's clock reads. */
  at: () => number;
  socket: ChatSocket;
  files: Pick<ChatFiles, "give">;
  /** The event's token, while there is one. In memory alone. */
  token: (seq: number) => ReplyToken | undefined;
  /** Whether the event's reply may only go by that token. */
  alone: (seq: number) => boolean;
  /** A send surely failed for a reason that is the link's. */
  failed: (linkId: string, why: string) => void;
  /** A post is there, so the link can post. */
  went: (linkId: string) => void;
  /** What stands with an answer its bot wrote after a read there (`reading.ts`); else empty. */
  written: (seq: number) => string;
  /** What stands over the answer (`headOf`); else empty. */
  head: (seq: number) => string;
}

/** One post of a reply: some of its words, the first under its head, or files. */
type Piece = { text: string; head: string } | { files: ChatReply["files"] };

const digestOfPiece = (piece: Piece): string =>
  digestOf("text" in piece ? piece.text : JSON.stringify(piece.files.map(({ id }) => id)));

const NAME_SHOWN = 80;
const QUESTION_SHOWN = 200;
/** Words on one line in which Discord and Clawtrate read no Markdown, no link and no mention. */
function plain(words: string, max: number): string {
  let shown = "";
  for (const sign of words.replaceAll("`", "'").replace(/\s+/g, " ").trim()) {
    // At the start any mark could begin a list or a heading.
    const mark = shown === "" ? /[!-/:-@[-`{-~]/ : /[\\*_~|<>[\]():@]/;
    const next = shown + sign.replace(mark, "\\$&");
    if (next.length > max) return `${shown.trimEnd()}…`;
    shown = next;
  }
  return shown;
}
/**
 * What stands over an answer that others in Discord read: its bot's name, as Discord shows every
 * post as Clawtrate's, and the question where nobody else there could see it.
 */
export const headOf = (bot: string, question: string): string =>
  [`**${plain(bot, NAME_SHOWN)}**`, question.trim() && `> ${plain(question, QUESTION_SHOWN)}`]
    .filter(Boolean)
    .join("\n") + "\n\n";

/** The words of a reply as they are posted, whole, and what goes with them and what stays. */
export function postedOf(
  { audience, files, service, text }: Pick<ChatReply, "audience" | "files" | "service" | "text">,
  alone: boolean,
  written: string,
): { text: string; go: TaskFile[]; stay: TaskFile[] } {
  const { go, stay } = filesGoing(service, alone, files);
  // Said to its person alone; for a place others read, the card said it.
  const said =
    alone || audience === "private" ? [written, stay.length > 0 ? staysLine(stay) : ""] : [];
  return { text: [withoutTables(text), ...said].filter(Boolean).join("\n\n"), go, stay };
}

/** A reply in the posts it takes. */
function piecesOf(reply: ChatReply, alone: boolean, written: string, head: string): Piece[] {
  const { go, text } = postedOf(reply, alone, written);
  const { service } = reply;
  const room = CHAT_PART_MAX[service] - head.length;
  const parts = splitAnswer(text, room, (part) => chatLength(service, part));
  return [
    ...parts.map((part, at) => ({ text: part, head: at === 0 ? head : "" })),
    // Slack shows them in one post; Discord takes each with its own.
    ...(service === "discord"
      ? go.map((file) => ({ files: [file] }))
      : go.length > 0
        ? [{ files: go }]
        : []),
  ];
}

export class ChatOut {
  readonly #options: ChatOutOptions;
  /** The last reply of each thread. */
  readonly #threads = new Map<string, Promise<unknown>>();

  constructor(options: ChatOutOptions) {
    this.#options = options;
  }

  /** What became of a reply the process before this one was posting (`ChatOptions.left`). */
  left(seq: number): ChatOutcome {
    const { db } = this.#options;
    db.prepare("UPDATE chat_posts SET state = 'uncertain' WHERE seq = ? AND state = 'sending'").run(
      seq,
    );
    db.prepare("UPDATE chat_posts SET state = 'failed' WHERE seq = ? AND state = 'written'").run(
      seq,
    );
    return this.#sum(seq);
  }

  /** Whether some of a reply is there though not all of it, and why the first that isn't failed. */
  missed(seq: number): { part: boolean; why: ChatSendFailure | null } {
    const rows = this.#options.db
      .prepare("SELECT state, why FROM chat_posts WHERE seq = ? ORDER BY part")
      .all(seq);
    return {
      part: rows.some(({ state }) => state === "posted"),
      why: (rows.find(({ why }) => why !== null)?.why ?? null) as ChatSendFailure | null,
    };
  }

  /** `ChatOptions.there`: also of a post still on its way, which nobody can call back. */
  there(seq: number): "all" | "unsure" | undefined {
    const states = this.#options.db
      .prepare("SELECT state FROM chat_posts WHERE seq = ?")
      .all(seq)
      .map((row) => row.state);
    if (states.includes("uncertain") || states.includes("sending")) return "unsure";
    return states.length > 0 && states.every((state) => state === "posted") ? "all" : undefined;
  }

  #sum(seq: number): ChatOutcome {
    const states = this.#options.db
      .prepare("SELECT state FROM chat_posts WHERE seq = ?")
      .all(seq)
      .map((row) => row.state);
    // What surely isn't there can still go; the person is told of what isn't sure all the same.
    if (states.length === 0 || states.includes("failed")) return "failed";
    return states.every((state) => state === "posted") ? "posted" : "uncertain";
  }

  /** `ChatOptions.post`: every post that isn't there yet, after what its thread still has to say. */
  readonly post: ChatPost = (reply, { seq, holds }) => {
    const { db } = this.#options;
    const { alone, head, written } = this.#options;
    const pieces = piecesOf(reply, alone(seq), written(seq), head(seq));
    transaction(db, () => {
      const had = db.prepare("SELECT part, digest, state FROM chat_posts WHERE seq = ?").all(seq);
      if (had.length === 0) {
        const write = db.prepare(
          "INSERT INTO chat_posts (send_id, seq, part, digest, state) VALUES (?, ?, ?, ?, 'written')",
        );
        pieces.forEach((piece, part) => write.run(randomUUID(), seq, part, digestOfPiece(piece)));
        return;
      }
      // Again: under a new id, as the service has used up the old one, and only in the same words.
      const same =
        had.length === pieces.length &&
        had.every(({ part, digest }) => digestOfPiece(pieces[Number(part)]!) === digest);
      if (!same) return;
      for (const { part, state } of had)
        if (state === "failed")
          db.prepare(
            "UPDATE chat_posts SET send_id = ?, state = 'written', why = NULL WHERE seq = ? AND part = ?",
          ).run(randomUUID(), seq, Number(part));
    });
    // Its own alone: once a press came too late, the next one writes the answer's posts anew.
    const rows = db
      .prepare(
        "SELECT send_id, part FROM chat_posts WHERE seq = ? AND state = 'written' ORDER BY part",
      )
      .all(seq);
    const thread = JSON.stringify([reply.linkId, reply.threadId]);
    const next = (this.#threads.get(thread) ?? Promise.resolve()).then(() =>
      this.#parts(reply, seq, pieces, rows, holds),
    );
    const settled = next.catch(() => {});
    this.#threads.set(thread, settled);
    void settled.then(() => {
      if (this.#threads.get(thread) === settled) this.#threads.delete(thread);
    });
    return next;
  };

  async #parts(
    { eventId, linkId, service, taskId, threadId }: ChatReply,
    seq: number,
    pieces: readonly Piece[],
    rows: readonly Record<string, unknown>[],
    holds: () => boolean,
  ): Promise<boolean | "ended"> {
    const { alone, at, clock, db, files, socket, token } = this.#options;
    const put = (sendId: string, state: string, why: string | null = null): void => {
      db.prepare("UPDATE chat_posts SET state = ?, why = ? WHERE send_id = ?").run(
        state,
        why,
        sendId,
      );
    };
    const until = clock.now() + CHAT_HOLD_MS;
    let ended = false;
    for (const row of rows) {
      const sendId = String(row.send_id);
      const piece = pieces[Number(row.part)]!;
      /** At Slack a file is there before the post that shows it: no part of any post yet. */
      let what: ChatSend["what"] | undefined =
        "text" in piece ? { as: "post", text: piece.head + piece.text } : undefined;
      let sent: ChatSendOutcome | "unsent" = "unsent";
      /** The call whose answer was lost. From then on only the same one may go. */
      let lost: Omit<ChatSend, "t" | "id" | "kind"> | undefined;
      while (sent === "unsent") {
        // Nobody may be left to come back for once it may no longer go.
        const reach = holds() && (await socket.within(until - clock.now()));
        // Read again at the last moment: from here to the send nothing else runs.
        if (!holds()) {
          ended = lost === undefined;
          break;
        }
        if (!reach || (lost !== undefined && clock.now() >= until)) break;
        const reply = token(seq);
        // Without the address that this person alone sees, it would go to everyone there.
        if (alone(seq) && (reply === undefined || clock.now() >= reply.until)) {
          if (lost === undefined) sent = { outcome: "failed", why: "too-late" };
          break;
        }
        const to = { sendId, at: at(), threadId: threadId! };
        if ("files" in piece && service === "discord") {
          put(sendId, "sending");
          const [file] = piece.files;
          sent = posted(
            await files.give(linkId, taskId, file!, {
              ...to,
              eventId,
              ...(reply && { reply: reply.token }),
            }),
          );
          break;
        }
        if ("files" in piece && what === undefined) {
          const handed: string[] = [];
          for (const file of piece.files) {
            if (!holds()) break;
            const given = await files.give(linkId, taskId, file);
            if (typeof given === "object" && "id" in given) handed.push(given.id);
          }
          if (holds() && handed.length < piece.files.length) {
            sent = { outcome: "failed", why: "refused" };
            break;
          }
          what = { as: "files", files: handed };
          // Time has passed: everything is read again.
          continue;
        }
        put(sendId, "sending");
        const call = lost ?? {
          ...to,
          eventId,
          linkId,
          ...(reply && { reply: reply.token }),
          ...(piece === pieces.at(-1) && { last: true as const }),
          what: what!,
        };
        const result = await socket.ask({ kind: "send", ...call });
        if (result === "lost") {
          lost = call;
          continue;
        }
        // Refused before the service looked at the id: that says nothing of the first time.
        if (lost !== undefined && result !== "unsent" && !result.ok) break;
        sent = outcomeOf(result);
        if (sent === "unsent" && lost === undefined) put(sendId, "written");
      }
      // It may have arrived, and nobody said.
      if (sent === "unsent" && lost !== undefined) sent = { outcome: "uncertain" };
      if (sent === "unsent") break;
      put(sendId, sent.outcome, sent.outcome === "failed" ? sent.why : null);
      if (sent.outcome === "failed") this.#options.failed(linkId, sent.why);
      if (sent.outcome === "posted") this.#options.went(linkId);
      // Nothing goes after a gap: what follows is for the person to send.
      if (sent.outcome !== "posted") break;
    }
    db.prepare("UPDATE chat_posts SET state = 'failed' WHERE seq = ? AND state = 'written'").run(
      seq,
    );
    if (ended) return "ended";
    const sum = this.#sum(seq);
    if (sum === "uncertain") throw new Error("It may have been posted.");
    return sum === "posted";
  }

  async send(send: Omit<ChatSend, "t" | "id" | "kind">): Promise<ChatSendOutcome | "unsent"> {
    return outcomeOf(await this.#options.socket.ask({ kind: "send", ...send }));
  }
}
