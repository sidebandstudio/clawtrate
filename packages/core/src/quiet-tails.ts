// Reading the last rows of a task whose preview may be a quiet line (F-560, F-590), for a host that
// keeps its own memory of what it read and asks for it (`ClientOptions.readQuietTail`): the iPhone,
// whose connection never writes. The gateway's skill note and its update notice move a task's
// `updatedAt` and become its listed preview, but its row doesn't say so, and the phone may not hold
// the task's history: a chat that was left, or a launch since. So, once for the row a task it has
// read lists, the client reads that task's last few rows (`chat.history`, read scope only), and the
// bot's skill changes when a row there has the note's form (`skills.workshop.changes`, read scope
// too), and keeps what their end says of that row (`QuietTail`). Asked for after the list held the
// row, the read holds whatever made it: a row moved since, by a newer reply or a change without a
// preview, matches no tail and is read again. Each is tied to the gateway named when it was asked
// for, and counts for no other, at the same address too. Nothing is marked read on the gateway. A
// read that fails, or a guess that was wrong, leaves the task as the gateway lists it until its row
// changes.
// docs/decisions.md, "The gateway's skill notes", records why.

import { asRecord, botIdFromSessionKey, mapHistory, startedTaskSince } from "./mapping.ts";
import { historyHoldsRow, quietEnd, tailHoldsRow } from "./quiet-lines.ts";
import { SESSION_NOTICE_PREVIEW } from "./session-notices.ts";
import { MAX_SKILL_CHANGES, reviewNotes, reviewWrote, skillNoteOf } from "./skill-notes.ts";
import type { ClawtrateState, QuietTail, Task } from "./types.ts";
import { updateNoticeScope } from "./update-notice.ts";

/** The rows a read of a task's end asks for: a few quiet lines and what came before them. */
export const QUIET_TAIL_ROWS = 8;
/** The characters of each row's text it asks for: more than a note folds (`MAX_SKILL_NOTE_CHARS`). */
export const QUIET_TAIL_CHARS = 4_096;
/** Reads of a task's end on one connection, at most: the newest rows first. */
export const MAX_QUIET_TAIL_READS = 32;
/** How a skill note's listed preview starts (`skillNoteText`, its code marks taken off). */
const NOTE_PREVIEW_START = "💾 Learned: ";

