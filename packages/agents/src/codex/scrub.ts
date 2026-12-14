// Values no event or error may show.

const HIDDEN = "[hidden]";

export class Secrets {
  /** Longest first, so a secret that contains another is hidden whole. */
  readonly #values: readonly string[];

  constructor(values: readonly (string | undefined)[]) {
    const kept = values.filter((value): value is string => Boolean(value));
    this.#values = [...new Set(kept)].sort((a, b) => b.length - a.length);
  }

  text(text: string): string {
    return this.#values.reduce((shown, secret) => shown.split(secret).join(HIDDEN), text);
  }

  /** A copy of `value` with every secret in its strings hidden. */
  value<T>(value: T): T {
    if (this.#values.length === 0) return value;
    if (typeof value === "string") return this.text(value) as T;
    if (Array.isArray(value)) return value.map((item: unknown) => this.value(item)) as T;
    if (typeof value === "object" && value !== null) {
      const entries = Object.entries(value).map(([key, item]) => [key, this.value(item)]);
      return Object.fromEntries(entries) as T;
    }
    return value;
  }

  /**
   * Text still arriving, hidden and without its end where that end could be the start of a
   * secret, so a secret split across two pieces never shows in part.
   */
  streamed(text: string): string {
    const shown = this.text(text);
    for (let cut = Math.min(shown.length, this.#longest() - 1); cut > 0; cut -= 1) {
      const end = shown.slice(-cut);
      if (this.#values.some((secret) => secret.startsWith(end))) return shown.slice(0, -cut);
    }
    return shown;
  }

  #longest(): number {
    return this.#values[0]?.length ?? 0;
  }
}
