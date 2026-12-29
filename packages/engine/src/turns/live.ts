import type { LivePiece, TryingAgain } from "../wire/frames.ts";

export type { LivePiece };

export type LiveListener = (piece: LivePiece) => void;
/** Told that a task's turn has its model asked again, or no longer (null). */
export type TryingListener = (taskId: string, turnId: string, trying: TryingAgain | null) => void;

/** Hands what is not stored to the followers of its task, in order, as it happens. */
export class Live {
  readonly #followers = new Map<string, Set<LiveListener>>();
  readonly #trying = new Map<string, { turnId: string; trying: TryingAgain }>();
  readonly #tryingListeners = new Set<TryingListener>();

  /** Returns the unfollow. */
  follow(taskId: string, listener: LiveListener): () => void {
    const followers = this.#followers.get(taskId) ?? new Set();
    this.#followers.set(taskId, followers);
    followers.add(listener);
    return () => {
      followers.delete(listener);
      if (followers.size === 0 && this.#followers.get(taskId) === followers) {
        this.#followers.delete(taskId);
      }
    };
  }

  publish(piece: LivePiece): void {
    for (const listener of [...(this.#followers.get(piece.taskId) ?? [])]) {
      try {
        listener(piece);
      } catch {
        // A follower's failure is its own: the turn goes on.
      }
    }
  }

  /** Keeps that the turn's model is asked again, for who follows its task later too. */
  tryAgain(taskId: string, turnId: string, trying: TryingAgain): void {
    this.#trying.set(taskId, { turnId, trying });
    this.#tellTrying(taskId, turnId, trying);
  }

  /** That is over for this turn; nothing when it wasn't so. */
  triedAgain(taskId: string, turnId: string): void {
    if (this.#trying.get(taskId)?.turnId !== turnId) return;
    this.#trying.delete(taskId);
    this.#tellTrying(taskId, turnId, null);
  }

  /** The task's turn whose model is asked again now, if one is. */
  tryingIn(taskId: string): { turnId: string; trying: TryingAgain } | undefined {
    return this.#trying.get(taskId);
  }

  /** Returns the unsubscribe. */
  onTrying(listener: TryingListener): () => void {
    this.#tryingListeners.add(listener);
    return () => this.#tryingListeners.delete(listener);
  }

  #tellTrying(taskId: string, turnId: string, trying: TryingAgain | null): void {
    for (const listener of [...this.#tryingListeners]) {
      try {
        listener(taskId, turnId, trying);
      } catch {
        // As a follower's.
      }
    }
  }
}
