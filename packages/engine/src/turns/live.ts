/** A reply while it streams: its whole text so far. It is not stored; the whole message follows. */
export interface LivePiece {
  taskId: string;
  turnId: string;
  messageId: string;
  text: string;
}

export type LiveListener = (piece: LivePiece) => void;

/** Hands what is not stored to the followers of its task, in order, as it happens. */
export class Live {
  readonly #followers = new Map<string, Set<LiveListener>>();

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
}
