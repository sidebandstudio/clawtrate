import {
  appExportParts,
  cleanFileName,
  fitFileName,
  type AppDetail,
  type GatewayStamp,
  type RemovedApp,
} from "@clawtrate/core";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import { clockTime, daysAgo, listDay } from "../format.ts";
import { BackIcon, CloseIcon } from "../icons.tsx";
import { Saved } from "../SavedPlace.tsx";
import { browserDownload, hostSave } from "../work/download.ts";
import { REFRESH_FAILED, useActivityUpdates, type Activity } from "./activity.ts";
import { AppTile } from "./AppTile.tsx";
import { onEntryCopy } from "./entry-copy.ts";
import { appWritesToDelete, forgetConfirmedWrites } from "./open-apps.ts";
import { activityValue, entryFacts, purgeBody, verb, who } from "./words.ts";

export type HistoryPage = "Designs" | "What changed" | "Export" | "Recently deleted";
const undone = { add: "Removed", update: "Reverted changes to", remove: "Restored" };

export function AppHistory({
  page,
  unsaved,
  appId,
  stamp,
  interactive,
  manages,
  phone,
  version,
  onPreview,
  onClose,
}: {
  page: HistoryPage;
  unsaved: number;
  appId: string | null;
  stamp: GatewayStamp;
  interactive: boolean;
  manages: boolean;
  phone: boolean;
  version: number | undefined;
  onPreview: (n: number) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const connected = useClawtrateSelector((state) => state.connection.status === "connected");
  const [data, setData] = useState<AppDetail | Activity | RemovedApp[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [actionError, setActionError] = useState("");
  const error = loadFailed ? "Couldn’t load this list." : actionError;
  const [refusal, setRefusal] = useState<{ change: number; message: string } | null>(null);
  const [notice, setNotice] = useState<ReactNode>("");
  const [busy, setBusy] = useState(false);
  const [purge, setPurge] = useState<RemovedApp | null>(null);
  const [pending, setPending] = useState(() => new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const { gatewayId, target } = stamp;
  useLayoutEffect(() => {
    if (!purge || !gatewayId) return;
    const read = () => setPending(appWritesToDelete(gatewayId, purge.id));
    read();
    globalThis.addEventListener?.("storage", read);
    const stop = onEntryCopy(read);
    return () => {
      globalThis.removeEventListener?.("storage", read);
      stop();
    };
  }, [gatewayId, purge]);
  const refresh = () => setAttempt((n) => n + 1);
  useEffect(() => {
    setLoadFailed(false);
    setData(null);
    setPurge(null);
    setRefusal(null);
    if (!connected) {
      setActionError("");
      setNotice("");
      return;
    }
    let here = true;
    const stamp = { gatewayId, target };
    const read =
      appId === null
        ? bridge.invoke({ type: "listRemovedApps", stamp })
        : page === "What changed"
          ? bridge.invoke({ type: "readAppActivity", appId, stamp })
          : bridge.invoke({ type: "readApp", appId, stamp });
    void read.then(
      (result) => {
        if (here) setData(result);
      },
      () => {
        if (here) setLoadFailed(true);
      },
    );
    return () => void (here = false);
  }, [bridge, connected, gatewayId, target, page, appId, version, attempt]);

  const changed = useClawtrateSelector(
    (state) => state.apps?.find((app) => app.id === appId)?.changed,
  );
  const readActivity = (before?: number) =>
    bridge.invoke({
      type: "readAppActivity",
      appId: appId!,
      stamp,
      ...(before !== undefined && { before }),
    });
  useActivityUpdates(
    data && "changes" in data ? data : null,
    changed,
    busy,
    readActivity,
    (latest) => {
      const id = title.current?.ownerDocument.activeElement?.getAttribute("aria-describedby");
      if (
        id?.startsWith("change-") &&
        !latest.changes.some((row) => row.undoable && id === `change-${row.change}`)
      )
        document.getElementById(id)?.focus({ preventScroll: true });
      setData(latest);
    },
  );

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setNotice("");
      setActionError(failure instanceof Error ? failure.message : String(failure));
      title.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  const recover = (app: RemovedApp, remove: boolean) =>
    void run(async () => {
      setPurge(null);
      try {
        await bridge.invoke(
          remove
            ? { type: "purgeApp", appId: app.id, removedAt: app.removedAt, stamp }
            : { type: "restoreApp", appId: app.id, removedAt: app.removedAt, stamp },
        );
        if (remove) forgetConfirmedWrites(pending);
        setNotice(remove ? `Deleted ${app.name} for good` : `Restored ${app.name}`);
      } finally {
        refresh();
      }
      requestAnimationFrame(() => title.current?.focus());
    });
  const save = (app: AppDetail, collection: string | null) =>
    void run(async () => {
      const stem = cleanFileName(app.name);
      const name = fitFileName(collection ? `${stem} - ${collection}.csv` : `${stem}.json`);
      setNotice("Exporting…");
      const appId = app.id;
      if (!bridge.saveAppExport) {
        const pages = appExportParts(collection, (after) =>
          bridge.invoke({ type: "exportApp", appId, stamp, ...(after !== undefined && { after }) }),
        );
        const parts: Blob[] = [];
        for await (const page of pages) parts.push(new Blob([page]));
        const type = collection === null ? "application/json" : "text/csv;charset=utf-8";
        browserDownload(name, new Blob(parts, { type }));
        setNotice(`Requested download of ${name}`);
        return;
      }
      const result = await hostSave(name, () =>
        bridge.saveAppExport!({ appId, stamp, name, collection }),
      );
      if (result && !result.ok)
        throw new Error([result.announcement, result.detail].filter(Boolean).join(" "));
      setNotice(result && <Saved words={result.announcement} place={result.place} />);
    });

  const content = () => {
    if (!connected)
      return (
        <p className="a-access-line" role="status">
          Not connected
        </p>
      );
    if (!data)
      return error ? null : (
        <p className="a-access-line" role="status">
          Loading…
        </p>
      );
    if (Array.isArray(data))
      return data.length === 0 ? (
        <p className="a-access-line">No recently deleted apps</p>
      ) : (
        data.map((app) => (
          <div className="a-event" key={app.id}>
            <AppTile icon={app.icon} tint={app.tint} />
            <div id={`removed-${app.id}`}>
              <strong>{app.name}</strong>
              <span>Goes for good on {listDay(app.purgedAt)}</span>
            </div>
            {manages && !app.readOnly && (
              <div className="a-recover">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={busy}
                  aria-describedby={`removed-${app.id}`}
                  onClick={() => recover(app, false)}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className="button"
                  data-variant="quiet"
                  data-tone="danger"
                  data-size="sm"
                  disabled={busy}
                  aria-describedby={`removed-${app.id}`}
                  onClick={() => setPurge(app)}
                >
                  Delete for good…
                </button>
              </div>
            )}
          </div>
        ))
      );
    if ("changes" in data) {
      const { changes, next, earlierFailed, refreshFailed = false } = data;
      if (!changes.length && !refreshFailed)
        return <p className="a-access-line">No recent changes</p>;
      return (
        <>
          {refreshFailed && (
            <p className="a-access-line" role="status">
              {REFRESH_FAILED}
            </p>
          )}
          {changes.map(({ change, at, by, op, restored, title: entry, fields, undoable }, i) => (
            <Fragment key={change}>
              {(!i || daysAgo(at, changes[i - 1]!.at) !== 0) && <h3>{listDay(at)}</h3>}
              <div className="a-event">
                <div id={`change-${change}`} tabIndex={-1}>
                  <strong>
                    {restored ? "Restored" : verb[op]} {entry}
                  </strong>
                  {op === "update"
                    ? fields.map(({ type, label, before, value }, index) => (
                        <div className="a-facts" key={index}>
                          {label}
                          <span className="visually-hidden"> from </span>{" "}
                          {activityValue(type, before!, value)}
                          <span aria-hidden="true"> → </span>
                          <span className="visually-hidden"> to </span>
                          {activityValue(type, value, before)}
                        </div>
                      ))
                    : fields.length > 0 && <div className="a-facts">{entryFacts(fields)}</div>}
                  <span>
                    {who(by)} · {clockTime(at)}
                  </span>
                  {refusal?.change === change && (
                    <p className="form-error" role="alert">
                      {refusal.message}
                    </p>
                  )}
                </div>
                {interactive && undoable && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    disabled={busy}
                    aria-describedby={`change-${change}`}
                    onClick={() =>
                      void run(async () => {
                        setRefusal(null);
                        try {
                          await bridge.invoke({
                            type: "undoAppChange",
                            appId: appId!,
                            change,
                            stamp,
                          });
                        } catch (failure) {
                          const message =
                            failure instanceof Error ? failure.message : String(failure);
                          setRefusal({ change, message });
                          const latest = await readActivity().catch(() => null);
                          if (latest?.changes.some((row) => row.change === change)) setData(latest);
                          requestAnimationFrame(() =>
                            document.getElementById(`change-${change}`)?.focus(),
                          );
                          return;
                        }
                        setNotice(`${undone[op]} ${entry}`);
                        refresh();
                        title.current?.focus();
                      })
                    }
                  >
                    Undo
                  </button>
                )}
              </div>
            </Fragment>
          ))}
          {earlierFailed && (
            <p className="form-error" role="alert">
              Couldn’t load earlier changes.
            </p>
          )}
          {next !== null && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={(event) => {
                const button = event.currentTarget;
                void run(async () => {
                  const more = await readActivity(next).catch(() => null);
                  setData((current) => {
                    if (current !== data) return current;
                    return more
                      ? {
                          changes: [...changes, ...more.changes],
                          next: more.next,
                          refreshFailed,
                        }
                      : { ...data, earlierFailed: true };
                  });
                  requestAnimationFrame(() => {
                    if (!more) return button.focus();
                    const first = more.changes[0];
                    if (first) document.getElementById(`change-${first.change}`)?.focus();
                    else title.current?.focus();
                  });
                });
              }}
            >
              {earlierFailed ? "Try again" : "Show earlier changes"}
            </button>
          )}
        </>
      );
    }
    if (page === "Export")
      return (
        <>
          <div className="a-event">
            <div id="export-whole">
              <strong>Whole app and entries</strong>
              <span>{data.name}</span>
            </div>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={busy}
              id="save-json"
              aria-labelledby="save-json export-whole"
              onClick={() => save(data, null)}
            >
              Save JSON
            </button>
          </div>
          {data.collections.map(({ key, label }, i) => (
            <div className="a-event" key={key}>
              <strong id={`export-entries-${key}`}>
                {data.collections.length > 1 && `${i + 1}. `}Entries in {label}
              </strong>
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                id={`save-csv-${key}`}
                aria-labelledby={`save-csv-${key} export-entries-${key}`}
                onClick={() => save(data, key)}
              >
                Save CSV
              </button>
            </div>
          ))}
        </>
      );
    const used = data.versions.filter((v) => v.state === "used");
    return (
      <>
        {used.map(({ n, note, madeAt, madeBy, current }) => (
          <div className="a-event" key={n}>
            <div id={`design-${n}`}>
              <strong>{note || (n === 1 ? "Original design" : `Design ${n}`)}</strong>
              <span>
                {who(madeBy)} · {listDay(madeAt)}, {clockTime(madeAt)}
              </span>
            </div>
            {current ? (
              <span>Current</span>
            ) : (
              <button
                type="button"
                className="button"
                data-size="sm"
                aria-describedby={`design-${n}`}
                onClick={() => onPreview(n)}
              >
                Preview
              </button>
            )}
          </div>
        ))}
        {used.length < 2 && <p className="a-access-line">No other designs yet</p>}
      </>
    );
  };
  return (
    <>
      <Dialog kind="create" labelledBy="a-history-title" onClose={onClose} testId="app-history">
        <div className="b-sheet a-history">
          <header className="b-head">
            <h2 ref={title} id="a-history-title" tabIndex={-1}>
              {page}
            </h2>
            <button
              type="button"
              className={phone ? "icon-button b-back" : "icon-button b-close"}
              data-variant="quiet"
              aria-label={phone ? "Back" : "Close"}
              onClick={onClose}
            >
              {phone ? <BackIcon /> : <CloseIcon />}
            </button>
          </header>
          <div className="b-body">
            {connected && error && (
              <div className="a-event" role="alert">
                <p className="form-error">{error}</p>
                {loadFailed && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => {
                      title.current?.focus();
                      refresh();
                    }}
                  >
                    Try again
                  </button>
                )}
              </div>
            )}
            {connected && !error && notice && (
              <p className="a-access-line" role="status">
                {notice}
              </p>
            )}
            {page === "Export" && unsaved > 0 && (
              <p className="a-access-line" role="status">
                {unsaved === 1
                  ? "1 change on this device isn’t saved yet, so it may be missing from the file."
                  : `${unsaved} changes on this device aren’t saved yet, so they may be missing from the file.`}
              </p>
            )}
            {content()}
          </div>
        </div>
      </Dialog>
      {purge && manages && connected && gatewayId && (
        <Confirm
          title={`Delete “${purge.name}” for good?`}
          text={purgeBody(purge, pending.size)}
          action="Delete for good"
          onCancel={() => setPurge(null)}
          onAction={() => {
            const now = appWritesToDelete(gatewayId, purge.id);
            if (
              now.size !== pending.size ||
              [...now].some(([key, value]) => pending.get(key) !== value)
            )
              setPending(now);
            else recover(purge, true);
          }}
        />
      )}
    </>
  );
}
