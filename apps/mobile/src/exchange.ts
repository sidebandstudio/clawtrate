import { sameStamp, type ExchangePlace, type GatewayStamp } from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  backTo,
  exchangeSignal,
  hasMore,
  withEarlier,
  withNewest,
  type HeldExchange,
} from "../../../packages/ui/src/cards/exchange-pages.ts";
import { sameShown } from "../../../packages/ui/src/stamp.ts";
import { watchMachine } from "./engine.ts";
import { useRuntime } from "./runtime.ts";

// Steady changes, such as two bots at work, must not keep the phone reading without a break.
const REREAD_MS = 500;

const failure = (error: unknown) => (error instanceof NotAvailable ? "unsupported" : "failed");
type Failure = ReturnType<typeof failure> | null;

export function useExchange(
  taskKey: string,
  botId: string,
  drawnOn: GatewayStamp,
  startedKey?: string,
) {
  const { send, client } = useRuntime();
  const { store } = client;
  const signal = useSyncExternalStore(watchMachine(store), () => {
    const state = store.get();
    if (!sameStamp(drawnOn, state.connection)) return null;
    return exchangeSignal(state, taskKey, botId);
  });
  const { gatewayId, target } = drawnOn;
  const { connectedAt } = store.get().connection;
  const online = signal !== null;
  const [more, setMore] = useState(false);
  const [held, setHeld] = useState<HeldExchange | null>(null);
  const [newestFailed, setNewestFailed] = useState<Failure>(null);
  const [earlierFailed, setEarlierFailed] = useState<Failure>(null);
  const [before, setBefore] = useState<ExchangePlace | null>(null);
  const current = useCallback(() => {
    const { connection } = store.get();
    return (
      connection.status === "connected" && sameShown({ gatewayId, target, connectedAt }, connection)
    );
  }, [store, gatewayId, target, connectedAt]);
  const read = useCallback(
    async (place?: ExchangePlace) => {
      const page = await send({
        type: "readExchange",
        key: taskKey,
        botId,
        stamp: { gatewayId, target },
        ...(startedKey !== undefined && { startedKey }),
        ...(place && { before: place }),
      });
      if (!current()) throw new Error("Connection changed");
      if (page.status === "unsupported") throw new NotAvailable();
      return page;
    },
    [send, taskKey, botId, gatewayId, target, startedKey, current],
  );

  const refresh = useRef<(() => void) | null>(null);
  const known = useRef(new Set<string>());
  useLayoutEffect(() => {
    setMore(false);
    setNewestFailed(null);
    if (!online) return;
    let live = true;
    let busy = false;
    let again = false;
    // A burst of changes asks for one more read after the current page and its catch-up finish.
    refresh.current = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      do {
        again = false;
        try {
          const page = await read();
          if (!live) return;
          if (startedKey !== undefined) setMore(hasMore(page));
          else {
            const ids = known.current;
            const joined = ids.size
              ? await backTo(ids, page, async (place) => {
                  const earlier = await read(place);
                  if (!live) throw new Error("Closed");
                  return earlier;
                })
              : page;
            if (!live) return;
            // A queued read can start before React commits these messages.
            known.current = new Set(joined.messages.map((each) => each.id));
            setHeld((now) => withNewest(now, joined));
          }
          setNewestFailed(null);
        } catch (error) {
          if (!live || !current()) return;
          setNewestFailed(failure(error));
        }
        if (again) await new Promise<void>((done) => setTimeout(done, REREAD_MS));
        if (!live) return;
      } while (again);
      busy = false;
    };
    return () => {
      live = false;
      refresh.current = null;
    };
  }, [online, read, startedKey, current]);

  useLayoutEffect(() => {
    refresh.current?.();
  }, [signal, read]);

  // A new message changes the newest read, but not the cursor an earlier page was asked for.
  useLayoutEffect(() => {
    if (!before || !online) return;
    let live = true;
    void read(before).then(
      (page) => {
        if (!live) return;
        setHeld((now) => withEarlier(now, page));
        setBefore(null);
      },
      (error) => {
        if (!live || !current()) return;
        setBefore(null);
        setEarlierFailed(failure(error));
      },
    );
    return () => {
      live = false;
    };
  }, [before, online, current, read]);

  return {
    held,
    more,
    online,
    failed: newestFailed === "unsupported" ? newestFailed : (earlierFailed ?? newestFailed),
    busy: !!before,
    earlier: () => setBefore(held?.earlier ?? null),
    retry: () => {
      if (earlierFailed) {
        setEarlierFailed(null);
        setBefore(held?.earlier ?? null);
      }
      if (newestFailed) {
        setNewestFailed(null);
        refresh.current?.();
      }
    },
  };
}
