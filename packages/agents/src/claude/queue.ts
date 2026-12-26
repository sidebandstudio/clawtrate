/** Values pushed now and read later with `for await`. `end` finishes the reading once what was pushed is read. */
export class AsyncQueue<T> implements AsyncIterableIterator<T> {
  readonly #items: T[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  #error: { readonly error: unknown } | null = null;
  #reading = false;
  #handled: (() => void)[] = [];

  push(item: T): void {
    if (this.#ended) return;
    this.#items.push(item);
    this.#wake?.();
  }

  /** Whether the reader hasn't got `item` yet. */
  holds(item: T): boolean {
    return this.#items.includes(item);
  }

  /** With an error, the reading throws it after the last value. */
  end(error?: { readonly error: unknown }): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#error = error ?? null;
    this.#wake?.();
    this.#settle();
  }

  /**
   * Resolves once the reader has handled every value pushed so far: it has come back for another
   * with none left (or the reading has ended).
   */
  handled(): Promise<void> {
    if (this.#ended || (this.#reading && this.#items.length === 0)) return Promise.resolve();
    return new Promise((resolve) => this.#handled.push(resolve));
  }

  async next(): Promise<IteratorResult<T>> {
    while (this.#items.length === 0 && !this.#ended) {
      this.#reading = true;
      this.#settle();
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
    this.#reading = false;
    this.#wake = null;
    if (this.#items.length > 0) return { value: this.#items.shift()!, done: false };
    if (this.#error) throw this.#error.error;
    return { value: undefined, done: true };
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this;
  }

  #settle() {
    for (const resolve of this.#handled.splice(0)) resolve();
  }
}
