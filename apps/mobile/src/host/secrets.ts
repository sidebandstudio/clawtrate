// The credentials this host holds for core: the gateway's bootstrap token in the
// saved connection and every device token. They are learned as core stores and
// reads them, and scrubbed from every string the host logs or a screen shows,
// whatever the gateway sent back: a gateway that received a token can echo it in
// an error, a hint or a message. Each is matched as written and as JSON text writes
// it, a quote, backslash or control character escaped, longest first, and also as the
// gateway's own redaction shortens it around "…" (`scrubHeld`).

import { scrubHeld, type KeyValueStore } from "@clawtrate/core";

export const REDACTED = "•••";

/**
 * The shortest piece of a credential that an excerpt's edge is taken to have cut: shorter, it
 * can't be told from the end of an ordinary word, and says next to nothing of the credential.
 */
export const PIECE_CHARS = 4;

export type Secrets = {
  /** Learn the credentials inside a value core stores under `key`. */
  learn(key: string, value: string | null): void;
  /** Any credential this host holds, replaced. */
  redact(text: string): string;
  /**
   * An excerpt cut from a longer text, by the gateway or by core's bound (a search snippet): any
   * credential replaced, and also a piece of one at either edge, where the cut may have gone
   * through it, ignoring an ellipsis that marks the cut.
   */
  excerpt(text: string): string;
};

function tokensIn(key: string, value: string): string[] {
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
  // The saved connection carries the bootstrap token; a token record its device token.
  if (key === "connection" || key.startsWith("deviceToken:")) {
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
  let generation = 0;
  /** Each credential as written and as JSON text writes it, longest first. */
  const forms = () =>
    [
      ...new Set([...known].flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)])),
    ].sort((a, b) => b.length - a.length);
  const redact = (text: string) => {
    let out = text;
    for (const form of forms()) out = scrubHeld(out, form, REDACTED);
    return out;
  };
  /** The longest piece of a credential, at least `PIECE_CHARS` long, that `fits` the edge. */
  const piece = (fits: (form: string, length: number) => boolean) => {
    let longest = 0;
    for (const form of forms())
      for (let length = form.length - 1; length >= PIECE_CHARS && length > longest; length -= 1)
        if (fits(form, length)) longest = length;
    return longest;
  };
  const excerpt = (text: string) => {
    const out = redact(text);
    const lead = LEAD.exec(out)![0];
    const trail = TRAIL.exec(out.slice(lead.length))![0];
    let body = out.slice(lead.length, out.length - trail.length);
    // The end of a credential where the excerpt starts, and its start where the excerpt ends. The
    // gateway's marker stands apart by a space (" … "), so a piece is looked for past the white
    // space first, then with it, as a credential with a space in it may have been cut there.
    for (const space of new Set([/^\s*/u.exec(body)![0], ""])) {
      const rest = body.slice(space.length);
      const start = piece((form, length) => rest.startsWith(form.slice(form.length - length)));
      if (!start) continue;
      body = space + REDACTED + rest.slice(start);
      break;
    }
    for (const space of new Set([/\s*$/u.exec(body)![0], ""])) {
      const rest = body.slice(0, body.length - space.length);
      const end = piece((form, length) => rest.endsWith(form.slice(0, length)));
      if (!end) continue;
      body = rest.slice(0, rest.length - end) + REDACTED + space;
      break;
    }
    return lead + body + trail;
  };
  generations.set(redact, () => generation);
  return {
    learn(key, value) {
      if (value === null) return;
      for (const token of tokensIn(key, value))
        if (token !== "" && !known.has(token)) {
          known.add(token);
          generation += 1;
        }
    },
    redact,
    excerpt,
  };
}

/** Core's store, learning every credential that passes through it, read or written. */
export function learningStore(store: KeyValueStore, secrets: Secrets): KeyValueStore {
  return {
    get: async (key) => {
      const value = await store.get(key);
      secrets.learn(key, value);
      return value;
    },
    set: async (key, value) => {
      secrets.learn(key, value);
      await store.set(key, value);
    },
    delete: (key) => store.delete(key),
  };
}
