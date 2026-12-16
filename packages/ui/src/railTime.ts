const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The age of a task, routine or message, in whole elapsed units. */
export function railAge(at: number | null, now: number): string {
  if (at === null || !Number.isFinite(at)) return "";
  const age = now - at;
  if (age < MINUTE) return "now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m`;
  if (age < DAY) return `${Math.floor(age / HOUR)}h`;
  return `${Math.floor(age / DAY)}d`;
}

/** Only a reported run start can tell us how long the bot has been working. */
export function runDuration(start: number, now: number): string {
  const elapsed = Math.max(0, now - start);
  if (elapsed < MINUTE) return `${Math.floor(elapsed / 1000)}s`;
  const minutes = Math.floor(elapsed / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** One timeout for the rail and search results. Only a mounted run duration needs the seconds. */
export function createRailClock() {
  const listeners = new Set<() => void>();
  let runs = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let now = Date.now();

  function refresh() {
    clearTimeout(timer);
    if (!listeners.size) return;
    now = Date.now();
    if (document.hidden) return;
    const step = runs ? 1000 : MINUTE;
    timer = setTimeout(refresh, step - (now % step));
    for (const notify of listeners) notify();
  }

  function subscribe(notify: () => void, running: boolean) {
    listeners.add(notify);
    if (listeners.size === 1) document.addEventListener("visibilitychange", refresh);
    if (running) runs++;
    if (listeners.size === 1 || (running && runs === 1)) refresh();
    return () => {
      listeners.delete(notify);
      if (running) runs--;
      if (!listeners.size) document.removeEventListener("visibilitychange", refresh);
      if (!listeners.size || (running && !runs)) refresh();
    };
  }

  const read = () => (listeners.size ? now : Date.now());
  return {
    minutes: (notify: () => void) => subscribe(notify, false),
    seconds: (notify: () => void) => subscribe(notify, true),
    minute: () => Math.floor(read() / MINUTE) * MINUTE,
    second: () => Math.floor(read() / 1000) * 1000,
  };
}

export const railClock = createRailClock();
