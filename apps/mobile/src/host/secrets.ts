// The credentials this host holds for core: the gateway's bootstrap token in the
// saved connection and every device token. They are learned as core stores and
// reads them, and scrubbed from every string the host logs or a screen shows,
// whatever the gateway sent back: a gateway that received a token can echo it in
// an error, a hint or a message. Each is matched as written and as JSON text writes
// it, a quote, backslash or control character escaped, and also as the gateway's own
// redaction shortens it around "…" (`scrubHeld`).

import { HELD_MARK, heldSpans, scrubHeld } from "@clawtrate/core";

export const REDACTED = HELD_MARK;

/**
 * The shortest piece of a credential that an excerpt's edge is taken to have cut: shorter, it
 * can't be told from the end of an ordinary word, and says next to nothing of the credential.
 */
export const PIECE_CHARS = 4;

export type Secrets = {
  /** Learn the credentials inside a value core stores under `key`. */
  learn(key: string, value: string | null): void;
  /** Every credential learned so far, as written and as JSON text writes it. */
  held(): readonly string[];
  /** Any credential this host holds, replaced. */
  redact(text: string): string;
  /**
   * An excerpt cut from a longer text, by the gateway or by core's bound (a search snippet): any
   * credential replaced, and also a piece of one at either edge, where the cut may have gone
   * through it, ignoring an ellipsis that marks the cut.
   */
  excerpt(text: string): string;
};

/** The key a one-time code from an engine's link is learned under: the value is the code. */
export const ENGINE_CODE = "engine-code";

function tokensIn(key: string, value: string): string[] {
  if (key === ENGINE_CODE) return [value];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const record = parsed as Record<string, unknown>;
  // Core seals the computer sign-in as a device-token record, with the password in token.
  if (key.endsWith(":desktop-sign-in"))
    return [record.username, record.token].filter(
      (part): part is string => typeof part === "string",
    );
  // The saved connection carries the bootstrap token; a token record its device token, and the
  // engine session its own (`engine-session.ts`).
  if (key === "connection" || key.startsWith("deviceToken:") || key === "clawtrate.engine") {
    return typeof record.token === "string" ? [record.token] : [];
  }
  return [];
}

/** How many credentials each host's `redact` has learned (`generationOf`). */
const generations = new WeakMap<(text: string) => string, () => number>();

/**
 * Which generation of the credentials `redact` scrubs: it changes each time one is learned, so
 * whatever was scrubbed with an earlier generation and kept is scrubbed again before it is shown
 * (`presentation/kept.ts`). Any other function is always the same generation.
 */
export function generationOf(redact: (text: string) => string): number {
  return generations.get(redact)?.() ?? 0;
}

/** An excerpt's edges: white space and an ellipsis that may mark where it was cut. */
const LEAD = /^\s*(?:…|\.\.\.)?/u;
const TRAIL = /(?:…|\.\.\.)?\s*$/u;

export function createSecrets(): Secrets {
  const known = new Set<string>();
  /** The codes of engines' links, upper case as `parseEngineLink` gives them. */
  const codes = new Set<string>();
  // Only codes ignore case. Uppercase ASCII alone so offsets still refer to the original text.
  const upper = (text: string) => {
    if (!codes.size) return text;
    return /[^\p{ASCII}]/u.test(text)
      ? text.replace(/[a-z]+/g, (letters) => letters.toUpperCase())
      : text.toUpperCase();
  };
  let generation = 0;
  /** Each credential as written and as JSON text writes it. */
  const forms = () => [
    ...new Set([...known].flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)])),
  ];
  /** Each credential's spans in `text`, and each code's in any case, as a person may type it in any. */
  const scrub = (text: string, edges: readonly (readonly [number, number])[] = []) =>
    scrubHeld(text, forms(), REDACTED, [...edges, ...heldSpans(upper(text), [...codes])]);
  const redact = (text: string) => scrub(text);
  /** The longest piece of a credential, at least `PIECE_CHARS` long, that `fits` the edge of `text`. */
  const piece = (text: string, fits: (text: string, form: string, length: number) => boolean) => {
    let longest = 0;
    for (const [shown, held] of [
      [text, forms()],
      [upper(text), codes],
    ] as const)
      for (const form of held)
        for (let length = form.length - 1; length >= PIECE_CHARS && length > longest; length -= 1)
          if (fits(shown, form, length)) longest = length;
    return longest;
  };
  const excerpt = (text: string) => {
    const lead = LEAD.exec(text)![0].length;
    const body = text.slice(lead, text.length - TRAIL.exec(text.slice(lead))![0].length);
    // The end of a credential where the excerpt starts, and its start where the excerpt ends,
    // found in the text as sent, beside `redact`'s own matches. The gateway's marker stands apart
    // by a space (" … "), so a piece is looked for past the white space first, then with it, as a
    // credential with a space in it may have been cut there.
    const edges: [number, number][] = [];
    for (const space of new Set([/^\s*/u.exec(body)![0].length, 0])) {
      const start = piece(body, (shown, form, length) =>
        shown.startsWith(form.slice(form.length - length), space),
      );
      if (!start) continue;
      edges.push([lead + space, lead + space + start]);
      break;
    }
    for (const space of new Set([/\s*$/u.exec(body)![0].length, 0])) {
      const stop = body.length - space;
      const end = piece(body, (shown, form, length) => shown.endsWith(form.slice(0, length), stop));
      if (!end) continue;
      edges.push([lead + stop - end, lead + stop]);
      break;
    }
    return scrub(text, edges);
  };
  generations.set(redact, () => generation);
  return {
    learn(key, value) {
      if (value === null) return;
      if (key === ENGINE_CODE && value !== "") codes.add(value);
      for (const token of tokensIn(key, value))
        if (token !== "" && !known.has(token)) {
          known.add(token);
          generation += 1;
        }
    },
    held: forms,
    redact,
    excerpt,
  };
}
