import { useEffect, useMemo, useState } from "react";

export type Read<T> =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; value: T };

/**
 * A read the gateway answers, keyed by what it is for (gateway, routine,
 * revision): an answer is shown only while its key is the current one, so a
 * slower answer for something else never stands in for it. A null key reads
 * nothing. The second value reads again.
 */
export function useKeyedRead<T>(
  key: string | null,
  read: () => Promise<T>,
  source?: object,
): [Read<T>, () => void] {
  const [again, setAgain] = useState(0);
  // A review belongs to one uninterrupted read on its bridge. Losing access and getting it
  // back must not reveal the previous answer while the next read is in flight.
  const current = useMemo(
    () => (key === null ? null : source ? { key, again, source } : `${key}#${again}`),
    [key, again, source],
  );
  const [answer, setAnswer] = useState<{ key: NonNullable<typeof current>; value: Read<T> } | null>(
    null,
  );
  useEffect(() => {
    if (current === null) return;
    let live = true;
    read().then(
      (value) => live && setAnswer({ key: current, value: { status: "ready", value } }),
      (error: unknown) =>
        live &&
        setAnswer({
          key: current,
          value: { status: "error", error: error instanceof Error ? error.message : String(error) },
        }),
    );
    return () => {
      live = false;
    };
    // `read` is new each render; the key says what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  return [
    answer !== null && answer.key === current ? answer.value : { status: "loading" },
    () => setAgain((n) => n + 1),
  ];
}

/**
 * `read`, or while it is read again the answer it had in the same `scope`: a page that follows a
 * change made elsewhere keeps its rows, their focus and its place meanwhile. Null keeps nothing.
 */
export function useKeptRead<T>(read: Read<T>, scope: string | null): Read<T> {
  const [kept, setKept] = useState({ scope, read });
  if (read.status !== "loading" && kept.read !== read) setKept({ scope, read });
  const stands = scope !== null && kept.scope === scope && kept.read.status === "ready";
  return read.status === "loading" && stands ? kept.read : read;
}
