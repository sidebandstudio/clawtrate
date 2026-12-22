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
export function writeDraft(key: string, text: string): void {
  drafts.set(key, text);
  try {
    if (text) localStorage.setItem(`clawtrate.draft.${key}`, text);
    else localStorage.removeItem(`clawtrate.draft.${key}`);
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
  }
}
