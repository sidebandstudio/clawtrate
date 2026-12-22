// Moving this computer's bots to the engine it joined (#2535), from a computer's page in Settings ›
// Computers. On this computer: Move bots, whose sheet shows the move as its engine says it goes,
// bot by bot, waiting for the other engine to allow it, and Move again once it stopped. On the
// engine the bots go to: a person letting a computer that joined it, linked while its move waits,
// bring at most some of its bots.
import { MOVE_BOTS_MAX, type EngineMove, type MoveMachinesRead } from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { WarningIcon } from "../cards/parts.tsx";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { MOVE_WORDS as W } from "./move-words.ts";
import "./first-run.css";
import "../import/bring.css";
import "./move.css";

function OpenRow({ title, line, onOpen }: { title: string; line: string; onOpen: () => void }) {
  return (
    <div>
      <button type="button" className="b-open settings-card-row" onClick={onOpen}>
        <span className="settings-card-text">
          <span className="settings-card-title">{title}</span>
          <small>{line}</small>
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

function Sheet({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Dialog kind="confirm" labelledBy={titleId} onClose={onClose} testId={testId}>
      <div className="b-confirm other-sheet bring-sheet">
        <div className="other-sheet-head bring-head">
          <h2 id={titleId} tabIndex={-1}>
            {title}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label={W.close}
            title={W.close}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        {children}
      </div>
    </Dialog>
  );
}

/** On this computer, while its engine keeps the link to an engine it joined. */
export function MoveBotsRow() {
  const { connection, engineWork } = useClawtrateState();
  const [open, setOpen] = useState(false);
  const move = engineWork?.move;
  if (!connection.canManage || !(engineWork?.joined || move?.state === "moving")) return null;
  const line =
    move?.state === "moving"
      ? move.waitsForAllow
        ? W.rowWaiting
        : W.rowMoving(move.moved, move.bots.length)
      : move?.state === "stopped"
        ? W.rowStopped
        : W.rowLine;
  return (
    <>
      <OpenRow title={W.title} line={line} onOpen={() => setOpen(true)} />
      {open && <MoveSheet onClose={() => setOpen(false)} />}
    </>
  );
}

/** Each bot of a move as it goes: those that went, the one going or that stopped it, the rest. */
function MoveList({ move }: { move: EngineMove }) {
  return (
    <ul className="fr-card">
      {move.bots.map((bot, at) => {
        const went = at < move.moved;
        const now = at === move.moved;
        return (
          <li
            key={bot.id}
            className="fr-row bring-row"
            data-next={went || now ? undefined : ""}
            data-testid="move-bot"
          >
            <div className="fr-grow">
              <p className="fr-name">{bot.name}</p>
            </div>
            <span className="fr-state">
              {went ? (
                <>
                  <i className="fr-dot" data-tone="ok" />
                  {W.moved}
                </>
              ) : now && move.state === "stopped" ? (
                <>
                  <WarningIcon className="move-warning" />
                  {W.didntMove}
                </>
              ) : now && !move.waitsForAllow ? (
                W.moving
              ) : move.state === "moving" ? (
                W.waiting
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function MoveSheet({ onClose }: { onClose: () => void }) {
  const bridge = useBridge();
  const { bots, engineWork } = useClawtrateState();
  const move = engineWork?.move;
  // The move the sheet shows: one running or stopped as it opens, or the one it started.
  const [following, setFollowing] = useState(move && move.state !== "moved" ? move.id : null);
  const [chosen, setChosen] = useState(() => new Set(bots.map((bot) => bot.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = move?.id === following ? move : undefined;

  const start = (botIds: string[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    bridge
      .invoke({ type: "moveBots", botIds })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setBusy(false);
        if (answer.kind === "started") setFollowing(answer.moveId);
        else setError(answer.kind === "refused" ? answer.reason : W.startFailed);
      });
  };
  const errorLine = error && (
    <p className="form-error" role="alert">
      {error}
    </p>
  );

  if (shown?.state === "moved") {
    const n = shown.bots.length;
    return (
      <Sheet title={W.title} testId="move-bots" onClose={onClose}>
        <p className="bring-lede" role="status">
          <strong>{W.landed(n)}</strong>
          <br />
          {W.stillWork(n)}
        </p>
        <MoveList move={shown} />
        <div className="bring-foot">
          <span className="fr-sp" />
          <button type="button" className="button" data-variant="primary" onClick={onClose}>
            {W.done}
          </button>
        </div>
      </Sheet>
    );
  }
  if (shown !== undefined) {
    const left = shown.bots.slice(shown.moved).map((bot) => bot.id);
    return (
      <Sheet title={W.title} testId="move-bots" onClose={onClose}>
        {shown.waitsForAllow && (
          <p className="bring-lede" role="status">
            {W.waitingAllow}
          </p>
        )}
        <MoveList move={shown} />
        {shown.state === "stopped" && (
          <p className="form-error move-reason" role="alert">
            {shown.reason}
          </p>
        )}
        {errorLine}
        <div className="bring-foot">
          {shown.state === "moving" && <p className="fr-line">{W.canClose}</p>}
          <span className="fr-sp" />
          {shown.state === "stopped" && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={busy || undefined}
              onClick={() => start(left)}
            >
              {W.moveAgain}
            </button>
          )}
        </div>
      </Sheet>
    );
  }
  const picked = bots.filter((bot) => chosen.has(bot.id));
  return (
    <Sheet title={W.title} testId="move-bots" onClose={onClose}>
      <p className="bring-lede">{W.lede}</p>
      {bots.length === 0 ? (
        <p className="other-fine bring-fine">{W.noBots}</p>
      ) : (
        <ul className="fr-card">
          {bots.map((bot) => (
            <li
              key={bot.id}
              className="bring-row"
              data-off={chosen.has(bot.id) ? undefined : ""}
              data-testid="move-choose"
            >
              <label className="fr-row bring-toggle">
                <input
                  type="checkbox"
                  className="bring-tick"
                  checked={chosen.has(bot.id)}
                  onChange={() => {
                    const next = new Set(chosen);
                    if (!next.delete(bot.id)) next.add(bot.id);
                    setChosen(next);
                  }}
                />
                <span className="fr-grow fr-name">{bot.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <p className="other-fine bring-fine">
        {W.keepWorking} {W.allowThere}
      </p>
      {errorLine}
      <div className="bring-foot">
        <span className="fr-sp" />
        <button
          type="button"
          className="button"
          data-variant="primary"
          disabled={picked.length === 0 || picked.length > MOVE_BOTS_MAX}
          aria-disabled={busy || undefined}
          onClick={() => start(picked.map((bot) => bot.id))}
        >
          {W.move(picked.length)}
        </button>
      </div>
    </Sheet>
  );
}

/** On the engine the bots go to, once a computer has joined it to run bots. */
export function AllowMovesRow({ here }: { here: string }) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [joined, setJoined] = useState(false);
  const [open, setOpen] = useState(false);
  const canManage = connection.canManage;
  useEffect(() => {
    if (!canManage) return;
    let live = true;
    bridge.invoke({ type: "moveMachines" }).then(
      (read) => live && setJoined(read.kind === "listed" && read.machines.length > 0),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, canManage]);
  if (!canManage || !joined) return null;
  return (
    <>
      <OpenRow title={W.allowTitle} line={W.allowRow(here)} onOpen={() => setOpen(true)} />
      {open && <AllowSheet here={here} onClose={() => setOpen(false)} />}
    </>
  );
}

function AllowSheet({ here, onClose }: { here: string; onClose: () => void }) {
  const bridge = useBridge();
  const [read, setRead] = useState<MoveMachinesRead | null>(null);
  useEffect(() => {
    let live = true;
    bridge.invoke({ type: "moveMachines" }).then(
      (answer) => live && setRead(answer),
      () => live && setRead({ kind: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [bridge]);
  return (
    <Sheet title={W.allowTitle} testId="allow-moves" onClose={onClose}>
      <p className="bring-lede">{W.allowLede(here)}</p>
      {read?.kind === "failed" ? (
        <p className="form-error" role="alert">
          {W.listFailed}
        </p>
      ) : (
        read && (
          <ul className="fr-card">
            {read.machines.map((machine) => (
              <AllowRow key={machine.id} machine={machine} />
            ))}
          </ul>
        )
      )}
      <p className="other-fine bring-fine">{W.arrive}</p>
    </Sheet>
  );
}

function AllowRow({ machine }: { machine: { id: string; name: string; connected: boolean } }) {
  const bridge = useBridge();
  const [count, setCount] = useState("1");
  const [busy, setBusy] = useState(false);
  const [allowed, setAllowed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allow = () => {
    const bots = Number(count);
    if (busy) return;
    if (!Number.isSafeInteger(bots) || bots < 1 || bots > MOVE_BOTS_MAX)
      return setError(W.allowCount);
    setBusy(true);
    setError(null);
    bridge
      .invoke({ type: "moveAllow", machineId: machine.id, bots })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setBusy(false);
        if (answer.kind === "allowed") setAllowed(bots);
        else setError(answer.kind === "refused" ? answer.reason : W.allowFailed);
      });
  };
  return (
    <li className="fr-row bring-row move-allow" data-testid="allow-machine">
      <div className="fr-grow">
        <p className="fr-name">{machine.name}</p>
        {allowed !== null && <p className="fr-line">{W.allowed(allowed)}</p>}
      </div>
      {machine.connected ? (
        <>
          <input
            type="number"
            className="move-count"
            min={1}
            max={MOVE_BOTS_MAX}
            inputMode="numeric"
            value={count}
            aria-label={W.howMany(machine.name)}
            onChange={(event) => setCount(event.target.value)}
          />
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-disabled={busy || undefined}
            onClick={allow}
          >
            {busy ? W.allowing : W.allow}
          </button>
        </>
      ) : (
        <span className="fr-state">
          <i className="fr-dot" />
          {W.notConnected}
        </span>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
