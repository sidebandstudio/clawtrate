// Drafts an older build kept per address and task (`clawtrate.draft.<url>|<task>`, and the tasks
// linked in them under `clawtrate.draft-tasks.`), with no engine named. On the engine a draft now
// belongs to the engine by its verified id (#2569). An old draft moves there only where its owner is
// proven by what was kept before: a machine's kept view names its engine and the address its drafts
// were kept under, and a task's key is made by one engine. Anywhere else the old entries stay as
// they are, untouched and not shown. Nothing is ever sent from them.

/** The browser storage the drafts live in, as far as moving one needs it. */
export type DraftStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** The two kinds of entry a draft has: its words, and the tasks linked in it. */
const FAMILIES = ["clawtrate.draft.", "clawtrate.draft-tasks."] as const;

/**
 * The old address a draft of this chat was kept under, when its owner is proven: a kept view of a
 * machine shows (`saved`), naming its engine and its drafts' address, and the engine this connection
 * names, if any yet, is that one. Null otherwise, This Mac's own engine included: it keeps no view.
 */
export function provenLegacyScope(connection: {
  engine?: true;
  gatewayId: string | null;
  saved?: { url: string | null; engineId?: string | null };
}): { url: string; engineId: string } | null {
  const { saved } = connection;
  if (connection.engine !== true || !saved?.url || !saved.engineId) return null;
  if (connection.gatewayId !== null && connection.gatewayId !== saved.engineId) return null;
  return { url: saved.url, engineId: saved.engineId };
}

/**
 * Moves the old entries of `from` (an address and task) to `to` (an engine and task), each kind on
 * its own: written, read back, and only then the old one removed. One already under `to` is never
 * overwritten, and the old one is then kept. A write that fails or doesn't read back keeps the old
 * one. Run again, it finds nothing to move. Says what became of each kind.
 */
export function adoptLegacyDraft(
  storage: DraftStorage,
  from: string,
  to: string,
): Array<"none" | "moved" | "kept"> {
  return FAMILIES.map((family) => {
    try {
      const old = storage.getItem(`${family}${from}`);
      if (old === null) return "none";
      if (storage.getItem(`${family}${to}`) !== null) return "kept";
      storage.setItem(`${family}${to}`, old);
      if (storage.getItem(`${family}${to}`) !== old) return "kept";
      storage.removeItem(`${family}${from}`);
      return "moved";
    } catch {
      return "kept";
    }
  });
}
