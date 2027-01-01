// Settings › Connections › Activity: today's attempts on every account, newest first, for all
// bots or one, sending email among them, without anything a bot read or wrote. Each account is
// read as the page opens and every half minute while it is; one that can't be read is named, and
// what was read of it before still shows. A bot's try on an account that isn't connected is listed
// too, without what the bot called it. Someone's refused press on an email's Send is theirs, never
// the bot's.

import type { Bot, GoogleAccount, GoogleActivity, GoogleSendActivity } from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { Select } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { clockTime } from "../format.ts";
import { PersonIcon } from "../icons.tsx";
import {
  RowState,
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
} from "../settings/parts.tsx";
import { ACCESS_WORDS, attemptWords, startOfDay, todays } from "./words.ts";

type Attempt = GoogleActivity | GoogleSendActivity;
/** What was last read of an account, and of which day, by its start; and whether the last try failed. */
type Read = {
  rows: readonly Attempt[];
  day: number | null;
  failed: boolean;
  bots: ReadonlyMap<string, number | null>;
};
const identitiesOf = (bots: readonly Bot[]) =>
  new Map(bots.map(({ id, createdAt }) => [id, createdAt ?? null]));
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
    <Select
      label={ACCESS_WORDS.bot}
      labelShown={false}
      field={{ className: "cx-pick cx-bot-pick" }}
      whole
      value={value ?? ""}
      choices={[
        { value: "", label: ACCESS_WORDS.allBots },
        ...bots.map(({ id, name }) => ({ value: id, label: name })),
      ]}
      onChoose={(botId) => onChange(botId || null)}
    />
  );
}

/** Try again, which stays until all its answers are in. `onLeft`: it went with the keyboard on it. */
function RetryButton({
  busy,
  onPress,
  onLeft,
}: {
  busy: boolean;
  onPress: () => void;
  onLeft: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && document.activeElement === button) queueMicrotask(onLeft);
    };
  }, [onLeft]);
  return (
    <button
      ref={ref}
      type="button"
      className="button"
      data-size="sm"
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
    >
      {ACCESS_WORDS.tryAgain}
    </button>
  );
}

