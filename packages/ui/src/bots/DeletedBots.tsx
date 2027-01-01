// The deleted bots: the group at the foot of Settings › General, nothing at all while there are none.
// It lists each that can be put back, with Put back, and, for the owner of an engine more people
// use, the others that someone else deleted. And the notice that tells the owner of those once.
import {
  gatewayStamp,
  type DeletedBot,
  type DeletedBots as Deleted,
  type RemovedBot,
  type RemovedBots,
} from "@clawtrate/core";
import { staysOffLine } from "@clawtrate/engine/delete-words";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import type { RailNotice } from "../RailActions.tsx";
import { focusTitleOnRemoval } from "../Updates.tsx";
import { useWindowInFront } from "../window-front.ts";
import { SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "../settings/parts.tsx";
import { restoreDeletedBot, UNDO_DELETE } from "./delete-words.ts";
import { DELETED_WORDS, deletedLine, deletedNotice } from "./deleted-words.ts";

/** Of those that can't be put back the list keeps the newest; one that can is always there. */
const SHOWN_MAX = 50;
/** One deleted just now is read again after this, once what became of its folder is known. */
const WAIT_MS = 10_000;

/** Read as the engine is reached and whenever its bots change; null before, "failed" for no answer. */
function useBotsRead(type: "listDeletedBots" | "listRemovedBots", offered: boolean) {
  const bridge = useBridge();
  const { connection, bots } = useClawtrateState();
  const { gatewayId, hello, status } = connection;
  const on = offered && connection.engine === true && status === "connected";
  const [read, setRead] = useState<{
    of: string | null;
    bots: Deleted["bots"] | RemovedBots["bots"] | "failed";
  }>();
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    const ask = () =>
      bridge
        .invoke(
          type === "listRemovedBots" ? { type: "listRemovedBots" } : { type: "listDeletedBots" },
        )
        .then(
          (answer) => {
            if (!current) return;
            setRead({ of: gatewayId, bots: answer.bots });
            if (answer.wait) timer = setTimeout(ask, WAIT_MS);
          },
          () => current && setRead({ of: gatewayId, bots: "failed" }),
        );
    void ask();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [bridge, type, on, gatewayId, hello, bots.length]);
  return read !== undefined && read.of === gatewayId ? read.bots : null;
}
const useOthersDeleted = () =>
  useBotsRead("listDeletedBots", true) as Deleted["bots"] | "failed" | null;

/** The whole group. Whoever may delete a bot may put one back. */
export function DeletedBots({
  announce,
  openedAtRef,
}: {
  announce: (text: string) => void;
  /** The row Settings was opened at, until it has been shown. */
  openedAtRef?: RefObject<string | null> | undefined;
}) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const offered = connection.putsBack === true && connection.canManage;
  const others = useOthersDeleted();
  const kept = useBotsRead("listRemovedBots", offered) as RemovedBots["bots"] | "failed" | null;
  const now = useMinuteClock();
  const group = useRef<HTMLDivElement>(null);
  const [going, setGoing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Back already, before the list is read again. */
  const [back, setBack] = useState<readonly RemovedBot[]>([]);
  // The keyboard goes on to the next Put back once the one pressed has gone, else to the page's title.
  useEffect(() => {
    if (back.length > 0) group.current?.querySelector("button")?.focus();
  }, [back]);
  // Settings has put focus on the page's title, as the list wasn't there yet.
  useEffect(() => {
    if (openedAtRef?.current !== "deleted-bots" || group.current === null) return;
    openedAtRef.current = null;
    const at = document.activeElement;
    if (at && at !== document.body && at.id !== "b-section-title") return;
    group.current.scrollIntoView?.({ block: "center" });
    group.current.querySelector("button")?.focus({ preventScroll: true });
  });
  if (others === null || (offered && kept === null)) return null;
  const failed = others === "failed" || (offered && kept === "failed");
  const removed = offered && Array.isArray(kept) ? kept.filter((bot) => !back.includes(bot)) : [];
  const told = failed || !Array.isArray(others) ? [] : others;
  /** What each row says, and the bot its Put back brings. One that someone else deleted is in both. */
  const rows: (Omit<DeletedBot, "id"> & { key: string; held?: RemovedBot })[] = [
    ...told.map((bot) => {
      const held = bot.forGood ? undefined : removed.find(({ botId }) => botId === bot.botId);
      return { ...bot, key: String(bot.id), ...(held && { held }) };
    }),
    ...removed
      .filter(({ botId }) => !told.some((bot) => !bot.forGood && bot.botId === botId))
      .map((held) => ({ name: held.name, at: held.at, key: held.botId, held })),
  ]
    .toSorted((a, b) => b.at - a.at)
    .filter(({ held }, i) => held || i < SHOWN_MAX);
  if (!failed && rows.length === 0) return null;
  const putBack = async (bot: RemovedBot) => {
    if (going !== null) return;
    setGoing(bot.botId);
    setProblem(null);
    const { botId, name } = bot;
    const outcome = await restoreDeletedBot(
      bridge.invoke,
      { botId, name, stamp: gatewayStamp(connection), later: true },
      () => setBack((current) => [...current, bot]),
    );
    setGoing(null);
    if (outcome.kind === "refused") setProblem(outcome.text);
    else announce(outcome.next ?? UNDO_DELETE.back(name));
  };
  return (
    <div className="b-deleted-bots" data-testid="deleted-bots" ref={group}>
      <SettingsPage>
        <SettingsGroup heading={DELETED_WORDS.heading}>
          <SettingsCard>
            {failed ? (
              <SettingsRow title={DELETED_WORDS.readFailed} />
            ) : (
              rows.map(({ key, held, ...bot }) => (
                <SettingsRow
                  key={key}
                  title={deletedLine(bot, now)}
                  line={held ? staysOffLine(held) : bot.folderKept && DELETED_WORDS.folderKept}
                >
                  {held && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      aria-label={`${DELETED_WORDS.putBack} ${held.name}`}
                      aria-disabled={going !== null || undefined}
                      ref={focusTitleOnRemoval}
                      onClick={() => void putBack(held)}
                    >
                      {going === held.botId ? DELETED_WORDS.puttingBack : DELETED_WORDS.putBack}
                    </button>
                  )}
                </SettingsRow>
              ))
            )}
          </SettingsCard>
          {problem !== null && (
            <div className="form-error" role="alert">
              {problem}
            </div>
          )}
        </SettingsGroup>
      </SettingsPage>
    </div>
  );
}

/**
 * Tells the owner once of what others deleted, in one notice, while `free` for one and the window is
 * in front: they count as told from then on.
 */
export function useDeletedNotice(free: boolean, tell: (notice: RailNotice) => void): void {
  const bridge = useBridge();
  const read = useOthersDeleted();
  const front = useWindowInFront();
  const said = useRef(new Set<number>());
  useEffect(() => {
    if (!free || !front || read === null || read === "failed") return;
    const fresh = read.filter(({ id, told }) => !told && !said.current.has(id));
    if (fresh.length === 0) return;
    const ids = fresh.map(({ id }) => id);
    for (const id of ids) said.current.add(id);
    tell({ text: deletedNotice(fresh, Date.now()), tone: "info", stays: true });
    // Not taken, they are told again the next time the app opens.
    bridge.invoke({ type: "deletedBotsSaid", ids }).catch(() => {});
  }, [bridge, free, front, read, tell]);
}
