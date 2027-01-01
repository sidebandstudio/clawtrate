import {
  PAGE_ENGINE_UPDATE,
  PAGE_UPDATE,
  PAGE_REFRESH,
  PAGE_REFRESH_DROPS,
  type AppCollection,
  type AppSession,
  type AppSource,
  type AppSummary,
} from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { shallowEqual, useBridge, useClawtrateSelector } from "../bridge.tsx";
import { featureUpdate } from "../feature-update.tsx";
import { Confirm } from "../bots/Dialog.tsx";
import { PageSurface } from "../work/InteractivePage.tsx";
import {
  KeptPage,
  KeptWords,
  useAppPlace,
  useDroppedFields,
  useKeptPages,
  usePagePlace,
  type TypedField,
} from "../work/KeptPages.tsx";
import { pageResult } from "../work/page-values.ts";
import { onEntryCopy } from "./entry-copy.ts";
import { drawApp, openAlready, openApp, type OpenApp } from "./open-apps.ts";
import { reviewLines } from "./words.ts";
import "./surface.css";

/** The task and the file of a card: what is unfinished in it stays for when its chat is back. */
export interface KeepAt {
  task: string | undefined;
  file: string | null;
}
/** The design a card put away was drawn in. */
type Kept = { n: number; source: AppSource };

interface SurfaceProps {
  app: AppSummary;
  keep?: KeepAt | undefined;
  trial?: number | undefined;
  resting?: boolean;
  /** The chat lies over the app: a form that came from it is there meanwhile. */
  under?: boolean;
  onEdited?: (edited: boolean) => void;
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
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
  const { connected, engine, pairing } = useClawtrateSelector(
    ({ connection }) => ({
      connected: connection.status === "connected" && connection.gatewayId !== null,
      engine: connection.gatewayId ?? connection.saved?.engineId ?? null,
      pairing: connection.pairingId ?? "",
    }),
    shallowEqual,
  );
  // A paired engine can come back before its pairing is known. This Mac's own
  // engine needs no pairing.
  const [place, setPlace] = useState({ engine, pairing });
  const confirmed = connected && (engine !== place.engine || !place.pairing || !!pairing);
  if (confirmed && (engine !== place.engine || pairing !== place.pairing))
    setPlace({ engine, pairing });
  const keptPages = useKeptPages();
  const appPlace = useAppPlace(place.engine, place.pairing, props.app.id);
  // In Apps, the form opened from its chat with something unfinished in it. Out of view it waits
  // with the other pages put away, where its chat finds it.
  const readForm = () =>
    props.keep || props.trial !== undefined || props.under
      ? undefined
      : keptPages?.handed(appPlace);
  const form = useSyncExternalStore(keptPages?.subscribe ?? NEVER, readForm, readForm);
  if (form && props.resting) return null;
  const key = JSON.stringify([place.engine, place.pairing, props.app.id, props.trial, form]);
  return <Surface key={key} {...props} {...place} form={form} connected={confirmed} />;
}
const NEVER = () => () => {};

