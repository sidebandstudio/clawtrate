// On the page of a routine held for its bot team's chat (#6496): why it is paused, as the record has
// it, and the one next step that the engine says works now. The engine checks the original team and
// chat each time (`readRoutineTeam`) and decides every press again. Nothing here resumes by itself,
// and an engine that can't check leaves the page as it was before.
import {
  type Bot,
  type ClawtrateState,
  type Routine,
  type RoutineTeamCheck,
  type Task,
} from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useBridge } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { couldnt } from "../task-menu.ts";
import type { RoutineActions, RunNote } from "./Actions.tsx";
import { useKeyedRead } from "./read.ts";
import {
  changeWords,
  datedWhen,
  lostWords,
  RECOVERY,
  stoppedRun,
  teamPlace,
} from "./recovery-words.ts";
import { switchNote } from "./refusals.ts";
import { canManage } from "./runnable.ts";
import { TEAM_HOLD, teamHold } from "./words.ts";

type Checked = Extract<RoutineTeamCheck, { status: "read" }>;

/** What the engine goes by for whether a bot can work, and whether its lead may reach it. */
const reachOf = (bot: Bot) => [
  ...[bot.id, bot.closedTo, bot.worksOn, bot.missingFolder, bot.arriving],
  ...[bot.needsModel, bot.needsSubscription],
];

/**
 * The engine's check of a held routine, read again as its team, its bots, its chat or what this
 * person may do changes, once the time Resume would run it has passed, and after `again`. Meanwhile
 * the last answer stays. `owns`: the section says it and has its buttons, or waits for that answer.
 * `failed`: why the last read got none. With `next`, one that isn't held is checked too, for
 * whether its next run would be; `clear` is the engine's word that it won't.
 */
export function useTeamCheck(
  state: ClawtrateState,
  routine: Routine | null,
  now: number,
  next = false,
) {
  const bridge = useBridge();
  const { gatewayId, target, connectedAt, canOperate } = state.connection;
  const held = routine !== null && (routine.unconfirmedTeam === true || teamHold(routine) !== null);
  const asks = held || (next && routine !== null);
  const chat =
    asks && state.tasksByBot[routine.botId]?.find(({ key }) => key === routine.sharedSessionKey);
  const place = asks ? `${gatewayId}:${target}:${routine.id}:${routine.lastRunAt}` : null;
  const [read, again] = useKeyedRead(
    place &&
      [
        ...[place, connectedAt, routine!.change, !!chat, canOperate, canManage(state.connection)],
        ...(state.botTeams ?? []).map(({ id, revision }) => `${id}:${revision}`),
        JSON.stringify(state.bots.map(reachOf)),
        // The agent, subscription and model its own bot runs on.
        state.accounts.bindings.find(({ botId }) => botId === routine!.botId)?.primary,
      ].join("\n"),
    () => bridge.invoke({ type: "readRoutineTeam", id: routine!.id, ...(!held && { next: true }) }),
  );
  const [last, setLast] = useState<{ place: string; value: RoutineTeamCheck } | null>(null);
  if (place !== null && read.status === "ready" && last?.value !== read.value)
    setLast({ place, value: read.value });
  const answer =
    read.status === "ready"
      ? read.value
      : read.status === "loading" && last?.place === place
        ? last!.value
        : null;
  const check = answer?.status === "read" ? answer : null;
  const passed = check !== null && "at" in check.resume && check.resume.at <= now;
  const readAgain = useRef(again);
  useLayoutEffect(() => {
    readAgain.current = again;
  });
  useEffect(() => {
    if (passed) readAgain.current();
  }, [passed]);
  return {
    ...{ check, again, chat: chat || undefined },
    checking: read.status === "loading",
    failed: read.status === "error" ? read.error : null,
    clear: read.status === "ready" && read.value.status === "not-held",
    owns: held && (check !== null || (read.status === "loading" && answer === null)),
  };
}

/** A refused press whose reason the page already gives says only that nothing changed. */
export function heldNotes(
  routine: Routine,
  check: Checked | null,
  note: string | undefined,
  run: RunNote | undefined,
): { note: string | undefined; run: RunNote | undefined } {
  if (!routine.unconfirmedTeam && teamHold(routine) === null) return { note, run };
  const given = [check?.hold?.reason, routine.lastError].filter((each) => each != null);
  const same = given.some((error) => note === switchNote("resume", { status: "refused", error }));
  const sameRun = run?.status === "failed" && given.includes(run.error);
  if (!same && !sameRun) return { note, run };
  // The check that follows a press can find that it may run after all.
  const still = check !== null && check.hold === null ? undefined : RECOVERY.still;
  return { note: same || note === undefined ? still : note, run: sameRun ? undefined : run };
}

