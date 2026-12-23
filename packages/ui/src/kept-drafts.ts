// Drafts are the person's unsent words: kept per gateway and task for this
// viewer, in memory and, where the browser allows it, across reloads.
const drafts = new Map<string, string>();
export function readDraft(key: string): string {
  if (drafts.has(key)) return drafts.get(key)!;
  try {
    return localStorage.getItem(`clawtrate.draft.${key}`) ?? "";
  } catch {
    return "";
  }
}
/** The keys that start with `start` of the drafts kept here and in the browser. */
export function draftKeys(start: string): string[] {
  const keys = new Set(drafts.keys());
  try {
    for (let at = 0; at < localStorage.length; at += 1) {
      const [, key] = /^clawtrate\.draft\.(.*)$/s.exec(localStorage.key(at) ?? "") ?? [];
      if (key !== undefined) keys.add(key);
    }
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return [...keys].filter((key) => key.startsWith(start));
}
export function writeDraft(key: string, text: string): void {
  drafts.set(key, text);
  try {
    if (text) localStorage.setItem(`clawtrate.draft.${key}`, text);
    else localStorage.removeItem(`clawtrate.draft.${key}`);
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
  }
}