/** What the reads use of the client. */
export type QuietTailContext = {
  state(): ClawtrateState;
  setTails(tails: Record<string, QuietTail>): void;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Changes with every hello and close (the client's `epoch`). */
  connection(): number;
  /** The gateway marks its skill notes (`mapHistory`'s `skillNotesMarked`). */
  marksSkillNotes(): boolean;
  /** Whether the host has read this task on this gateway; never on a host that asks for no reads. */
  hasRead(gatewayId: string, key: string): boolean;
};

/** A task to read, as the list held it, and the gateway it is on. */
type Wanted = { task: Task; gatewayId: string };

/** One read at a time, at most `MAX_QUIET_TAIL_READS` on a connection, newest tasks first. */
/** How long a tail read waits for the bot's skill changes before its end is not known. */
const SKILL_LIST_WAIT_MS = 2_000;

export class QuietTailReads {
  private readonly ctx: QuietTailContext;
  private reading = false;
  /** The connection the count is of, and its reads so far. */
  private connection = -1;
  private reads = 0;

  constructor(ctx: QuietTailContext) {
    this.ctx = ctx;
  }

  /**
   * After the list, the connection or the gateway's identity changed: the tails of rows no longer
   * listed, or of any gateway but the one named now, go. Then the next read.
   */
  onTasks(): void {
    const state = this.ctx.state();
    const { gatewayId } = state.connection;
    if (this.ctx.connection() !== this.connection) {
      this.connection = this.ctx.connection();
      this.reads = 0;
    }
    const tails = state.quietTails ?? {};
    const kept = Object.entries(tails).filter(([key, tail]) =>
      tailHoldsRow(this.listed(state, key), tail, gatewayId),
    );
    if (kept.length !== Object.keys(tails).length) this.ctx.setTails(Object.fromEntries(kept));
    this.next();
  }

  private listed(state: ClawtrateState, key: string): Task | undefined {
    return Object.values(state.tasksByBot)
      .flat()
      .find((task) => task.key === key);
  }

  /**
   * The newest listed task the host has read whose preview may be a quiet line that nothing
   * vouches for yet.
   */
  private wanted(state: ClawtrateState): Wanted | null {
    const { connection, discovery } = state;
    if (connection.status !== "connected" || connection.canWrite || discovery.status !== "ready")
      return null;
    const { gatewayId } = connection;
    if (gatewayId === null) return null;
    const scope = updateNoticeScope(state);
    const followed = Boolean(scope.updated?.some((run) => run.gatewayId === scope.gatewayId));
    let best: Task | null = null;
    for (const task of Object.values(state.tasksByBot).flat()) {
      if (task.preview === null || task.updatedAt === null) continue;
      if (best && (best.updatedAt ?? 0) >= task.updatedAt) continue;
      const shaped =
        task.preview.startsWith(NOTE_PREVIEW_START) ||
        SESSION_NOTICE_PREVIEW.test(task.preview) ||
        (followed && task.key === scope.mainKey);
      if (!shaped || tailHoldsRow(task, state.quietTails?.[task.key], gatewayId)) continue;
      if (!this.ctx.hasRead(gatewayId, task.key)) continue;
      // A history read after the list held this row already says.
      if (historyHoldsRow(task, state.transcripts[task.key])) continue;
      best = task;
    }
    return best && { task: best, gatewayId };
  }

  private next(): void {
    if (this.reading || this.reads >= MAX_QUIET_TAIL_READS) return;
    const wanted = this.wanted(this.ctx.state());
    if (!wanted) return;
    const { task } = wanted;
    this.reading = true;
    this.reads += 1;
    const connection = this.connection;
    void this.read(wanted).then((tail) => {
      this.reading = false;
      // It says something only of the gateway, connection and row it was asked for: one that has
      // gone or moved meanwhile is left, and read again if it's still wanted.
      const state = this.ctx.state();
      const still =
        this.ctx.connection() === connection &&
        tailHoldsRow(this.listed(state, task.key), tail, state.connection.gatewayId);
      if (still) this.ctx.setTails({ ...state.quietTails, [task.key]: tail });
      this.onTasks();
    });
  }

  /** What the task's last rows say of the row it listed when they were asked for. */
  private async read({ task, gatewayId }: Wanted): Promise<QuietTail> {
    const scope = updateNoticeScope(this.ctx.state());
    const row = { gatewayId, updatedAt: task.updatedAt, preview: task.preview };
    try {
      const history = asRecord(
        await this.ctx.request("chat.history", {
          sessionKey: task.key,
          limit: QUIET_TAIL_ROWS,
          maxChars: QUIET_TAIL_CHARS,
        }),
      );
      const marked = this.ctx.marksSkillNotes();
      const bot = botIdFromSessionKey(task.key);
      // A note is quiet only as the open chat folds it: when the bot's list of skill changes
      // shows its review wrote it. A refused list leaves the end not known.
      const noted =
        Array.isArray(history?.messages) &&
        history.messages.some((row) => skillNoteOf(row, marked, () => true));
      let waited: ReturnType<typeof setTimeout> | undefined;
      const reviews =
        bot && noted
          ? reviewNotes(
              await Promise.race([
                this.ctx.request("skills.workshop.changes", {
                  agentId: bot,
                  limit: MAX_SKILL_CHANGES,
                }),
                // A slow list would hold every other task's tail behind this one: not known.
                new Promise<never>((_, reject) => {
                  waited = setTimeout(
                    () => reject(new Error(`No answer in ${SKILL_LIST_WAIT_MS} ms.`)),
                    SKILL_LIST_WAIT_MS,
                  );
                }),
              ]).finally(() => clearTimeout(waited)),
              task.key,
            )
          : new Map<string, string>();
      const items = mapHistory(history?.messages, {
        startedAt: startedTaskSince(history),
        skillNotesMarked: marked,
        skillNoteConfirmed: (note, text) => reviewWrote(reviews, bot, note, text),
      });
      return { ...row, end: quietEnd(task, { items, hasMore: history?.hasMore === true }, scope) };
    } catch {
      // Not known: the task shows as the gateway lists it until its row changes.
      return { ...row, end: null };
    }
  }
}
