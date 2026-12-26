// What a person sent into a running turn and its program hasn't said it took. A program answers at
// once that it has the words, and takes them later, between two steps: one that ends before then
// never gave them to its model.

import { UnansweredError } from "./adapter.ts";

export class Untaken {
  readonly #waits = new Map<string, PromiseWithResolvers<void>>();

  /** Settles once the program says it took the input `id`, or its turn is over (`over`). */
  wait(id: string): Promise<void> {
    const wait = Promise.withResolvers<void>();
    // One refused before anyone listens here is told by its caller.
    wait.promise.catch(() => {});
    this.#waits.set(id, wait);
    return wait.promise;
  }

  took(id: string): void {
    this.#waits.get(id)?.resolve();
    this.#waits.delete(id);
  }

  /**
   * The turn is over. One that `finished` took all it was given, said or not. After any other end
   * `never` says which input the program surely didn't take; of the rest nobody can tell.
   */
  over(finished: boolean, never: (id: string) => boolean): void {
    for (const [id, { resolve, reject }] of this.#waits) {
      if (finished) resolve();
      else if (never(id)) reject(new Error("The program ended before it took this."));
      else reject(new UnansweredError("The program never said whether it took this."));
    }
    this.#waits.clear();
  }
}
