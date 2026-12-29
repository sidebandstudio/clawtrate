import type { AppSession, AppSummary } from "@clawtrate/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { shallowEqual, useBridge, useClawtrateSelector } from "../bridge.tsx";
import { PageSurface } from "../work/InteractivePage.tsx";
import { pageResult } from "../work/page-values.ts";
import { onEntryCopy } from "./entry-copy.ts";
import { drawApp, openAlready, openApp, type OpenApp } from "./open-apps.ts";
import "./surface.css";

interface SurfaceProps {
  app: AppSummary;
  trial?: number | undefined;
  height?: number;
  onHeight?: (height: number) => void;
  onUnsaved?: ((count: number) => void) | undefined;
}

/**
 * An app running, with its records. It fills its parent and draws its own states: loading, not
 * loaded, not connected, and entries that aren't saved. `trial` runs that version on a copy of the
 * records, where nothing is kept. Given `height`, the page takes its natural height instead, which
 * `onHeight` tells: a card in the chat.
 */
export function AppSurface(props: SurfaceProps) {
  return <Surface key={`${props.app.id}:${props.trial ?? ""}`} {...props} />;
}

function Surface({ app, trial, height, onHeight, onUnsaved }: SurfaceProps) {
  const bridge = useBridge();
  const { connected, engine, canUndo } = useClawtrateSelector(
    ({ connection }) => ({
      connected: connection.status === "connected",
      canUndo:
        connection.status === "connected" &&
        connection.canOperate &&
        connection.saved === undefined,
      engine: connection.gatewayId ?? connection.saved?.engineId ?? null,
    }),
    shallowEqual,
  );
  const n = trial ?? app.version;
  const [shown, setShown] = useState<{ app: OpenApp; n: number } | null>(() => {
    const already = trial === undefined && engine ? openAlready(engine, app.id, n) : null;
    return already && { app: already, n };
  });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = shown?.n === n;
  // The version drawn stays until the next one is read, so a change of version never blanks it.
  useEffect(() => {
    if (current || !connected || engine === null) return;
    let alive = true;
    openApp(bridge, engine, app.id, n, trial !== undefined).then(
      (opened) => {
        if (alive) setShown({ app: opened, n });
        // Drawn by nobody, a trial's copy of the records goes.
        else if (trial !== undefined) opened.stop();
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
      setFailed(false);
    };
  }, [bridge, engine, app.id, n, trial, current, connected, attempt]);
  const running = shown?.app;
  useEffect(() => {
    if (running && engine !== null) return drawApp(running, engine, app.id);
  }, [running, engine, app.id]);
  return (
    <div className="app-surface" data-testid="app-surface" style={height ? {} : FILLS}>
      {running && failed && (
        <div className="app-surface-bar">
          <p role="status">The new version didn’t load. You’re using the previous version.</p>
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => setAttempt((count) => count + 1)}
          >
            Try again
          </button>
        </div>
      )}
      {running ? (
        <Running
          key={`${running.key}:${shown.n}`}
          name={app.name}
          source={running.sources.get(shown.n)!.source}
          session={running.session}
          atRisk={running.atRisk}
          canUndo={app.saved && canUndo}
          onUnsaved={onUnsaved}
          {...(trial === undefined &&
            !running.keepsValues && { result: pageResult("app", app.id) })}
          {...(height !== undefined && { height })}
          {...(onHeight && { onHeight })}
        />
      ) : (
        <div className="app-surface-wait" style={height ? { height } : undefined}>
          {failed ? (
            <Failed onRetry={() => setAttempt((count) => count + 1)} />
          ) : (
            <p role="status">{connected ? "Loading…" : NOT_CONNECTED}</p>
          )}
        </div>
      )}
    </div>
  );
}

const FILLS = { height: "100%" };
const NOT_CONNECTED = "Not connected";

function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <p role="status">The app didn’t load.</p>
      <button type="button" className="button" onClick={onRetry}>
        Try again
      </button>
    </>
  );
}

function Running({
  name,
  source,
  session,
  atRisk,
  canUndo,
  result,
  height,
  onHeight,
  onUnsaved,
}: {
  name: string;
  source: string;
  session: AppSession;
  atRisk: () => number;
  canUndo: boolean;
  result?: string;
  height?: number;
  onHeight?: (height: number) => void;
  onUnsaved?: ((count: number) => void) | undefined;
}) {
  const state = useSyncExternalStore(
    session.subscribe,
    () => session.state,
    () => session.state,
  );
  const { status, connected, pending, unsaved } = state;
  const why =
    state.needsRestore && canUndo
      ? "An entry was deleted. In Apps, check What changed for Undo."
      : state.why;
  useEffect(() => {
    onUnsaved?.(pending);
    return () => onUnsaved?.(0);
  }, [onUnsaved, pending]);
  const lost = useSyncExternalStore(onEntryCopy, atRisk, atRisk);
  const waiting = !lost && !connected && why === null;
  const total = lost ? Math.max(lost, pending) : unsaved;
  const count = total === 1 ? "1 entry" : `${total} entries`;
  const line = waiting ? `${count} waiting` : `${count} not saved`;
  if (status === "closed")
    return (
      <div className="app-surface-wait">
        <p role="status">This app isn’t available any more.</p>
      </div>
    );
  return (
    <>
      <div className="interactive-content app-surface-page" style={height ? { height } : undefined}>
        <PageSurface
          key={state.valuesVersion}
          title={name}
          source={source}
          app={session}
          fills={height === undefined}
          {...(result !== undefined && { result })}
          onClose={() => {}}
          onHeight={(next) => onHeight?.(next)}
        />
      </div>
      {total > 0 ? (
        <div className="app-surface-bar" role="group" aria-label={line}>
          <p role={lost ? "alert" : "status"}>
            <b>{line}</b>
            {lost > 0 && (
              <span>
                {lost < total
                  ? `Quitting now will lose ${lost === 1 ? "1 entry" : `${lost} entries`}.`
                  : lost === 1
                    ? "Quitting now will lose this entry."
                    : "Quitting now will lose these entries."}
              </span>
            )}
            {(why || waiting) && <span>{why ?? "Saves when you’re back online"}</span>}
          </p>
          {unsaved > 0 && (
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="sm"
              onClick={() => session.discard()}
            >
              Discard
            </button>
          )}
          {connected && unsaved > 0 && state.canRetry && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              onClick={() => session.retry()}
            >
              Try again
            </button>
          )}
        </div>
      ) : status === "failed" ? (
        <div className="app-surface-bar">
          <p role="status">
            <b>The entries didn’t load</b>
          </p>
          <button type="button" className="button" data-size="sm" onClick={() => session.retry()}>
            Try again
          </button>
        </div>
      ) : (
        !connected && (
          <div className="app-surface-bar" data-quiet="">
            <p role="status">{NOT_CONNECTED}</p>
          </div>
        )
      )}
    </>
  );
}
