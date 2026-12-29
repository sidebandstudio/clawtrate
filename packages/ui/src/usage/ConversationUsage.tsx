// Budgets and provider limits in the conversation (docs/design/controls.md,
// sections 16 to 18): the grey line at 80 percent of a bot's budget, the note
// above the composer at 100 percent, the note near a provider's reported
// limit. Each is a warning: none says a run or a send was stopped, held or
// refused. A system notification waits for the notifications design.

import {
  BUDGET_WARN_PERCENT,
  LIMIT_NOTE_PERCENT,
  type Bot,
  type LimitWindow,
  type ProviderLimit,
} from "@clawtrate/core";
import { memo, useState } from "react";
import { providerName } from "../bots/runs-on-words.ts";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { shallowEqual, useClawtrateSelector } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { requestUsagePage } from "./navigation.ts";
import { useNow } from "./parts.tsx";
import {
  asOf,
  budgetOf,
  limitNoteWords,
  reachedLine,
  readWhen,
  stillClosed,
  warnedLine,
} from "./words.ts";
import "./usage.css";

/** Between 80 and 100 percent of the bot's budget: one grey line at the end of its open task (F-396). */
export const BudgetLine = memo(function BudgetLine({ bot }: { bot: Bot }) {
  const usage = useClawtrateSelector((state) => state.usage);
  const now = useNow();
  const own = budgetOf(usage, bot.id, now);
  const count = own?.count;
  if (!own || own.percent === null || !count || count.used === null) return null;
  if (own.percent < BUDGET_WARN_PERCENT || own.percent >= 100) return null;
  return (
    <p className="event-line" data-side="center" data-testid="budget-line">
      {warnedLine(bot.name, own.budget, { ...count, used: count.used }, own.percent)}
    </p>
  );
});

const day = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The provider a bot's model names (`provider/model`). */
const providerOf = (bot: Bot) => (bot.model?.includes("/") ? bot.model.split("/")[0]! : null);

/** Notes above the composer: the budget reached, and a provider's reported limit near or reached. */
export const UsageNotes = memo(function UsageNotes({ bot }: { bot: Bot }) {
  const { usage, bindings, accounts } = useClawtrateSelector(
    (state) => ({
      usage: state.usage,
      bindings: state.accounts.bindings,
      accounts: state.accounts.accounts,
    }),
    shallowEqual,
  );
  const limits = usage?.limits;
  const now = useNowUntil(
    limits?.providers.flatMap((each) => each.windows.map((window) => window.resetAt)) ?? [],
  );
  // Each closed note's window and the figure it was closed at.
  const [closed, setClosed] = useState<ReadonlyMap<string, number>>(new Map());
  const own = budgetOf(usage, bot.id, now);
  const binding = bindings.find((each) => each.botId === bot.id);
  const provider = binding?.provider ?? providerOf(bot);
  // On the engine, only the subscription this bot's next message uses. The limits are of those on
  // the engine's computer: a bot on another machine, or with none chosen, uses none of them.
  const uses = bot.worksOn || bot.needsSubscription ? undefined : binding?.account;
  // Every subscription's, so a closed note is still closed after the bot moves away and back.
  const near =
    limits?.status === "ok"
      ? limits.providers.flatMap((each) =>
          each.windows
            .filter(
              (window) =>
                window.usedPercent >= LIMIT_NOTE_PERCENT &&
                (window.resetAt === null || window.resetAt > now),
            )
            .map((window) => ({ provider: each, window })),
        )
      : [];
  // On the engine, one subscription's window: another of the same agent can reset at the same time.
  const windowKey = (each: ProviderLimit, { label, resetAt }: LimitWindow) =>
    JSON.stringify([each.account ?? each.provider, label, resetAt]);
  // Closed until the figure changes, and only for the windows reported now.
  const kept = stillClosed(
    closed,
    new Map(
      near.map(({ provider: each, window }) => [windowKey(each, window), window.usedPercent]),
    ),
  );
  if (kept !== closed) setClosed(kept);
  const notes = near
    .filter(({ provider: each }) =>
      each.account === undefined ? each.provider === provider : each.account === uses,
    )
    .map(({ provider: each, window }) => {
      const key = windowKey(each, window);
      // The window in the app's words ("its weekly limit"), never the gateway's label.
      const account = accounts.find((one) => one.id === each.account);
      // On the engine, this window's own reading; a gateway has one time for all of them.
      const at =
        each.account === undefined
          ? asOf(limits?.updatedAt ?? null)
          : window.readAt === undefined || window.readAtShared
            ? null
            : `as of ${readWhen(window.readAt, now)}`;
      const words = limitNoteWords(
        account ? providerName(account, accounts) : each.displayName,
        window,
        at,
        window.resetAt ? day(window.resetAt) : null,
        account !== undefined,
      );
      return { key, percent: window.usedPercent, words };
    })
    .filter((note) => kept.get(note.key) !== note.percent);
  const reached = own && own.percent !== null && own.percent >= 100;
  if (!reached && notes.length === 0) return null;
  return (
    <div className="c-composer-notes">
      {notes.map((note) => (
        <div
          key={note.key}
          className="c-composer-note"
          data-tone="neutral"
          role="status"
          data-testid="limit-note"
        >
          <p>{note.words}</p>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            onClick={() => setClosed((was) => new Map(was).set(note.key, note.percent))}
          >
            <CloseIcon />
          </button>
        </div>
      ))}
      {reached && (
        <div className="c-composer-note" role="status" data-testid="budget-reached-note">
          <p>{reachedLine(bot.name, own.budget)}</p>
          <button
            type="button"
            className="button"
            data-size="sm"
            data-testid="raise-from-composer"
            onClick={() => requestUsagePage(bot.id, true)}
          >
            Raise budget
          </button>
        </div>
      )}
    </div>
  );
});
