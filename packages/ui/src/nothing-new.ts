// The quiet count of the task on screen (F-642): one `NothingNewWatch`, and so one timer, per
// mounted conversation, given up when the conversation goes.

import { NothingNewWatch, type Run, type Transcript } from "@clawtrate/core";
import { useEffect, useReducer, useState } from "react";

/**
 * The whole minutes the open run has sent nothing, once that is long enough to say; null
 * otherwise. `scope` names the gateway and the task: another one starts the count again.
 */
export function useNothingNew(
  scope: string,
  run: Run | undefined,
  transcript: Transcript,
): number | null {
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const [watch] = useState(() => new NothingNewWatch(changed));
  const seen = watch.read(scope, run, transcript, Date.now());
  useEffect(() => watch.keep(seen.mark), [watch, seen.mark]);
  useEffect(() => () => watch.stop(), [watch]);
  return seen.minutes;
}
