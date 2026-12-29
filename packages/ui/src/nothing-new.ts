// The quiet count of the task on screen (F-642): one `NothingNewWatch`, and so one timer, per
// mounted conversation, given up when the conversation goes.

import { NothingNewWatch, type NothingNewMark, type Run, type Transcript } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The whole minutes the open run has sent nothing, once that is long enough to say; null
 * otherwise. `scope` names the gateway and the task: another one starts the count again.
 */
export function useNothingNew(
  scope: string,
  run: Run | undefined,
  transcript: Transcript | undefined,
): number | null {
  const [shown, setShown] = useState<{ mark: NothingNewMark | null; minutes: number | null }>({
    mark: null,
    minutes: null,
  });
  const [watch] = useState(
    () => new NothingNewWatch((mark, minutes) => setShown({ mark, minutes })),
  );
  const mark = watch.mark(scope, run, transcript);
  // Before the frame is drawn: something new clears the line at once.
  const readyScope = useRef<string | null>(null);
  const ready = transcript?.status === "ready" ? scope : null;
  useLayoutEffect(() => {
    // A run arriving in an already open chat is new here, even if the engine clock is behind.
    watch.keep(mark, Date.now(), readyScope.current === scope);
    readyScope.current = ready;
  }, [watch, mark, scope, ready]);
  useEffect(() => () => watch.stop(), [watch]);
  // Until the watch has said this mark's minutes, something new has just come: nothing to say.
  return shown.mark === mark ? shown.minutes : null;
}
