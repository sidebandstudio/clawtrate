// First setup's starter bots (#1879, F-676): ticked beside the first bot, and made one by one on
// its account and model only once it is made whole. Each is made as New bot makes a bot, with its
// job and no first message, so nothing runs until the person opens it.

import {
  STARTER_BOTS,
  type BotCreationState,
  type ClawtrateBridge,
  type GatewayStamp,
  type StarterBot,
  type StarterBotId,
} from "@clawtrate/core";
import type { Ref } from "react";
import { Creature } from "../Avatar.tsx";
import { CheckIcon } from "../icons.tsx";
import { errorText } from "./claude-plan-parts.tsx";

/** One starter's progress once Create is pressed. */
export type StarterRow =
  | { at: "creating" }
  | { at: "added" }
  /**
   * Made, with a later step missing. The gateway keeps its creation for Finish and makes no other
   * bot until it is finished.
   */
  | { at: "unfinished"; botId: string; reason?: string }
  /** Not tried yet: made once the unfinished one before it is finished. */
  | { at: "waiting" }
  | { at: "failed"; reason: string };

export const STARTERS_HEADING = "Add starter bots too";
export const STARTERS_MADE_HEADING = "Starter bots";
export const PICTURE_NOT_DRAWN = "Couldn’t draw its picture.";
export const NOT_CONFIRMED = "The connection changed before the gateway confirmed it.";

/** The first bot and each ticked starter, counted. */
export const createLabel = (ticked: number) =>
  ticked === 0 ? "Create bot" : `Create ${ticked + 1} bots`;

/** The ticked starters with `id` ticked or not, always in the order they are listed. */
export function withStarter(
  ticked: readonly StarterBotId[],
  id: StarterBotId,
  on: boolean,
): StarterBotId[] {
  return STARTER_BOTS.flatMap((starter) =>
    (starter.id === id ? on : ticked.includes(starter.id)) ? [starter.id] : [],
  );
}

/**
 * Offered only where the first bot can be made as it is: with admin access on the gateway the
 * sheet was read on, an account and model ready, and nothing to finish, check or recover first.
 */
export function startersOffered(at: {
  admin: boolean;
  here: boolean;
  ready: boolean;
  account: boolean;
  recovering: boolean;
}): boolean {
  return at.admin && at.here && at.ready && at.account && !at.recovering;
}

/** The account and model the first bot was made and checked with, and where. */
export type StarterUse = {
  account: string;
  provider: string;
  model: string;
  effort: string | null;
  stamp: GatewayStamp;
};

/**
 * Make one starter, as New bot makes a bot: its name, picture and job on `use`. Its creation is
 * let go after, so the next starter can be made, unless it is left to finish. It never throws: a
 * failure is its row.
 */
export async function makeStarter(
  bridge: Pick<ClawtrateBridge, "invoke" | "send">,
  starter: StarterBot,
  use: StarterUse,
  avatar: string | null,
): Promise<StarterRow> {
  let row: StarterRow;
  try {
    const { botId, missing } = await bridge.invoke({
      type: "createBot",
      name: starter.name,
      avatar,
      account: use.account,
      provider: use.provider,
      model: use.model,
      effort: use.effort,
      job: starter.job,
      stamp: use.stamp,
    });
    if (missing.length > 0) return { at: "unfinished", botId };
    row = { at: "added" };
  } catch (error) {
    row = { at: "failed", reason: errorText(error) };
  }
  // A create cut off after the bot was made leaves it to finish: only a plain failure is let go.
  await bridge
    .send({ type: "dismissBotCreation", ...(row.at === "failed" ? { failedOnly: true } : {}) })
    .catch(() => {});
  return row;
}

/**
 * The rows, with a failed starter the core holds as made but unfinished given its Finish: a
 * create cut off after the bot was made rejects, and its record (`creation`) lands after. The
 * record is the starter's by the job its create sent, never by name, which another bot may share.
 */
export function withHeldPartial(
  rows: Partial<Record<StarterBotId, StarterRow>>,
  creation: BotCreationState | null,
): Partial<Record<StarterBotId, StarterRow>> {
  if (creation?.status !== "partial" || !creation.botId) return rows;
  const starter = STARTER_BOTS.find((each) => each.job === creation.job);
  if (!starter || rows[starter.id]?.at !== "failed") return rows;
  return { ...rows, [starter.id]: { at: "unfinished", botId: creation.botId } };
}

/**
 * Try one starter again: Finish one left unfinished, else make it. Its result is reported whatever
 * became of the sheet's gateway meanwhile, so an unfinished one keeps its id.
 */
export async function tryStarterAgain(
  id: StarterBotId,
  before: StarterRow | undefined,
  {
    make,
    finish,
    report,
  }: {
    make: (starter: StarterBot) => Promise<StarterRow>;
    finish: (botId: string) => Promise<StarterRow>;
    report: (id: StarterBotId, row: StarterRow) => void;
  },
): Promise<void> {
  report(id, { at: "creating" });
  report(
    id,
    before?.at === "unfinished"
      ? await finish(before.botId)
      : await make(STARTER_BOTS.find((each) => each.id === id)!),
  );
}

/**
 * The rows, with each ticked starter a sequence cut short left unsettled given to try again, or,
 * while one is unfinished, left waiting for its Finish.
 */
export function settleCutShort(
  ticked: readonly StarterBotId[],
  rows: Partial<Record<StarterBotId, StarterRow>>,
): Partial<Record<StarterBotId, StarterRow>> {
  const held = ticked.some((id) => rows[id]?.at === "unfinished");
  const settled = { ...rows };
  for (const id of ticked) {
    const at = rows[id]?.at;
    if (held && (!at || at === "waiting")) settled[id] = { at: "waiting" };
    else if (!at || at === "creating" || at === "waiting")
      settled[id] = { at: "failed", reason: NOT_CONFIRMED };
  }
  return settled;
}

