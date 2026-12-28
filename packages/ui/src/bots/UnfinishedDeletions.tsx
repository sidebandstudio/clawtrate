// The permanent deletions that didn't finish, at the foot of Settings › General for whoever may
// delete a bot, nothing at all while there are none; and the notice that says so as the app opens.
// Delete tries once, with the engine's own checks. Nothing here deletes anything by itself.
import type { UnfinishedDeletion } from "@clawtrate/core";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { machineName } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import type { RailNotice } from "../RailActions.tsx";
import { SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "../settings/parts.tsx";
import { useWindowInFront } from "../window-front.ts";
import { useDeletedNotice } from "./DeletedBots.tsx";
import { Confirm } from "./Dialog.tsx";
import {
  triedLine,
  UNFINISHED_WORDS as W,
  unfinishedLine,
  unfinishedNotice,
} from "./unfinished-words.ts";

const DELETING_MS = 2000;
/** Each reader of the list in this window: a press in one place changes what the others say. */
const readers = new Set<() => Promise<unknown>>();

/** Read as the engine is reached and whenever its bots change; null before, "failed" for no answer. */
function useUnfinished() {
  const bridge = useBridge();
  const { connection, bots } = useClawtrateState();
  const { gatewayId, hello, status } = connection;
  const on = connection.engine === true && status === "connected" && connection.canManage;
  const [read, setRead] = useState<{
    of: string | null;
    left: UnfinishedDeletion[] | "failed";
  }>();
  const asked = useRef(0);
  const ask = useCallback(async () => {
    const mine = ++asked.current;
    const left = await bridge
      .invoke({ type: "listUnfinishedDeletions" })
      .catch(() => "failed" as const);
    if (mine === asked.current) setRead({ of: gatewayId, left });
    return left;
  }, [bridge, gatewayId]);
  useEffect(() => {
    if (!on) return;
    void ask();
    readers.add(ask);
    const turn = asked;
    return () => {
      readers.delete(ask);
      // An answer still on its way is of the engine as it was.
      turn.current++;
    };
  }, [ask, on, hello, bots.length]);
  const left = on && read?.of === gatewayId ? read.left : null;
  // Nothing tells of the end of one that another window's press deletes now.
  const deleting = left !== null && left !== "failed" && left.some((each) => each.deleting);
  useEffect(() => {
    if (!deleting) return;
    const timer = setInterval(() => void ask(), DELETING_MS);
    return () => clearInterval(timer);
  }, [ask, deleting]);
  return { left, ask };
}

/** Another engine has its own, so nothing said or asked about one computer's stays for the next. */
export function UnfinishedDeletions(props: { announce: (text: string) => void }) {
  return <Unfinished key={useClawtrateState().connection.gatewayId} {...props} />;
}

function Unfinished({ announce }: { announce: (text: string) => void }) {
  const { left, ask } = useUnfinished();
  const bridge = useBridge();
  const on = machineName(useClawtrateState().connection);
  const now = useMinuteClock();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null);
  const [asking, setAsking] = useState<{
    of: UnfinishedDeletion;
    what: "delete" | "dismiss";
  } | null>(null);
  const [done, setDone] = useState<{ title: string; line?: string | undefined } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** The keyboard is in here: what it was on can go, and the heading takes it then. */
  const inside = useRef(false);
  useEffect(() => {
    if (!inside.current || asking !== null) return;
    if (document.activeElement === null || document.activeElement === document.body)
      heading.current?.focus();
  }, [left, asking, done]);
  if (left === null || (left.length === 0 && done === null && !inside.current)) return null;
  const act = async (each: UnfinishedDeletion, what: "delete" | "dismiss") => {
    const { id } = each;
    setAsking(null);
    setSaid(null);
    setDone(null);
    setBusy(id);
    let text: string | null = null;
    let gone: typeof done = null;
    try {
      if (what === "dismiss") await bridge.invoke({ type: "dismissDeletion", id });
      else {
        const { filesLeft, folder } = await bridge.invoke({ type: "finishDeletion", id });
        if (filesLeft !== undefined) text = W.still;
        else gone = W.done(each, folder, on);
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      text = W.failed(why);
      // Its row can be gone by now: without a word it would look deleted.
      gone = { title: each.name ?? "The bot", line: why === W.deleting ? W.already : text };
    }
    const after = await ask();
    for (const other of readers) if (other !== ask) void other();
    setBusy(null);
    if (text === null) {
      setDone(gone);
      if (gone) announce(gone.line ? `${gone.title}. ${gone.line}` : gone.title);
    } else if (after !== "failed" && after.some((other) => other.id === id && other.deleting)) {
      // Another window's press was first. Its row says so until that ends.
      announce(W.deleting);
    } else {
      // What a deletion left may go by another id than the bot's.
      setSaid({ id, text });
      const without = after !== "failed" && after.every((other) => other.id !== id);
      if (without) setDone(gone);
      announce((without && gone?.line) || text);
    }
  };
  const question =
    asking && (asking.what === "delete" ? W.sure(asking.of) : W.unsure(asking.of, on));
  return (
    <div
      className="b-deleted-bots"
      data-testid="unfinished-deletions"
      onFocus={() => void (inside.current = true)}
      onBlur={({ relatedTarget }) => void (inside.current = relatedTarget === null)}
    >
      <SettingsPage>
        <SettingsGroup heading={W.heading} headingRef={heading}>
          <SettingsCard>
            {done && <SettingsRow title={done.title} line={done.line} />}
            {left.length === 0 && done === null && <SettingsRow title={W.none} />}
            {left === "failed" ? (
              <SettingsRow title={W.readFailed} />
            ) : (
              left.map((each) => {
                const retries = each.filesLeft !== undefined && each.filesLeft !== "changed";
                const info = (each.path !== undefined || retries) && `unfinished-${each.id}`;
                // The one the keyboard is on keeps it, so none is `disabled`.
                const held = busy !== null || each.deleting === true;
                return (
                  <Fragment key={each.id}>
                    <SettingsRow
                      title={W.title(each)}
                      line={
                        said?.id === each.id
                          ? `${said.text} ${unfinishedLine(each, on)}`
                          : unfinishedLine(each, on)
                      }
                      info={info && <InfoTip id={info} about={W.title(each)} describes={false} />}
                      beside={
                        <span className="b-unfinished-actions">
                          {each.filesLeft !== "changed" && (
                            <button
                              type="button"
                              className="button"
                              data-size="sm"
                              data-tone="danger"
                              aria-disabled={held || undefined}
                              onClick={() =>
                                held
                                  ? undefined
                                  : each.botId === undefined
                                    ? void act(each, "delete")
                                    : setAsking({ of: each, what: "delete" })
                              }
                            >
                              {busy === each.id || each.deleting ? `${W.delete}…` : W.delete}
                            </button>
                          )}
                          <button
                            type="button"
                            className="button"
                            data-size="sm"
                            aria-disabled={held || undefined}
                            onClick={() =>
                              held
                                ? undefined
                                : retries
                                  ? void act(each, "dismiss")
                                  : setAsking({ of: each, what: "dismiss" })
                            }
                          >
                            {W.dismiss}
                          </button>
                        </span>
                      }
                    />
                    {info && (
                      <InfoCard id={info} block>
                        {each.path !== undefined && (
                          <p className="b-unfinished-fact">{`${W.place(each)}: ${each.path}`}</p>
                        )}
                        {each.triedAt !== undefined && (
                          <p className="b-unfinished-fact">
                            {`${W.tried}: ${triedLine(each.triedAt, now)}`}
                          </p>
                        )}
                        {retries && <p className="b-unfinished-fact">{W.again}</p>}
                      </InfoCard>
                    )}
                  </Fragment>
                );
              })
            )}
          </SettingsCard>
        </SettingsGroup>
      </SettingsPage>
      {question && (
        <Confirm
          title={question.title}
          text={question.text}
          action={asking!.what === "delete" ? W.delete : W.dismiss}
          {...(asking!.what === "dismiss" && { plain: true as const })}
          onAction={() => void act(asking!.of, asking!.what)}
          onCancel={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/**
 * Says what the engine had left as the app reached it, once each time the app opens, while `free`
 * for a notice and the window is in front. One that a deletion leaves later is said by its dialog.
 * The notice counts those still left, and goes with the last.
 */
function useUnfinishedNotice(
  free: boolean,
  tell: (notice: RailNotice) => void,
  see: () => void,
  swap: (old: RailNotice, next: RailNotice | null) => void,
): void {
  const { left } = useUnfinished();
  const { gatewayId } = useClawtrateState().connection;
  const front = useWindowInFront();
  const met = useRef(new Map<string | null, UnfinishedDeletion[]>());
  const told = useRef(new Map<string | null, RailNotice | null>());
  useEffect(() => {
    if (left === null || left === "failed") return;
    if (!met.current.has(gatewayId)) met.current.set(gatewayId, left);
    const there = met.current
      .get(gatewayId)!
      .filter(({ id }) => left.some((each) => each.id === id));
    const notice: RailNotice | null =
      there.length === 0
        ? null
        : {
            text: unfinishedNotice(there),
            tone: "info",
            stays: true,
            action: { label: W.see, onSelect: see },
            ...(gatewayId !== null && { on: gatewayId }),
          };
    const old = told.current.get(gatewayId);
    if (old && old.text !== notice?.text) {
      told.current.set(gatewayId, notice);
      return swap(old, notice);
    }
    if (!free || !front || told.current.has(gatewayId) || notice === null) return;
    told.current.set(gatewayId, notice);
    tell(notice);
  }, [free, front, gatewayId, left, see, swap, tell]);
}

/** What the app says of deletions as it opens, one notice after the other: they share one place. */
export function useDeletionNotices(
  free: boolean,
  tell: (notice: RailNotice) => void,
  see: () => void,
  swap: (old: RailNotice, next: RailNotice | null) => void,
): void {
  const deletedWaits = useDeletedNotice(free, tell);
  useUnfinishedNotice(free && !deletedWaits, tell, see, swap);
}
