// A setting saved while the person goes on (#7306): of several changes, only the newest may say that
// it failed, on its page, or in the rail once the person has left that.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useClawtrateState } from "./bridge.tsx";
import type { RailNotice } from "./RailActions.tsx";
import { couldnt } from "./task-menu.ts";

/** Says a notice in the rail, beside Settings too, from a page that may be gone by then. */
export const TellInRail = createContext<(notice: RailNotice) => void>(() => {});

/** The newest change under way of each setting: its page can be left and opened again meanwhile. */
const newest = new Map<string, symbol>();

/** `setting` names it on its engine; `what` is what a change of it does, after "Couldn't". */
export function useNewestChange(setting: string, what: string) {
  const { gatewayId } = useClawtrateState().connection;
  const tell = useContext(TellInRail);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  return {
    error,
    setError,
    /** `over`: this save has ended. `failed`: it was the newest, and its page is still here. */
    change(save: () => Promise<void>, over: () => void, failed: () => void) {
      const of = `${gatewayId} ${setting}`;
      const mine = Symbol();
      newest.set(of, mine);
      setError(null);
      const last = () => newest.get(of) === mine && newest.delete(of);
      save().then(
        () => {
          last();
          over();
        },
        (failure: unknown) => {
          over();
          if (!last()) return;
          if (here.current) {
            failed();
            return setError(failure instanceof Error ? failure.message : String(failure));
          }
          const on = gatewayId === null ? {} : { on: gatewayId };
          tell({ tone: "danger", text: couldnt(what, failure), ...on });
        },
      );
    },
  };
}
