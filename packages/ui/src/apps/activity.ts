import type { AppActivity } from "@clawtrate/core";
import { useEffect, useEffectEvent, useState } from "react";

export function useActivityUpdates(
  activity: AppActivity | null,
  changed: number | undefined,
  busy: boolean,
  read: (before?: number) => Promise<AppActivity>,
  show: (latest: AppActivity) => void,
  failed: (error: unknown) => void,
) {
  const [seen, setSeen] = useState(changed);
  const stale = seen !== changed;
  const update = useEffectEvent(async (current: AppActivity, here: () => boolean) => {
    try {
      // Even an earlier page can lose an Undo. Read through the last row already shown.
      const oldest = current.changes.at(-1)?.change;
      const first = await read();
      const changes = [...first.changes];
      let before = first.next;
      while (here() && oldest !== undefined && before !== null && before > oldest) {
        const more = await read(before);
        changes.push(...more.changes);
        before = more.next;
      }
      if (!here()) return;
      if (oldest !== undefined) {
        const end = changes.findIndex((row) => row.change === oldest);
        if (end >= 0 && end < changes.length - 1) {
          changes.length = end + 1;
          before = oldest;
        }
      }
      show({ changes, next: before });
    } catch (error) {
      if (!here()) return;
      failed(error);
    }
    setSeen(changed);
  });
  // Join a burst without waiting for a busy writer to stop. An Undo or Show earlier takes priority.
  useEffect(() => {
    if (!activity || !stale || busy) return;
    let here = true;
    const timer = setTimeout(() => void update(activity, () => here), 250);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [activity, stale, busy]);
}
