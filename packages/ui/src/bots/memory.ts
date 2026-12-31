// What a screen keeps until the app quits, outside React's state, such as New
// bot's draft (bots.md section 3).

const kept = new Map<string, unknown>();

export function remember(key: string, value: unknown): void {
  if (value === null) kept.delete(key);
  else kept.set(key, value);
}

export function recall<T>(key: string): T | null {
  return (kept.get(key) as T | undefined) ?? null;
}

/** A folder review belongs to one New bot form. Its text never goes in the saved form. */
export const projectKey = (form: string) => "new-bot-project\n" + form;
