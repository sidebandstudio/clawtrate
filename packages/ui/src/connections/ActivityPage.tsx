// Settings › Connections › Activity: today's attempts on every account, newest first, for all
// bots or one, sending email among them, without anything a bot read or wrote. Each account is
// read as the page opens; one that can't be read is named, and the others show. A bot's try on an
// account that isn't connected is listed too, without what the bot called it. Someone's refused press
// on an email's Send is theirs, never the bot's.

import type { Bot, GoogleAccount, GoogleActivity, GoogleSendActivity } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { clockTime } from "../format.ts";
import { ChevronIcon, PersonIcon } from "../icons.tsx";
import {
  RowState,
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
} from "../settings/parts.tsx";
import { ACCESS_WORDS, attemptWords, startOfDay, todays } from "./words.ts";

type Attempt = GoogleActivity | GoogleSendActivity;
/** One account's read: under way, failed, or its attempts. */
type Read = { status: "reading" } | { status: "failed" } | { status: "read"; rows: Attempt[] };
/** An attempt with the account it was on. */
type Row = Attempt & { accountId: string; address: string };
/** Stands for every account that isn't connected, where an account's id does for one. */
const UNKNOWN = "not-connected";

/** The choice at the page's right: all bots, or one. */
export function ActivityFilter({
  bots,
  value,
  onChange,
}: {
  bots: readonly Bot[];
  value: string | null;
  onChange: (botId: string | null) => void;
}) {
  return (
    <span className="cx-mode">
      <select
        aria-label={ACCESS_WORDS.bot}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{ACCESS_WORDS.allBots}</option>
        {bots.map((bot) => (
          <option key={bot.id} value={bot.id}>
            {bot.name}
          </option>
        ))}
      </select>
      <ChevronIcon />
    </span>
  );
}

export function ActivityPage({
  bots,
  accounts,
  filter,
  shown,
}: {
  bots: readonly Bot[];
  /** Undefined before the engine has said them, as on a reconnect. */
  accounts: readonly GoogleAccount[] | undefined;
  filter: string | null;
  shown: boolean;
}) {
  const bridge = useBridge();
  const { gatewayId, target, hello, unknownAccounts } = useClawtrateState().connection;
  const [reads, setReads] = useState<Readonly<Record<string, Read>>>({});
  const [tries, setTries] = useState(0);
  // Read again only when the accounts listed change, not each time a grant on one does.
  const places = accounts && [
    ...accounts.map(({ id, address }) => ({ id, address })),
    // An engine from before keeps no such tries.
    ...(unknownAccounts ? [{ id: UNKNOWN, address: ACCESS_WORDS.notConnected }] : []),
  ];
  const ids = places?.map((each) => each.id).join("\n");
  useEffect(() => {
    if (!shown || ids === undefined) return;
    let current = true;
    const each = ids === "" ? [] : ids.split("\n");
    // A read that failed is under way again; one that worked shows until its new answer comes.
    setReads((was) =>
      Object.fromEntries(
        each.map((id) => [id, was[id]?.status === "read" ? was[id] : { status: "reading" }]),
      ),
    );
    // Today from this device's midnight, never a fixed 24 hours: a clock change makes a day 23 or
    // 25 hours long.
    const since = startOfDay(Date.now());
    const stamp = { gatewayId, target, hello };
    for (const id of each) {
      const connectionId = id === UNKNOWN ? null : id;
      Promise.all([
        bridge.invoke({ type: "readGoogleActivity", connectionId, since, stamp }),
        bridge.invoke({ type: "readGoogleSendActivity", connectionId, since, stamp }),
      ])
        .then(
          ([used, sent]): Read => ({ status: "read", rows: [...used, ...sent] }),
          (): Read => ({ status: "failed" }),
        )
        .then((read) => {
          if (current) setReads((was) => ({ ...was, [id]: read }));
        });
    }
    return () => {
      current = false;
    };
  }, [bridge, shown, ids, gatewayId, target, hello, tries]);

  // Today as it is now on this device: an attempt from before midnight goes as the day turns.
  const now = useMinuteClock();
  const failed = places?.filter((each) => reads[each.id]?.status === "failed") ?? [];
  // Before the accounts are listed nothing can be said yet.
  const reading =
    !places || places.some((each) => (reads[each.id]?.status ?? "reading") === "reading");
  const rows = todays(
    (places ?? []).flatMap((account): Row[] => {
      const read = reads[account.id];
      return read?.status === "read"
        ? read.rows.map((row) => ({ ...row, accountId: account.id, address: account.address }))
        : [];
    }),
    now,
  ).filter((row) => filter === null || row.botId === filter);

  return (
    <SettingsPage>
      <div data-testid="connections-activity">
        <div className="sp-group">
          <p className="cx-intro">{ACCESS_WORDS.ownerOnly}</p>
          {failed.length > 0 && (
            <div className="cx-bar">
              <span className="cx-line" data-testid="activity-failed">
                {ACCESS_WORDS.readFailed(
                  failed.map((each) =>
                    each.id === UNKNOWN ? ACCESS_WORDS.notConnectedIn : each.address,
                  ),
                )}
              </span>
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => setTries((n) => n + 1)}
              >
                {ACCESS_WORDS.tryAgain}
              </button>
            </div>
          )}
        </div>
        <SettingsGroup heading={ACCESS_WORDS.today}>
          {rows.length > 0 ? (
            <ul className="sp-card cx-rows" data-testid="access-today">
              {rows.map((row) => {
                const who = bots.find((each) => each.id === row.botId);
                const named = row.botName !== null && who ? who : null;
                const { title, outcome, advice } = attemptWords(row);
                const pressed = row.ability === "send" && row.pressedBy !== undefined;
                const place = `${row.address} · ${clockTime(row.at)}`;
                return (
                  <li key={`${row.accountId}:${row.id}`}>
                    <SettingsRow
                      icon={
                        pressed ? (
                          <PersonIcon />
                        ) : named ? (
                          <Avatar bot={named} className="cx-avatar" />
                        ) : (
                          <span className="cx-avatar cx-gone" />
                        )
                      }
                      title={title}
                      line={advice ? `${place}. ${advice}` : place}
                    >
                      <RowState tone={outcome.tone}>{outcome.word}</RowState>
                    </SettingsRow>
                  </li>
                );
              })}
            </ul>
          ) : reading ? (
            <p className="cx-line" aria-busy="true">
              {ACCESS_WORDS.loading}
            </p>
          ) : (
            // Nothing today only when every account said so.
            failed.length === 0 && (
              <SettingsCard testId="activity-empty">
                <div className="cx-empty">
                  <h4>{ACCESS_WORDS.noActivity}</h4>
                  <p>{ACCESS_WORDS.noActivityLine}</p>
                </div>
              </SettingsCard>
            )
          )}
        </SettingsGroup>
      </div>
    </SettingsPage>
  );
}
