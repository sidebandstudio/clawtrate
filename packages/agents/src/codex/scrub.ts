// Values no event or error may show.

const HIDDEN = "[hidden]";
const MAX_TRACKED_STREAMS = 64;

type StreamState = {
  rawLen: number;
  pending: string;
  tainted: boolean;
};

export class Secrets {
  /** Longest first, so a secret that contains another is hidden whole. */
  readonly #values: readonly string[];
  readonly #firstChars: ReadonlySet<number>;
  readonly #streams = new Map<string, StreamState>();

  constructor(values: readonly (string | undefined)[]) {
    const kept = values.filter((value): value is string => Boolean(value));
    this.#values = [...new Set(kept)].sort((a, b) => b.length - a.length);
    const chars = new Set<number>();
    for (const secret of this.#values) chars.add(secret.charCodeAt(0));
    this.#firstChars = chars;
  }

  text(text: string): string {
    if (this.#values.length === 0 || text.length === 0) return text;
    let shown = text;
    for (let i = 0; i < this.#values.length; i += 1) {
      const secret = this.#values[i]!;
      if (shown.includes(secret)) shown = shown.replaceAll(secret, HIDDEN);
    }
    return shown;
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
    if (this.#values.length === 0 || text.length === 0) return text;
    const shown = this.text(text);
    const cut = this.#tailTrimLength(shown);
    return cut === 0 ? shown : shown.slice(0, shown.length - cut);
  }

  /**
   * Incremental equivalent of `streamed(raw)` for a growing stream identified by `key`.
   * Scans only the newly appended suffix plus an overlap window of `longest - 1` characters,
   * falling back to `streamed(raw)` if a secret actually appears so overlapping-secret semantics
   * stay identical.
   */
  streamedFor(key: string, raw: string): string {
    if (this.#values.length === 0 || raw.length === 0) return raw;
    const keep = this.#longest() - 1;
    let state = this.#streams.get(key);
    if (state === undefined || raw.length < state.rawLen) {
      if (state === undefined && this.#streams.size >= MAX_TRACKED_STREAMS) {
        const oldest = this.#streams.keys().next().value;
        if (oldest !== undefined) this.#streams.delete(oldest);
      }
      state = { rawLen: 0, pending: "", tainted: false };
      this.#streams.set(key, state);
    }
    if (state.tainted) {
      state.rawLen = raw.length;
      return this.streamed(raw);
    }
    if (raw.length > state.rawLen) {
      // Slice only from `state.rawLen`: when callers append `raw += delta`, V8 returns the
      // right ConsString leaf in O(1) without flattening the full accumulated prefix.
      const delta = raw.slice(state.rawLen);
      state.rawLen = raw.length;
      const window = state.pending + delta;
      for (let i = 0; i < this.#values.length; i += 1) {
        if (window.includes(this.#values[i]!)) {
          state.tainted = true;
          state.pending = "";
          return this.streamed(raw);
        }
      }
      state.pending = window.length > keep ? window.slice(window.length - keep) : window;
    }
    const cut = this.#tailTrimLength(state.pending);
    return cut === 0 ? raw : raw.slice(0, raw.length - cut);
  }

  endStream(key: string): void {
    this.#streams.delete(key);
  }

  #tailTrimLength(shown: string): number {
    const len = shown.length;
    const maxCut = Math.min(len, this.#longest() - 1);
    const start = len - maxCut;
    for (let pos = start; pos < len; pos += 1) {
      if (!this.#firstChars.has(shown.charCodeAt(pos))) continue;
      const cut = len - pos;
      const end = shown.slice(pos);
      for (let i = 0; i < this.#values.length; i += 1) {
        if (this.#values[i]!.startsWith(end)) return cut;
      }
    }
    return 0;
  }

  #longest(): number {
    return this.#values[0]?.length ?? 0;
  }
}