function Surface({
  connected,
  engine,
  pairing,
  app,
  keep,
  form,
  trial,
  height,
  onHeight,
  onUnsaved,
  resting,
  onEdited,
  fallbackFocus,
}: SurfaceProps & {
  connected: boolean;
  engine: string | null;
  pairing: string;
  /** The place of the form this draws in Apps for its chat. */
  form: string | undefined;
}) {
  const bridge = useBridge();
  const canUndo = useClawtrateSelector(
    ({ connection }) =>
      connection.status === "connected" && connection.canOperate && connection.saved === undefined,
  );
  const n = trial ?? app.version;
  const keptPages = useKeptPages();
  const appPlace = useAppPlace(engine, pairing, app.id);
  const cardPlace = usePagePlace(keep?.task, keep?.file, app.id);
  const place = form ?? cardPlace;
  // The form put away with the chat comes back in the design it was begun in.
  const [kept] = useState(() => keptPages?.about(place) as Kept | undefined);
  const [shown, setShown] = useState<{ app: OpenApp; n: number } | null>(() => {
    const at = kept?.n ?? n;
    const already = trial === undefined && engine ? openAlready(engine, app.id, at, pairing) : null;
    return already && { app: already, n: at };
  });
  const [edited, setEdited] = useState(kept !== undefined);
  const own = !keep && !form && trial === undefined && edited;
  useLayoutEffect(() => {
    if (own && appPlace) return keptPages?.holdOwn(appPlace);
  }, [own, keptPages, appPlace]);
  const [ready, setReady] = useState<typeof shown>(null);
  // An edit can arrive after the read starts. Decide against the latest frame state,
  // and never offer a design superseded while the person was typing.
  if (ready && !shown && kept) {
    ready.app.sources.set(kept.n, kept.source);
    setShown({ app: ready.app, n: kept.n });
    if (kept.n === n) setReady(null);
  } else if (ready && (ready.n !== n || !edited)) {
    if (ready.n === n) setShown(ready);
    setReady(null);
  }
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = shown?.n === n;
  // The version drawn stays until the next one is read, so a change of version never blanks it.
  useEffect(() => {
    if (current || ready || !connected || engine === null) return;
    let alive = true;
    openApp(bridge, engine, app.id, n, trial !== undefined).then(
      (opened) => {
        if (alive) setReady({ app: opened, n });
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
  }, [bridge, engine, app.id, n, trial, current, ready, connected, attempt]);
  const running = shown?.app;
  useEffect(() => {
    if (running && engine !== null) return drawApp(running, engine, app.id);
  }, [running, engine, app.id]);
  return (
    <div
      className="app-surface"
      data-testid={resting && !onUnsaved ? "resting-app" : "app-surface"}
      style={height ? {} : FILLS}
    >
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
      {!running && trial === undefined && <KeptWords place={place} app={appPlace} />}
      {running ? (
        <Running
          key={`${running.key}:${shown.n}`}
          name={app.name}
          source={running.sources.get(shown.n)!.source}
          collections={running.sources.get(shown.n)!.collections}
          session={running.session}
          appPlace={trial === undefined ? appPlace : null}
          atRisk={running.atRisk}
          canUndo={app.saved && canUndo}
          resting={resting}
          {...((keep || form) && {
            place,
            inApps: form !== undefined,
            about: { n: shown.n, source: running.sources.get(shown.n)! } satisfies Kept,
          })}
          onEdited={(value) => {
            setEdited(value);
            onEdited?.(value);
          }}
          {...(ready &&
            !resting && {
              offer: (
                <SwitchDesign
                  key={ready.n}
                  fallbackFocus={fallbackFocus}
                  onSwitch={() => {
                    keptPages?.forget(place);
                    setShown(ready);
                    setReady(null);
                    setEdited(false);
                    onEdited?.(false);
                  }}
                />
              ),
            })}
          onUnsaved={onUnsaved}
          {...(trial === undefined &&
            !running.session.keepsValues && {
              result: pageResult("app", JSON.stringify([engine, pairing || null, app.id])),
            })}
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

function SwitchDesign({
  onSwitch,
  fallbackFocus,
}: {
  onSwitch: () => void;
  fallbackFocus: SurfaceProps["fallbackFocus"];
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="app-surface-bar">
      <p role="status">New design ready</p>
      <button type="button" className="button" data-size="sm" onClick={() => setAsking(true)}>
        Switch design
      </button>
      {asking && (
        <Confirm
          title="Switch to the new design?"
          {...(fallbackFocus && { fallbackFocus })}
          text="Switching will discard your unsaved changes."
          action="Switch design"
          cancel="Keep editing"
          onAction={onSwitch}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>
  );
}

const entryCount = (n: number) => (n === 1 ? "1 entry" : `${n} entries`);

// A normal save finishes before this appears. More entries can queue behind the first.
function AwaitingSave({ count, inline }: { count: number; inline: boolean }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 1_000);
    return () => clearTimeout(timer);
  }, []);
  if (!show) return null;
  const line = `${entryCount(count)} waiting for confirmation`;
  if (inline) return <span>{line}</span>;
  return (
    <div className="app-surface-bar" data-quiet="">
      <p role="status">{line}</p>
    </div>
  );
}

function Running({
  name,
  source,
  collections,
  session,
  appPlace,
  atRisk,
  canUndo,
  resting,
  onEdited,
  offer,
  result: initialResult,
  place,
  about,
  inApps,
  height,
  onHeight,
  onUnsaved,
}: {
  name: string;
  source: string;
  collections: AppCollection[];
  session: AppSession;
  appPlace: string | null;
  atRisk: () => number;
  canUndo: boolean;
  resting: boolean | undefined;
  onEdited: (edited: boolean) => void;
  offer?: ReactNode;
  result?: string;
  /** Where a card's form waits while its chat isn't drawn; absent where it is never put away. */
  place?: string | null;
  about?: Kept;
  inApps?: boolean;
  height?: number;
  onHeight?: (height: number) => void;
  onUnsaved?: ((count: number) => void) | undefined;
}) {
  // Some apps copy unfinished fields into page storage. Keep it with the frame's original
  // engine and pairing, even while disconnected.
  const [result] = useState(initialResult);
  const state = useSyncExternalStore(
    session.subscribe,
    () => session.state,
    () => session.state,
  );
  const { status, connected, pending, unsaved } = state;
  const refusal =
    state.review?.needsRestore && canUndo
      ? "An entry was deleted. In Apps, check What changed for Undo."
      : state.why;
  const computer = useClawtrateSelector(({ connection }) => connection.computer);
  const update =
    refusal === PAGE_ENGINE_UPDATE
      ? featureUpdate("page", connected ? computer : undefined)
      : refusal === PAGE_UPDATE
        ? featureUpdate("app")
        : null;
  const why = update?.line ?? refusal;
  const updates = connected && update?.button;
  const [valuesVersion, setValuesVersion] = useState(0);
  const [refresh, setRefresh] = useState<(() => void) | null>(null);
  const [unstored, setUnstored] = useState<readonly TypedField[] | null>([]);
  const drops = useDroppedFields(appPlace, unstored);
  const keptPages = useKeptPages();
  useEffect(() => {
    onUnsaved?.(pending);
    return () => onUnsaved?.(0);
  }, [onUnsaved, pending]);
  const lost = useSyncExternalStore(onEntryCopy, atRisk, atRisk);
  const waiting = !lost && !connected && why === null;
  const total = lost ? Math.max(lost, pending) : unsaved;
  const confirming = connected && !lost && pending > unsaved && (
    <AwaitingSave count={pending - unsaved} inline={total > 0} />
  );
  const count = entryCount(total);
  const details =
    state.review && (!waiting || unsaved > 1) ? reviewLines(collections, state.review) : [];
  const line = waiting ? `${count} waiting` : `${count} not saved`;
  if (status === "closed")
    return (
      <div className="app-surface-wait">
        <p role="status">This app isn’t available any more.</p>
      </div>
    );
  const page = {
    ...{ title: name, source, app: session, appPlace, resting, onEdited },
    fills: height === undefined,
    synced: valuesVersion > 0,
    onTyped: (_typed: unknown, fields: readonly TypedField[] | null) => setUnstored(fields),
    onRefresh: (offer?: (() => void) | null) => {
      setRefresh(() => offer ?? null);
      // Restarting on frame cleanup would hide the failure and its Try again button.
      if (offer !== null) return;
      // The page starts over with the saved values: what was unfinished in it was given up.
      keptPages?.forget(place ?? null);
      setValuesVersion((n) => n + 1);
    },
    ...(result !== undefined && { result }),
    onClose: () => {},
    onHeight: (next: number) => onHeight?.(next),
  };
  const changed = drops === null ? PAGE_REFRESH : PAGE_REFRESH_DROPS;
  return (
    <>
      <div className="interactive-content app-surface-page" style={height ? { height } : undefined}>
        {place === undefined ? (
          <PageSurface key={valuesVersion} {...page} />
        ) : (
          <KeptPage
            key={valuesVersion}
            {...page}
            place={place}
            version={String(about?.n)}
            about={about}
            inApps={inApps}
          />
        )}
      </div>
      <KeptWords place={place ?? null} app={appPlace} />
      {offer}
      {total > 0 ? (
        <div
          key={state.review?.id}
          className="app-surface-bar"
          data-review={details.length ? "" : undefined}
          role="group"
          aria-label={line}
        >
          <p role={lost ? "alert" : "status"}>
            <b>{line}</b>
            {lost > 0 && (
              <span>
                {lost < total
                  ? `Quitting now will lose ${entryCount(lost)}.`
                  : lost === 1
                    ? "Quitting now will lose this entry."
                    : "Quitting now will lose these entries."}
              </span>
            )}
            {confirming}
            {details.map((detail, index) => (
              <span key={index}>{detail}</span>
            ))}
            {(why || waiting) && <span>{why ?? "Saves when you’re back online"}</span>}
          </p>
          {updates}
          {unsaved > 0 && (
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="sm"
              onClick={(event) => {
                if (event.detail <= 1) session.discard(state);
              }}
            >
              Discard
            </button>
          )}
          {connected && unsaved > 0 && state.canRetry && !state.discardOnly && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              onClick={(event) => {
                if (event.detail <= 1) session.retry(state);
              }}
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
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => session.retry(state)}
          >
            Try again
          </button>
        </div>
      ) : refresh ? (
        <div className="app-surface-bar">
          <p role="status">
            {why && <span>{why}</span>}
            <b>{changed.text}</b>
            <span>
              {drops ? `Refreshing replaces what you entered in ${drops}.` : changed.more}
            </span>
          </p>
          {updates}
          <button type="button" className="button" onClick={refresh}>
            {PAGE_REFRESH.button}
          </button>
        </div>
      ) : why ? (
        <div className="app-surface-bar">
          <p role="status">{why}</p>
          {updates}
        </div>
      ) : !connected ? (
        <div className="app-surface-bar" data-quiet="">
          <p role="status">{NOT_CONNECTED}</p>
        </div>
      ) : (
        confirming
      )}
    </>
  );
}