export function ActivityPage({
  bots,
  accounts,
  filter,
  shown,
  announce,
}: {
  bots: readonly Bot[];
  /** Undefined before the engine has said them, as on a reconnect. */
  accounts: readonly GoogleAccount[] | undefined;
  filter: string | null;
  shown: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const { gatewayId, target, hello, unknownAccounts } = useClawtrateState().connection;
  const [reads, setReads] = useState<Readonly<Record<string, Read>>>({});
  // When all of it was last read, and of which accounts; null once some of it couldn't be.
  const [updated, setUpdated] = useState<{ at: number; ids: string } | null>(null);
  // Try again was pressed and its answers aren't all here; and how many have been.
  const [retrying, setRetrying] = useState(false);
  const [retried, setRetried] = useState(0);
  const look = useRef<(again: boolean) => void>(() => {});
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = useCallback(() => heading.current?.focus(), []);
  // A replacement bot can have the same id. Read again when the bots change, but not
  // when one is renamed, a grant changes or a different filter is chosen.
  const [identities, setIdentities] = useState(() => identitiesOf(bots));
  if (
    identities.size !== bots.length ||
    bots.some(({ id, createdAt }) => identities.get(id) !== (createdAt ?? null))
  )
    setIdentities(identitiesOf(bots));
  const places = accounts && [
    ...accounts.map(({ id, address }) => ({ id, address })),
    // An engine from before keeps no such tries.
    ...(unknownAccounts ? [{ id: UNKNOWN, address: ACCESS_WORDS.notConnected }] : []),
  ];
  const ids = places?.map((each) => each.id).join("\n");
  useEffect(() => {
    if (!shown || !ids) return;
    let current = true;
    const each = ids.split("\n");
    const stamp = { gatewayId, target, hello };
    // One account's attempts, once both answers are in: whether they came.
    const readOne = async (id: string, day: number): Promise<boolean> => {
      const of = { connectionId: id === UNKNOWN ? null : id, since: day, stamp };
      const [used, sent] = await Promise.allSettled([
        bridge.invoke({ type: "readGoogleActivity", ...of }),
        bridge.invoke({ type: "readGoogleSendActivity", ...of }),
      ]);
      const read =
        used.status === "fulfilled" && sent.status === "fulfilled"
          ? [...used.value, ...sent.value]
          : null;
      if (current)
        setReads((was) => ({
          ...was,
          [id]: read
            ? { rows: read, day, failed: false, bots: identities }
            : { ...(was[id] ?? { rows: [], day: null, bots: identities }), failed: true },
        }));
      return read !== null;
    };
    // One pass over the accounts at a time: a tick that comes meanwhile is skipped, and Try again
    // gets a pass of its own after it.
    let busy = false;
    let asked = false;
    look.current = async (again) => {
      asked ||= again;
      if (busy) return;
      busy = true;
      let answers = false;
      let more: boolean;
      do {
        answers ||= asked;
        asked = false;
        // Today from this device's midnight, never a fixed 24 hours: a clock change makes a day 23
        // or 25 hours long.
        const at = Date.now();
        const day = startOfDay(at);
        const read = await Promise.all(each.map((id) => readOne(id, day)));
        if (!current) return;
        setUpdated(read.every(Boolean) ? { at, ids } : null);
        // Read while the day turned, it says nothing of the new one.
        more = asked || startOfDay(Date.now()) !== day;
      } while (more);
      busy = false;
      if (!answers) return;
      setRetrying(false);
      setRetried((n) => n + 1);
    };
    look.current(false);
    return () => {
      current = false;
      look.current = () => {};
      setRetrying(false);
    };
  }, [bridge, shown, ids, identities, gatewayId, target, hello]);

  // Today as it is now on this device: an attempt from before midnight goes as the day turns.
  const now = useMinuteClock();
  useEffect(() => {
    look.current(false);
  }, [now]);
  const today = startOfDay(now);
  const failed = places?.filter((each) => reads[each.id]?.failed) ?? [];
  // Before the accounts are listed nothing can be said yet, nor of a day none was read for.
  const reading =
    !places ||
    places.some(({ id }) => {
      const read = reads[id];
      return !read || (!read.failed && (read.day === null || read.day < today));
    });
  const rows = todays(
    (places ?? []).flatMap((account): Row[] => {
      const read = reads[account.id];
      if (!read) return [];
      // A saved answer can outlive the bot while the new read is pending or has failed.
      return read.rows.map((row) => ({
        ...row,
        botName: read.bots.get(row.botId) === identities.get(row.botId) ? row.botName : null,
        accountId: account.id,
        address: account.address,
      }));
    }),
    now,
  ).filter((row) => filter === null || (row.botId === filter && row.botName !== null));
  const failedLine = ACCESS_WORDS.readFailed(
    failed.map((each) => (each.id === UNKNOWN ? ACCESS_WORDS.notConnectedIn : each.address)),
  );
  // Only while it holds for all that is listed: the same accounts, and none that failed since.
  const updatedLine =
    updated !== null && updated.ids === ids && updated.at >= today && failed.length === 0
      ? ACCESS_WORDS.updatedAt(clockTime(updated.at))
      : null;

  // What Try again came to, said once, as the page has it by then.
  const told = useRef(0);
  useEffect(() => {
    if (told.current === retried) return;
    told.current = retried;
    if (failed.length > 0) announce(failedLine);
    else if (rows.length === 0) announce(ACCESS_WORDS.noActivity);
    else if (updatedLine) announce(updatedLine);
  }, [retried, failed.length, failedLine, rows.length, updatedLine, announce]);

  return (
    <SettingsPage>
      <div data-testid="connections-activity">
        <div className="sp-group">
          <p className="cx-intro">{ACCESS_WORDS.ownerOnly}</p>
          {(failed.length > 0 || retrying) && (
            <div className="cx-bar">
              <span className="cx-line" data-testid="activity-failed">
                {retrying ? ACCESS_WORDS.loading : failedLine}
              </span>
              <RetryButton
                busy={retrying}
                onLeft={toHeading}
                onPress={() => {
                  setRetrying(true);
                  look.current(true);
                }}
              />
            </div>
          )}
        </div>
        <SettingsGroup
          heading={ACCESS_WORDS.today}
          headingRef={heading}
          action={updatedLine && <span className="cx-updated">{updatedLine}</span>}
        >
          {rows.length > 0 ? (
            <ul className="sp-card cx-rows" data-testid="access-today">
              {rows.map((row) => {
                const who = bots.find((each) => each.id === row.botId);
                const named = row.botName !== null && who ? who : null;
                const { title, outcome, advice } = attemptWords(
                  // As the filter names it, so two bots of one name read apart.
                  named ? { ...row, botName: named.name } : row,
                );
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
