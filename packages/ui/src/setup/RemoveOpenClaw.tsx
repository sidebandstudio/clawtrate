// Remove OpenClaw… (docs/design/setup.md §11, F-514): Settings › Gateway's row for the OpenClaw
// that Clawtrate set up on this Mac, and its one sheet. The row shows only what the host's record
// names; a gateway Clawtrate didn't set up is never offered. The sheet lists what goes and asks
// whether to keep the gateway's settings, bots and conversations, on by default, and marks
// deleting them with the warning triangle. The host proves the install is its own before anything
// goes; its steps, a refusal or a failure with Try again, and what is left afterwards, item by
// item, are what `SetupState.removal` says.

import type {
  HostInfo,
  InstalledOpenClaw,
  RemovalFailure,
  RemovalItem,
  RemovalItemState,
  RemovalRefusal,
  SetupRemoval,
} from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { Note } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useForget } from "../forget.ts";
import { CloseIcon } from "../icons.tsx";

const KEEP = "Keep the gateway's settings, bots and conversations";

const GOES = [
  "The OpenClaw program in Clawtrate's app data",
  "Its service, which starts the gateway when you log in",
  "Clawtrate's record of the setup",
];

const STEPS = (keepData: boolean) => [
  "Check that Clawtrate set it up",
  keepData ? "Stop and remove its service" : "Stop its service and delete its data",
  "Remove the program",
  "Remove Clawtrate's record",
];

const REFUSED: Record<Exclude<RemovalRefusal, "busy">, string> = {
  record: "Clawtrate's record of the setup is missing or has changed.",
  program: "The program folder isn't the one Clawtrate set up.",
  profile: "The gateway's folder isn't the one Clawtrate set up.",
  service: "The gateway's service doesn't run the program Clawtrate set up.",
  unreadable: "Clawtrate couldn't read everything it checks.",
  lock: "Clawtrate couldn't lock OpenClaw's setup against other changes.",
  replaced: "Clawtrate's record now names another setup of OpenClaw than the one you confirmed.",
};

const FAILED: Record<RemovalFailure, string> = {
  uninstall: "OpenClaw's uninstall didn't finish.",
  logs: "OpenClaw's uninstall couldn't delete the gateway's logs folder, twice.",
  service: "The gateway's service is still there after OpenClaw's uninstall.",
  program: "Clawtrate couldn't remove the program folder.",
  profile: "Clawtrate couldn't delete the .openclaw-clawtrate folder.",
  record: "Clawtrate couldn't update its record of the setup.",
  aside:
    "Where Clawtrate sets the program aside to delete it, there is a folder it can't prove is the program. Clawtrate left it alone.",
  data: "OpenClaw's program is already removed, so its uninstall can't delete the gateway's settings, bots and conversations.",
  restore:
    "Clawtrate couldn't put the .openclaw-clawtrate folder back. It is in your home folder, under a name that starts with .openclaw-clawtrate-removing.",
  unconfirmed: "Clawtrate couldn't confirm the .openclaw-clawtrate folder is back in place.",
};

const ITEM: Record<RemovalItem, string> = {
  service: "The gateway's service",
  "service-file": "The service's file",
  profile: "The .openclaw-clawtrate folder",
  program: "The program",
  record: "Clawtrate's record",
  log: "The service's log file",
  gateway: "Clawtrate's connection to this gateway",
};

function itemState(item: RemovalItem, state: RemovalItemState): string {
  if (state === "trash") return "In the Trash";
  if (state === "kept") return "Kept";
  if (state === "left") return "Still there";
  if (state === "unknown") return "Couldn't check";
  return item === "profile" ? "Deleted" : "Removed";
}

/** What the host's record says Clawtrate set up here, read again as a removal moves on. */
function useInstalled(offered: boolean, phase: SetupRemoval["phase"] | undefined) {
  const bridge = useBridge();
  const [installed, setInstalled] = useState<InstalledOpenClaw | null>(null);
  useEffect(() => {
    if (!offered) return;
    let live = true;
    bridge.invoke({ type: "setupInstalled" }).then(
      (found) => live && setInstalled(found),
      () => live && setInstalled(null),
    );
    return () => {
      live = false;
    };
  }, [bridge, offered, phase]);
  return offered ? installed : null;
}

/**
 * The row and its sheet. `onRemoved`: the report's Done, once OpenClaw is gone, which closes
 * Settings so the first screen shows.
 */
