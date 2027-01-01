// Moving this computer's bots to the engine it joined (#2535), from a computer's page in Settings ›
// Computers. On this computer: Move bots, whose sheet shows the move as its engine says it goes,
// bot by bot, waiting for the other engine to allow it, and Move again once it stopped. On the
// engine the bots go to: a person letting a computer that joined it, linked while its move waits,
// bring at most some of its bots.
import {
  listedBots,
  MOVE_BOTS_MAX,
  type ClawtrateState,
  type EngineMove,
  type WorkMachine,
} from "@clawtrate/core";
import { useContext, useId, useState, type ReactNode } from "react";
import { runsComputer } from "../access.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { WarningIcon } from "../cards/parts.tsx";
import { movesHere } from "../gone-chat.ts";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { OpenUnfinished } from "../settings-close.ts";
import { MACHINES_WORDS } from "./machine-words.ts";
import { joinedTo, MOVE_WORDS as W } from "./move-words.ts";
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

/**
 * On this computer, `here` as Settings › Computers names it, while its engine keeps the link to an
 * engine it joined and says bots can work on another computer. A move that runs, or that stopped
 * part way, shows whatever it says, and so does an open sheet, until the person closes it.
 */
export function MoveBotsRow({ here }: { here: string }) {
  const { connection, engineWork, botsElsewhere } = useClawtrateState();
  const [open, setOpen] = useState(false);
  const move = engineWork?.move;
  const offered = engineWork?.joined && (botsElsewhere || move?.state === "stopped");
  if (!connection.canManage || !(offered || open || move?.state === "moving")) return null;
  const to = joinedTo(here, engineWork?.computer);
  const line =
    move?.state === "moving"
      ? move.waitsForAllow
        ? W.rowWaiting(to)
        : W.rowMoving(move.moved, move.bots.length)
      : move?.state === "stopped"
        ? W.rowStopped
        : W.rowLine(to, here);
  return (
    <>
      <OpenRow title={W.title} line={line} onOpen={() => setOpen(true)} />
      {open && <MoveSheet here={here} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Each bot of a move as it goes: those whose move ended, the one going or that stopped it, the
 * rest.
 */
function MoveList({ move, to }: { move: EngineMove; to: string }) {
  return (
    <ul className="fr-card">
      {move.bots.map((bot, at) => {
        const ended = at < move.moved;
        const now = at === move.moved;
        return (
          <li
            key={bot.id}
            className="fr-row bring-row"
            data-next={ended || now ? undefined : ""}
            data-testid="move-bot"
          >
            <div className="fr-grow">
              <p className="fr-name">{bot.name}</p>
              {bot.removedThere && <p className="fr-line">{W.removedThere(bot.name, to)}</p>}
              {bot.otherJoin && <p className="fr-line">{bot.otherJoin}</p>}
              {bot.closedToAll && <p className="fr-line">{W.closedToAll(bot.name, to)}</p>}
            </div>
            <span className="fr-state">
              {ended ? (
                bot.removedThere || bot.otherJoin ? null : (
                  <>
                    <i className="fr-dot" data-tone="ok" />
                    {W.moved}
                  </>
                )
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

/**
 * The bots ticked as the sheet opens: every bot, or, while a move goes on or stopped part way, only
 * its own, as the choice comes back when one of them can't go.
 */
export const tickedAtFirst = (
  move: EngineMove | undefined,
  bots: readonly { id: string }[],
): Set<string> => new Set((move && move.state !== "moved" ? move.bots : bots).map((bot) => bot.id));

/**
 * Offline, keep the engine's explanation. Return null only when the connected computer
 * shows that the advice to remove this copy no longer applies.
 */
function unfinishedHome(state: ClawtrateState, move: EngineMove) {
  const copy = move.unfinished;
  if (!copy || move.state !== "stopped" || !state.connection.canManage || !state.engineWork?.joined)
    return;
  const home = state.botHomes?.find(
    (each) => !each.current && each.connected && each.gatewayId === copy.engineId,
  );
  if (!home) return;
  const bot = listedBots(home).find((each) => each.id === copy.botId);
  return bot?.arriving && Number.isSafeInteger(copy.createdAt) && bot.createdAt === copy.createdAt
    ? home
    : null;
}

export function MoveSheet({ here, onClose }: { here: string; onClose: () => void }) {
  const bridge = useBridge();
  const openCopy = useContext(OpenUnfinished);
  const state = useClawtrateState();
  const { bots, engineWork, connection, routines } = state;
  const move = engineWork?.move;
  const to = joinedTo(here, engineWork?.computer);
  // The move the sheet shows: one running or stopped as it opens, or the one it started.
  const [following, setFollowing] = useState(move && move.state !== "moved" ? move.id : null);
  const [chosen, setChosen] = useState(() => tickedAtFirst(move, bots));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = move?.id === following ? move : undefined;

  const start = (botIds: string[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const refused = movesHere(connection.gatewayId, botIds);
    bridge
      .invoke({ type: "moveBots", botIds })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setBusy(false);
        if (answer.kind === "refused") refused();
        if (answer.kind === "started") setFollowing(answer.moveId);
        else setError(answer.kind === "refused" ? answer.reason : W.startFailed);
      });
  };
  // One of its bots can't go: the choice again, to take it out.
  const chooseAgain = shown?.cantGo !== undefined;
  const why = error ?? (chooseAgain ? shown.reason : null);
  const errorLine = why && (
    <p className="form-error" role="alert">
      {why}
    </p>
  );

  if (shown?.state === "moved") {
    const n = shown.bots.filter((bot) => !bot.removedThere && !bot.otherJoin).length;
    return (
      <Sheet title={W.title} testId="move-bots" onClose={onClose}>
        {n > 0 && (
          <p className="bring-lede" role="status">
            <strong>{W.landed(n, to)}</strong>
            <br />
            {W.stillWork(n, here, to)}
          </p>
        )}
        <MoveList move={shown} to={to} />
        <div className="bring-foot">
          <span className="fr-sp" />
          <button type="button" className="button" data-variant="primary" onClick={onClose}>
            {W.done}
          </button>
        </div>
      </Sheet>
    );
  }
  if (shown !== undefined && !chooseAgain) {
    const left = shown.bots.slice(shown.moved).map((bot) => bot.id);
    const home = unfinishedHome(state, shown);
    return (
      <Sheet title={W.title} testId="move-bots" onClose={onClose}>
        {shown.waitsForAllow && (
          <p className="bring-lede" role="status">
            {W.waitingAllow(to)}
          </p>
        )}
        <MoveList move={shown} to={to} />
        {shown.state === "stopped" && (
          <p className="form-error move-reason" role="alert">
            {home === null ? W.rowStopped : shown.reason}
          </p>
        )}
        {errorLine}
        <div className="bring-foot">
          {shown.state === "moving" && <p className="fr-line">{W.canClose}</p>}
          <span className="fr-sp" />
          {home && openCopy && (
            <button
              type="button"
              className="button"
              data-testid="open-unfinished"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                const now = bridge.getState();
                const current = now.engineWork?.move;
                if (!current || current.id !== shown.id || !current.unfinished) return;
                if (
                  current.unfinished.botId !== shown.unfinished?.botId ||
                  current.unfinished.createdAt !== shown.unfinished?.createdAt ||
                  current.unfinished.engineId !== home.gatewayId ||
                  unfinishedHome(now, current)?.id !== home.id
                )
                  return;
                openCopy.current?.(home, current.unfinished);
              }}
            >
              {W.openUnfinished}
            </button>
          )}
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
  const filed = routines.routines.some(
    ({ botId, files }) => files?.length && picked.some((bot) => bot.id === botId),
  );
  return (
    <Sheet title={W.title} testId="move-bots" onClose={onClose}>
      <p className="bring-lede">{W.lede(to, here)}</p>
      {bots.length === 0 ? (
        <p className="other-fine bring-fine">{W.noBots(here)}</p>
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
        {W.keepWorking(here, to)} {filed && `${W.filesStay(to)} `}
        {W.allowThere(to)}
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

/** On the engine the bots go to, once a computer has joined it, while it runs bots on one. */
export function AllowMovesRow({ here }: { here: string }) {
  const { connection, workMachines, botsElsewhere } = useClawtrateState();
  const [open, setOpen] = useState(false);
  if (!connection.canManage || !runsComputer(connection)) return null;
  if (!botsElsewhere || !workMachines?.length) return null;
  return (
    <>
      <OpenRow title={W.allowTitle} line={W.allowRow(here)} onOpen={() => setOpen(true)} />
      {open && <AllowSheet here={here} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Each computer that joined, connected as the shell says now: a moving one links only to move. */
export function AllowSheet({ here, onClose }: { here: string; onClose: () => void }) {
  const { workMachines = [] } = useClawtrateState();
  return (
    <Sheet title={W.allowTitle} testId="allow-moves" onClose={onClose}>
      <p className="bring-lede">{W.allowLede(here)}</p>
      <ul className="fr-card">
        {workMachines.map((machine) => (
          <AllowRow key={machine.id} machine={machine} />
        ))}
      </ul>
      <p className="other-fine bring-fine">{W.arrive}</p>
    </Sheet>
  );
}

function AllowRow({ machine }: { machine: WorkMachine }) {
  const bridge = useBridge();
  const [count, setCount] = useState("1");
  // A replacement link can arrive without a disconnected row. Keep the typed
  // number, but retire the previous request even if its answer is still on the way.
  const linkId = machine.moveLink?.id;
  const [previous, setPrevious] = useState(linkId);
  const [attempt, setAttempt] = useState<
    { kind: "waiting" } | { kind: "acknowledged" } | { kind: "failed"; error: string } | null
  >(null);
  if (previous !== linkId) {
    setPrevious(linkId);
    setAttempt(null);
  } else if (attempt && (!machine.connected || machine.twoConnected)) setAttempt(null);
  const busy = attempt?.kind === "waiting";
  const error = attempt?.kind === "failed" ? attempt.error : null;
  const allow = () => {
    const bots = Number(count);
    if (busy) return;
    if (!Number.isSafeInteger(bots) || bots < 1 || bots > MOVE_BOTS_MAX)
      return setAttempt({ kind: "failed", error: W.allowCount });
    const waiting = { kind: "waiting" } as const;
    setAttempt(waiting);
    bridge
      .invoke({
        type: "moveAllow",
        machineId: machine.id,
        bots,
        ...(linkId !== undefined && { linkId }),
      })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setAttempt((current) => {
          if (current !== waiting) return current;
          return answer.kind === "allowed"
            ? { kind: "acknowledged" }
            : { kind: "failed", error: answer.kind === "refused" ? answer.reason : W.allowFailed };
        });
      });
  };
  return (
    <li className="fr-row bring-row move-allow" data-testid="allow-machine">
      <div className="fr-grow">
        <p className="fr-name">{machine.name}</p>
        {machine.twoConnected ? (
          <p className="fr-line">{MACHINES_WORDS.twoConnected(machine.name)}</p>
        ) : (
          machine.connected &&
          !busy &&
          (machine.moveLink?.bots !== undefined ? (
            <p className="fr-line">{W.allowed(machine.moveLink.bots)}</p>
          ) : !machine.moveLink && attempt?.kind === "acknowledged" ? (
            <p className="fr-line">{W.checkMove(machine.name)}</p>
          ) : null)
        )}
      </div>
      {machine.twoConnected ? null : machine.connected ? (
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
