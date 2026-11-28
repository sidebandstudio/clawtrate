// Reading the last rows of a task whose preview may be a quiet line (F-560, F-590), for a viewer
// that keeps its own memory of what it read: a connection that doesn't write, as the iPhone's
// always is. The gateway's skill note and its update notice move a task's `updatedAt` and become
// its listed preview, but its row doesn't say so, and the viewer may not hold the task's history:
// a chat that was left, or a launch since. So, once for the row a task lists, the client reads that
// task's last few rows (`chat.history`, read scope only) and keeps what their end says of that row
// (`QuietTail`). Asked for after the list held the row, the read holds whatever made it: a row
// moved since, by a newer reply or a change without a preview, matches no tail and is read again.
// Nothing is marked read on the gateway. A read that fails, or a guess that was wrong, leaves the
// task as the gateway lists it. docs/decisions.md, "The gateway's skill notes", records why.

import { asRecord, historyHoldsRow, mapHistory, quietEnd, startedTaskSince } from "./mapping.ts";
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
};

const sameRow = (task: Task, tail: QuietTail | undefined) =>
  tail?.updatedAt === task.updatedAt && tail.preview === task.preview;

/** One read at a time, at most `MAX_QUIET_TAIL_READS` on a connection, newest tasks first. */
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
   * After the list or the connection changed: the tails of rows no longer listed go, and on a new
   * connection so do those that found nothing quiet, which are read once more. Then the next read.
   */
  onTasks(): void {
    const state = this.ctx.state();
    const fresh = this.ctx.connection() !== this.connection;
    if (fresh) {
      this.connection = this.ctx.connection();
      this.reads = 0;
    }
    const tails = state.quietTails ?? {};
    const listed = Object.values(state.tasksByBot).flat();
    const keep = (key: string, tail: QuietTail) => {
      const task = listed.find((each) => each.key === key);
      return task !== undefined && sameRow(task, tail) && (!fresh || tail.end !== null);
    };
    const kept = Object.entries(tails).filter(([key, tail]) => keep(key, tail));
    if (kept.length !== Object.keys(tails).length) this.ctx.setTails(Object.fromEntries(kept));
    this.next();
  }

  /** The newest listed task whose preview may be a quiet line that nothing vouches for yet. */
  private wanted(state: ClawtrateState): Task | null {
    const { connection, discovery } = state;
    if (connection.status !== "connected" || connection.canWrite || discovery.status !== "ready")
      return null;
    const scope = updateNoticeScope(state);
    const followed = Boolean(scope.updated?.some((run) => run.gatewayId === scope.gatewayId));
    let best: Task | null = null;
    for (const task of Object.values(state.tasksByBot).flat()) {
      if (task.preview === null || task.updatedAt === null) continue;
      if (best && (best.updatedAt ?? 0) >= task.updatedAt) continue;
      const shaped =
        task.preview.startsWith(NOTE_PREVIEW_START) || (followed && task.key === scope.mainKey);
      if (!shaped || sameRow(task, state.quietTails?.[task.key])) continue;
      // A history read after the list held this row already says.
      if (historyHoldsRow(task, state.transcripts[task.key])) continue;
      best = task;
    }
    return best;
  }

  private next(): void {
    if (this.reading || this.reads >= MAX_QUIET_TAIL_READS) return;
    const task = this.wanted(this.ctx.state());
    if (!task) return;
    this.reading = true;
    this.reads += 1;
    const connection = this.connection;
    void this.read(task).then((tail) => {
      this.reading = false;
      // A read the connection's end cut off says nothing; the next connection reads its own.
      if (this.ctx.connection() !== connection) return this.onTasks();
      this.ctx.setTails({ ...this.ctx.state().quietTails, [task.key]: tail });
      this.next();
    });
  }

  /** What the task's last rows say of the row it listed when they were asked for. */
  private async read(task: Task): Promise<QuietTail> {
    const row = { updatedAt: task.updatedAt, preview: task.preview };
    const scope = updateNoticeScope(this.ctx.state());
    try {
      const history = asRecord(
        await this.ctx.request("chat.history", {
          sessionKey: task.key,
          limit: QUIET_TAIL_ROWS,
          maxChars: QUIET_TAIL_CHARS,
        }),
      );
      const items = mapHistory(history?.messages, {
        startedAt: startedTaskSince(history),
        skillNotesMarked: this.ctx.marksSkillNotes(),
      });
      return { ...row, end: quietEnd(task, { items, hasMore: history?.hasMore === true }, scope) };
    } catch {
      // Not known: the task shows as the gateway lists it, and is read again on the next connection.
      return { ...row, end: null };
    }
  }
}