export function RemoveOpenClaw({ info, onRemoved }: { info: HostInfo; onRemoved: () => void }) {
  const removal = useClawtrateState().setup?.removal ?? null;
  const installed = useInstalled(info.setup?.install === true, removal?.phase);
  const [asking, setAsking] = useState(false);
  return (
    <>
      {installed && (
        <>
          <h4 className="b-group">On this Mac</h4>
          <div className="facts settings-card" data-testid="installed-openclaw">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <span className="settings-card-title">OpenClaw</span>
                <small>
                  {installed.unfinished
                    ? "An earlier removal stopped part way."
                    : `Clawtrate set up OpenClaw ${installed.version} here.`}
                </small>
              </span>
              <span className="settings-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-tone="danger"
                  onClick={() => setAsking(true)}
                >
                  Remove OpenClaw…
                </button>
              </span>
            </div>
          </div>
        </>
      )}
      {(asking || removal) && (
        <RemovalSheet
          removal={removal}
          installed={installed}
          onCancel={() => setAsking(false)}
          onClosed={(done) => {
            setAsking(false);
            if (done) onRemoved();
          }}
        />
      )}
    </>
  );
}

/** The removed gateway, which couldn't be forgotten: Forget tries that again, and nothing else. */
function ForgetAgain({ url }: { url: string }) {
  const { forget, failure } = useForget();
  const [forgotten, setForgotten] = useState(false);
  if (forgotten) return <dd>Forgotten</dd>;
  return (
    <dd className="b-wrap-value b-label-value">
      <span>{failure ?? "Still there"}</span>
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label="Forget this gateway"
        onClick={() => void forget(url).then(setForgotten)}
      >
        Forget
      </button>
    </dd>
  );
}