/** Finish an unfinished starter by its id, as New bot finishes a bot. It never throws. */
export async function finishStarter(
  bridge: Pick<ClawtrateBridge, "invoke" | "send">,
  botId: string,
  stamp: GatewayStamp,
): Promise<StarterRow> {
  try {
    const { missing } = await bridge.invoke({ type: "finishBot", botId, stamp });
    if (missing.length > 0) return { at: "unfinished", botId };
  } catch (error) {
    return { at: "unfinished", botId, reason: errorText(error) };
  }
  await bridge.send({ type: "dismissBotCreation" }).catch(() => {});
  return { at: "added" };
}

/**
 * The first bot, then each starter in order, but only once the first is made whole (`first`
 * gives its id, or null). A failed starter leaves the others to be made; an unfinished one is
 * finished before any other is tried. Stops before the next starter when `goOn` says the sheet
 * has gone. Null when the first bot wasn't made whole.
 */
export async function createFirstAndStarters({
  first,
  starters,
  make,
  report,
  goOn,
}: {
  first: () => Promise<string | null>;
  starters: readonly StarterBotId[];
  make: (starter: StarterBot) => Promise<StarterRow>;
  report: (id: StarterBotId, row: StarterRow) => void;
  goOn: () => boolean;
}): Promise<{ botId: string; allAdded: boolean } | null> {
  const botId = await first();
  if (botId === null) return null;
  let allAdded = true;
  let unfinished = false;
  for (const id of starters) {
    if (!goOn()) return { botId, allAdded: false };
    const starter = STARTER_BOTS.find((each) => each.id === id)!;
    if (unfinished) {
      report(id, { at: "waiting" });
      continue;
    }
    report(id, { at: "creating" });
    const row = await make(starter);
    if (row.at !== "added") allAdded = false;
    if (row.at === "unfinished") unfinished = true;
    // Reported even once the sheet's gateway has gone: an unfinished one keeps its id for Finish.
    report(id, row);
  }
  return { botId, allAdded };
}

/** The group: tickable rows before Create, then each ticked starter's progress. */
export function StarterGroup({
  ticked,
  rows,
  disabled,
  onTick,
  onRetry,
  groupRef,
}: {
  ticked: readonly StarterBotId[];
  /** Null before Create: every starter, to tick. */
  rows: Partial<Record<StarterBotId, StarterRow>> | null;
  disabled: boolean;
  onTick: (id: StarterBotId, on: boolean) => void;
  onRetry: (id: StarterBotId) => void;
  groupRef?: Ref<HTMLDivElement>;
}) {
  const shown = rows ? STARTER_BOTS.filter((starter) => ticked.includes(starter.id)) : STARTER_BOTS;
  // The gateway makes no other bot while one is unfinished.
  const held = shown.some((starter) => rows?.[starter.id]?.at === "unfinished");
  return (
    <div
      className="b-starters"
      role="group"
      aria-labelledby="b-starters-title"
      ref={groupRef}
      data-testid="starters"
    >
      <h3 className="b-group" id="b-starters-title">
        {rows ? STARTERS_MADE_HEADING : STARTERS_HEADING}
      </h3>
      <ul className="b-copy-checks b-starter-list">
        {shown.map((starter) => {
          const row = rows?.[starter.id];
          const text = (
            <>
              <span className="b-starter-pic" aria-hidden="true">
                <Creature choice={starter.picture} />
              </span>
              <span className="b-starter-text">
                {starter.name}
                <span className="b-hint b-copy-line" id={`b-starter-line-${starter.id}`}>
                  {starter.line}
                </span>
              </span>
            </>
          );
          return (
            <li key={starter.id} data-starter={starter.id}>
              {rows ? (
                <div className="b-copy-check b-starter">
                  {text}
                  {row && <StarterState name={starter.name} row={row} />}
                </div>
              ) : (
                <label className="b-delete-check b-copy-check b-starter">
                  <input
                    type="checkbox"
                    checked={ticked.includes(starter.id)}
                    disabled={disabled}
                    aria-describedby={`b-starter-line-${starter.id}`}
                    onChange={(event) => onTick(starter.id, event.target.checked)}
                  />
                  {text}
                </label>
              )}
              {(row?.at === "failed" || row?.at === "unfinished") && (
                <p className="b-starter-failed" role="alert">
                  <span>
                    {row.at === "failed"
                      ? `Couldn’t add ${starter.name}. ${row.reason}`
                      : `${starter.name} was added but not finished.${row.reason ? ` ${row.reason}` : ""}`}
                  </span>
                  {(row.at === "unfinished" || !held) && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      aria-label={
                        row.at === "failed"
                          ? `Try again to add ${starter.name}`
                          : `Finish adding ${starter.name}`
                      }
                      onClick={() => onRetry(starter.id)}
                    >
                      {row.at === "failed" ? "Try again" : "Finish"}
                    </button>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function StarterState({ name, row }: { name: string; row: StarterRow }) {
  if (row.at === "creating")
    return (
      <span className="b-starter-state" role="status" aria-label={`Adding ${name}`}>
        Adding…
      </span>
    );
  if (row.at === "added")
    return (
      <span className="b-starter-state" data-tone="ok" role="status">
        <CheckIcon /> Added
      </span>
    );
  if (row.at === "unfinished")
    return (
      <span className="b-starter-state" role="status">
        Not finished
      </span>
    );
  if (row.at === "waiting")
    return (
      <span className="b-starter-state" role="status">
        Waiting
      </span>
    );
  return (
    <span className="b-starter-state" data-tone="danger">
      Not added
    </span>
  );
}
