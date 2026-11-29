// The credentials this host holds for core: the gateway's bootstrap token in the
// saved connection and every device token. They are learned as core stores and
// reads them, and scrubbed from every string the host logs or a screen shows,
// whatever the gateway sent back: a gateway that received a token can echo it in
// an error, a hint or a message. Each is matched as written and as JSON text writes
// it, a quote, backslash or control character escaped, longest first.

import type { KeyValueStore } from "@clawtrate/core";

export const REDACTED = "•••";

export type Secrets = {
  /** Learn the credentials inside a value core stores under `key`. */
  learn(key: string, value: string | null): void;
  /** Any credential this host holds, replaced. */
  redact(text: string): string;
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

export function createSecrets(): Secrets {
  const known = new Set<string>();
  let generation = 0;
  const redact = (text: string) => {
    let out = text;
    const forms = new Set(
      [...known].flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]),
    );
    for (const form of [...forms].sort((a, b) => b.length - a.length))
      if (out.includes(form)) out = out.split(form).join(REDACTED);
    return out;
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