function RemovalSheet({
  removal,
  installed,
  onCancel,
  onClosed,
}: {
  removal: SetupRemoval | null;
  installed: InstalledOpenClaw | null;
  onCancel: () => void;
  onClosed: (done: boolean) => void;
}) {
  const bridge = useBridge();
  const [keepData, setKeepData] = useState(true);
  const send = (keep: boolean) => void bridge.send({ type: "setupRemove", keepData: keep });
  const close = () => {
    if (removal?.phase === "removing") return;
    if (!removal) return onCancel();
    void bridge.send({ type: "setupCloseRemoval" });
    onClosed(removal.phase === "done");
  };
  const phase = removal?.phase ?? "confirm";
  const busy = phase === "removing";

  let title: string;
  let body: ReactNode;
  let actions: ReactNode = null;
  if (!removal) {
    title = "Remove OpenClaw from this Mac?";
    body = (
      <>
        <p className="b-delete-lead" id="remove-openclaw-lead">
          Bots on this gateway stop working until OpenClaw is set up again.
        </p>
        {installed?.unfinished && (
          <Note tone="warn" testId="remove-openclaw-unfinished">
            <p>
              An earlier removal stopped part way.
              {installed.profileLeft &&
                " The .openclaw-clawtrate folder is still in your home folder."}
            </p>
          </Note>
        )}
        <h3 className="b-group">Clawtrate removes</h3>
        <ul className="b-list" data-testid="remove-openclaw-goes">
          {GOES.map((line) => (
            <li key={line}>{line}</li>
          ))}
          {!keepData && <li>The gateway&apos;s settings, bots and conversations</li>}
        </ul>
        <label className="b-delete-check">
          <input
            type="checkbox"
            checked={keepData}
            aria-describedby="remove-openclaw-keep"
            onChange={(event) => setKeepData(event.target.checked)}
          />
          <span>{KEEP}</span>
        </label>
        {keepData ? (
          <p
            className="b-hint b-delete-folder"
            id="remove-openclaw-keep"
            data-testid="remove-openclaw-keep"
          >
            {/* A removal that stopped part way may have deleted some of them already. */}
            {installed?.unfinished
              ? "Whatever is still in the .openclaw-clawtrate folder stays there."
              : "They stay in the .openclaw-clawtrate folder in your home folder."}
          </p>
        ) : (
          <Note tone="danger" testId="remove-openclaw-keep">
            <p id="remove-openclaw-keep">They&apos;re deleted and can&apos;t be brought back.</p>
          </Note>
        )}
      </>
    );
    actions = (
      <>
        <button
          type="button"
          className="button"
          data-variant="quiet"
          data-b-focus=""
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="button" className="button" data-tone="danger" onClick={() => send(keepData)}>
          Remove OpenClaw
        </button>
      </>
    );
  } else if (removal.phase === "removing") {
    title = "Removing OpenClaw…";
    body = (
      <ol className="setup-steps" aria-label="Removing" data-testid="remove-openclaw-steps">
        {STEPS(removal.keepData).map((label, index) => {
          const state =
            index < removal.step ? "done" : index === removal.step ? "current" : "pending";
          return (
            <li
              key={label}
              data-state={state}
              aria-current={state === "current" ? "step" : undefined}
            >
              <span
                className="glyph"
                data-state={state === "done" ? "done" : state === "current" ? "working" : "queued"}
                aria-hidden="true"
              />
              <span role={state === "current" ? "status" : undefined}>{label}</span>
            </li>
          );
        })}
      </ol>
    );
  } else if (removal.phase === "refused") {
    const refusal = removal.refusal ?? "busy";
    const unproved = refusal !== "busy" && refusal !== "lock" && refusal !== "replaced";
    title =
      refusal === "busy"
        ? "OpenClaw is being set up"
        : unproved
          ? "Clawtrate won't remove this OpenClaw"
          : "Nothing was removed";
    body =
      refusal === "busy" ? (
        <p className="b-delete-lead" data-testid="remove-openclaw-refused">
          Wait until it finishes, then try again. Nothing was removed.
        </p>
      ) : (
        <Note tone="danger" testId="remove-openclaw-refused">
          {unproved && (
            <p>
              Clawtrate can&apos;t prove it set up this OpenClaw, so it won&apos;t remove it.
              Nothing was removed.
            </p>
          )}
          <p>{REFUSED[refusal]}</p>
        </Note>
      );
    const retry = refusal === "busy" || refusal === "unreadable" || refusal === "lock";
    actions = (
      <>
        <button
          type="button"
          className="button"
          data-variant={retry ? "quiet" : undefined}
          data-b-focus=""
          onClick={close}
        >
          Close
        </button>
        {retry && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            onClick={() => send(removal.keepData)}
          >
            Try again
          </button>
        )}
      </>
    );
  } else {
    const failed = removal.phase === "failed";
    // Without the program, finishing is all that is left: the data stays unless the person moves it.
    const finish = removal.failure === "data";
    title = failed ? "OpenClaw wasn't fully removed" : "OpenClaw was removed";
    body = (
      <>
        {failed ? (
          <Note tone="danger">
            <p>{FAILED[removal.failure ?? "uninstall"]}</p>
          </Note>
        ) : (
          <p className="b-delete-lead">What is left on this Mac:</p>
        )}
        {failed && <h3 className="b-group">What is left</h3>}
        {removal.report.length > 0 && (
          <dl className="facts settings-card" data-testid="remove-openclaw-report">
            {removal.report.map(({ item, state }) => (
              <div key={item} data-state={state}>
                <dt>{ITEM[item]}</dt>
                {item === "gateway" && removal.forget ? (
                  <ForgetAgain url={removal.forget} />
                ) : (
                  <dd>{itemState(item, state)}</dd>
                )}
              </div>
            ))}
          </dl>
        )}
        {/* Setting up again makes its profile anew: a kept one is in its way. */}
        {!failed &&
          removal.report.some(({ item, state }) => item === "profile" && state !== "removed") && (
            <p className="b-hint" data-testid="remove-openclaw-again">
              To set OpenClaw up here again, first move the .openclaw-clawtrate folder in your home
              folder to the Trash.
            </p>
          )}
        {finish && (
          <p className="b-hint" data-testid="remove-openclaw-data">
            To delete them, move the .openclaw-clawtrate folder in your home folder to the Trash.
          </p>
        )}
      </>
    );
    actions = failed ? (
      <>
        <button type="button" className="button" data-variant="quiet" onClick={close}>
          Close
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-b-focus=""
          onClick={() => send(finish || removal.keepData)}
        >
          {finish ? "Finish removing" : "Try again"}
        </button>
      </>
    ) : (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-b-focus=""
        onClick={close}
      >
        Done
      </button>
    );
  }

  return (
    <Dialog
      kind="delete"
      labelledBy="remove-openclaw-title"
      describedBy={removal ? undefined : "remove-openclaw-lead"}
      role={removal ? undefined : "alertdialog"}
      onClose={close}
      testId="remove-openclaw"
    >
      <div className="b-sheet" aria-busy={busy}>
        <header className="b-head">
          <h2 id="remove-openclaw-title" tabIndex={-1}>
            {title}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">{body}</div>
        {actions && (
          <footer className="b-foot">
            <div className="b-actions b-delete-actions">{actions}</div>
          </footer>
        )}
      </div>
    </Dialog>
  );
}
