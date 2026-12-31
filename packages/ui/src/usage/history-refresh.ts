import type { ClawtrateState } from "@clawtrate/core";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

const READ_AGAIN_MS = 60_000;

/** A run that ended has used more. Read again at most once a minute while Usage is in view. */
export function useUsageRefresh(
  tasks: ClawtrateState["tasksByBot"] | null,
  at: number | null,
  read: () => void,
) {
  const running = useMemo(
    () =>
      tasks &&
      new Set(
        Object.values(tasks)
          .flat()
          .filter((task) => task?.status === "running")
          .map((task) => task.key),
      ),
    [tasks],
  );
  const before = useRef(running);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    if (!running) setEnded(false);
    else if (before.current && [...before.current].some((key) => !running.has(key))) setEnded(true);
    before.current = running;
  }, [running]);

  // A failed refresh leaves the earlier reading in place, with its earlier timestamp.
  const attempted = useRef(0);
  const refresh = useEffectEvent(() => {
    attempted.current = Date.now();
    setEnded(false);
    read();
  });
  useEffect(() => {
    if (!ended || at === null) return;
    const due = Math.max(at, attempted.current) + READ_AGAIN_MS;
    const timer = setTimeout(() => refresh(), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [ended, at]);
}