export function TeamRecovery({
  state,
  routine,
  team: { check, chat, again, checking },
  actions,
  now,
  heading,
  onOpenTask,
}: {
  state: ClawtrateState;
  routine: Routine;
  team: { check: Checked | null; chat: Task | undefined; again: () => void; checking: boolean };
  actions: RoutineActions;
  now: number;
  /** Takes the focus once it is held no more. */
  heading: RefObject<HTMLElement | null>;
  onOpenTask: (botId: string, key: string) => void;
}) {
  const bridge = useBridge();
  const [reopening, setReopening] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const pressed = useRef(false);
  // A press's button can go with the answer: the section takes the focus then.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (!section.current?.contains(document.activeElement)) section.current?.focus();
  }, [check]);

  const admin = canManage(state.connection);
  const { connection } = state;
  const nameOf = (botId: string) => state.bots.find(({ id }) => id === botId)?.name ?? "A bot";
  const hold = check?.hold;
  const back = check !== null && hold === null;
  const personal = routine.unconfirmedTeam === true;
  const lost =
    hold?.kind === "team-lost" || (!check && (personal || routine.pausedReason === "team-lost"));
  const removed = check?.changes.some(({ kind }) => kind === "removed") === true;
  const original = check?.chat ?? null;
  const settled = hold?.kind === "team" && original?.settled === true;
  // One whose team is gone stays held with its chat open.
  const reopens = settled && !removed && original.mayReopen && connection.canOperate;
  // The answer's own chat, while it is one this person has here.
  const opens = original !== null && chat?.key === original.key ? original : null;
  const { kind, at } = routine.schedule;
  const over = kind === "at" && at !== null && Date.parse(at) <= now;
  const resumes = back && admin && "at" in check.resume ? check.resume.at : null;
  const runs = back && admin && check.mayRun && routine.cantReword !== true;
  const resuming = routine.id in actions.pending;
  const starting = actions.runs[routine.id]?.status === "starting";

  const confirmation =
    admin && lost && routine.cantReword !== true ? check?.confirmation : undefined;
  const why = confirmation
    ? personal
      ? "Keeping this team leaves the routine paused."
      : RECOVERY.check
    : lost
      ? check
        ? lostWords(hold?.reason)
        : TEAM_HOLD["team-lost"].why
      : back
        ? RECOVERY.changed
        : TEAM_HOLD.team.why;
  const changes = hold?.kind === "team" ? changeWords(check!.changes, nameOf) : [];
  const place = confirmation && chat?.title === confirmation.chat && teamPlace(state, chat);
  const soFar = confirmation
    ? [
        `It posts in ${place || confirmation.chat}, and ${confirmation.lead} leads. The team may have changed since you scheduled it.`,
      ]
    : !check
      ? []
      : back
        ? [
            RECOVERY.usable,
            ...(resumes !== null
              ? [RECOVERY.next(datedWhen(resumes, now, routine))]
              : !admin
                ? [RECOVERY.someone]
                : over
                  ? [RECOVERY.passed]
                  : "refused" in check.resume
                    ? [check.resume.refused]
                    : []),
            ...(runs ? [RECOVERY.once] : []),
          ]
        : lost
          ? []
          : [
              ...(settled ? [RECOVERY.settled] : []),
              ...(settled && !removed && !reopens ? [RECOVERY.cantReopen] : []),
              ...changes,
              ...(changes.length > 0 ? [RECOVERY.untilBack] : settled ? [] : [TEAM_HOLD.team.next]),
            ];

  /** Says how it went, and checks again whatever it came to. */
  const press = async (act: () => Promise<boolean>) => {
    setFailed(null);
    const done = await act();
    if (done) heading.current?.focus();
    else {
      pressed.current = true;
      again();
    }
  };
  const reopen = (key: string) =>
    press(async () => {
      setReopening(true);
      try {
        const stamp = await screenStamp(bridge, shownStamp(connection));
        await bridge.invoke({ type: "restoreTask", key, stamp });
      } catch (failure) {
        setFailed(couldnt(RECOVERY.cantReopenNow, failure));
      } finally {
        setReopening(false);
      }
      return false;
    });
  const button = (label: string, onClick: () => void, primary: boolean, disabled = false) => (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={primary ? "primary" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="r-state r-held r-recovery"
      aria-label={RECOVERY.chatLine}
      aria-busy={check === null}
      data-testid="routine-state"
    >
      <div role="status">
        <p>{["Paused.", !personal && stoppedRun(routine, now), why].filter(Boolean).join(" ")}</p>
        {soFar.length > 0 && <p>{soFar.join(" ")}</p>}
      </div>
      {failed && (
        <p role="alert" data-tone="danger">
          {failed}
        </p>
      )}
      {(confirmation || reopens || opens || resumes !== null || runs) && (
        <div className="r-recovery-actions">
          {/* A retry or reconnect needs fresh proof before another confirmation press. */}
          {confirmation &&
            !checking &&
            button(
              resuming ? (personal ? "Confirming…" : RECOVERY.resuming) : RECOVERY.keep,
              () =>
                void press(() =>
                  actions.setEnabled(routine, !personal, false, undefined, confirmation.proof),
                ),
              true,
              resuming,
            )}
          {reopens &&
            button(
              reopening ? RECOVERY.reopening : RECOVERY.reopen,
              () => void reopen(original.key),
              true,
              reopening,
            )}
          {resumes !== null &&
            button(
              resuming ? RECOVERY.resuming : RECOVERY.resume,
              // Only as it was checked: one changed meanwhile is refused.
              () => void press(() => actions.setEnabled(routine, true, false, routine.change)),
              true,
              resuming,
            )}
          {runs &&
            button(
              starting ? RECOVERY.starting : RECOVERY.run,
              () => void press(async () => (await actions.runNow(routine)) !== null),
              resumes === null,
              starting,
            )}
          {opens &&
            button(
              hold?.kind === "team" ? RECOVERY.review : RECOVERY.open,
              () => onOpenTask(opens.botId, opens.key),
              hold?.kind === "team" && !reopens,
            )}
        </div>
      )}
    </section>
  );
}
