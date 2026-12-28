// The bots others deleted, for the owner of an engine more people use: the group at the foot of
// Settings › People, or of Connections where there is no People, nothing at all while there are
// none, and the notice that tells each once.
import type { DeletedBots as Deleted } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import type { RailNotice } from "../RailActions.tsx";
import { useWindowInFront } from "../window-front.ts";
import { SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "../settings/parts.tsx";
import { DELETED_WORDS, deletedLine, deletedNotice, deletedPlace } from "./deleted-words.ts";

/** The list keeps the newest; the engine may still have older ones the owner wasn't told of. */
const SHOWN_MAX = 50;
/** One deleted just now is read again after this, once what became of its folder is known. */
const WAIT_MS = 10_000;

/** Read as the engine is reached and whenever its bots change; null before, "failed" for no answer. */
function useDeletedBots(): Deleted["bots"] | "failed" | null {
  const bridge = useBridge();
  const { connection, bots } = useClawtrateState();
  const { gatewayId, hello, status } = connection;
  const on = connection.engine === true && status === "connected";
  const [read, setRead] = useState<{ of: string | null; bots: Deleted["bots"] | "failed" }>();
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    const ask = () =>
      bridge.invoke({ type: "listDeletedBots" }).then(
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
  }, [bridge, on, gatewayId, hello, bots.length]);
  return read !== undefined && read.of === gatewayId ? read.bots : null;
}

/** The whole group: it stands wherever this is put, and `deletedPlace` names that. */
export function DeletedBots() {
  const read = useDeletedBots();
  const now = useMinuteClock();
  if (read === null || read.length === 0) return null;
  return (
    <div className="b-deleted-bots" data-testid="deleted-bots">
      <SettingsPage>
        <SettingsGroup heading={DELETED_WORDS.heading}>
          <SettingsCard>
            {read === "failed" ? (
              <SettingsRow title={DELETED_WORDS.readFailed} />
            ) : (
              read
                .slice(0, SHOWN_MAX)
                .map((bot) => (
                  <SettingsRow
                    key={bot.id}
                    title={deletedLine(bot, now)}
                    line={bot.folderKept && DELETED_WORDS.folderKept}
                  />
                ))
            )}
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
    </div>
  );
}

/**
 * Tells the owner once of what others deleted, in one notice, while `free` for one and the window is
 * in front: they count as told from then on. Answers whether there are any still to tell.
 */
export function useDeletedNotice(free: boolean, tell: (notice: RailNotice) => void): boolean {
  const bridge = useBridge();
  const read = useDeletedBots();
  const place = deletedPlace(useClawtrateState().people !== undefined);
  const front = useWindowInFront();
  const said = useRef(new Set<number>());
  const untold = () =>
    read === null || read === "failed"
      ? []
      : read.filter(({ id, told }) => !told && !said.current.has(id));
  useEffect(() => {
    if (!free || !front) return;
    const fresh = untold();
    if (fresh.length === 0) return;
    const ids = fresh.map(({ id }) => id);
    for (const id of ids) said.current.add(id);
    tell({ text: deletedNotice(fresh, Date.now(), place), tone: "info", stays: true });
    // Not taken, they are told again the next time the app opens.
    bridge.invoke({ type: "deletedBotsSaid", ids }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `untold` is of `read`.
  }, [bridge, free, front, place, read, tell]);
  return untold().length > 0;
}
