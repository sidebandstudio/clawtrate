import {
  gatewayStamp,
  type Bot,
  type BridgeCommand,
  type ConnectionState,
  type WeekLimit,
  type WeekLimitAsked,
} from "@clawtrate/core";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, TextInput, type TextInputProps, View } from "react-native";
import { ENGINE_AGENT_NAMES } from "../../../../packages/ui/src/bots/words.ts";
import { unmarkedChangeWords } from "../../../../packages/ui/src/others-chat-words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { TURN_LIMIT as T, validMinutes } from "../../../../packages/ui/src/settings/turn-limit.ts";
import { fullCount } from "../../../../packages/ui/src/settings/usage-chart.ts";
import { sameShown } from "../../../../packages/ui/src/stamp.ts";
import {
  askedOf,
  lastWeek,
  lastWeekWords,
  limitEnds,
  limitNow,
  limitReadout,
  limitRow,
  limitSaved,
  notReported,
  pausedNow,
  sameKeptLimit,
  sameLimit,
  TOKENS_REFUSED,
  tokensTyped,
  WEEK_LIMIT_WORDS as W,
  weekEnds,
  weekRow,
} from "../../../../packages/ui/src/usage/week-limit-words.ts";
import { deviceTimeZone } from "../../../../packages/ui/src/usage/words.ts";
import { useEngineUpdate } from "../components/EngineUpdateSheet.tsx";
import { Uncovered, useFormAlert } from "../components/FormWords.tsx";
import { SettingsGroup, settingsColumn } from "../components/SettingsRows.tsx";
import { Button, Choice, fieldStyle, Txt } from "../components/ui.tsx";
import { sharedMachineInside } from "../machine.ts";
import { isNotAvailable } from "../not-available.ts";
import { phoneMachine } from "../presentation/gateway-state.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { safeUsageError } from "../usage-read.ts";

const local = new Intl.NumberFormat();
const numerals = Array.from({ length: 10 }, (_, n) => local.format(n));

function digits(text: string) {
  const plain = Array.from(text, (char) => {
    const n = numerals.indexOf(char);
    if (n >= 0) return String(n);
    if (/[٠-٩۰-۹]/.test(char)) return String(char.charCodeAt(0) & 15);
    return char;
  }).join("");
  if (/^\d+$/.test(plain)) return plain;
  // Accept pasted numbers grouped on this phone, without turning a fraction into a larger limit.
  const number = plain.replace(/\D/g, "");
  return local.format(Number(number)) === text ? number : "";
}

export const minutesText = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

function NumberField(props: TextInputProps) {
  const { c } = useTheme();
  return (
    <TextInput
      keyboardType="number-pad"
      selectTextOnFocus
      style={{ ...fieldStyle(c), minHeight: TOUCH.roundButton }}
      {...props}
    />
  );
}

function LimitButtons({
  kind,
  label,
  busy,
  waiting = false,
  save,
  cancel,
}: {
  kind: "week" | "turn";
  label: string;
  busy: boolean;
  waiting?: boolean;
  save: () => void;
  cancel: () => void;
}) {
  return (
    <>
      <Button
        large
        variant="primary"
        label={label}
        testID={`${kind}-save`}
        busy={busy}
        disabled={busy || waiting}
        onPress={save}
      />
      <Button large label={W.cancel} testID={`${kind}-cancel`} disabled={busy} onPress={cancel} />
    </>
  );
}

const card = { padding: S["space-4"], gap: S["space-3"] };

function useLimitSave<Value>(
  connection: ConnectionState,
  recorded: Value,
  same: (a: Value, b: Value) => boolean = Object.is,
) {
  type Notice = { words: string; after: Value; before?: Value };
  const runtime = useRuntime();
  const { client, send, redact, engineSession } = runtime;
  const machine = sharedMachineInside(runtime) ?? redact(phoneMachine(connection, engineSession));
  const active = useContext(Uncovered);
  const live = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<(Notice & { seen: Value }) | null>(null);
  // The save and its recorded value can reach the screen in either order.
  if (notice && !same(notice.seen, recorded))
    setNotice(same(notice.after, recorded) ? { ...notice, seen: recorded } : null);
  useLayoutEffect(() => {
    live.current = active;
    return () => {
      live.current = false;
    };
  }, [active]);
  const old = `Update Clawtrate on ${machine} to change this limit.`;
  const reason =
    connection.status !== "connected" || connection.gatewayId === null
      ? `Reconnect to ${machine} to change this limit.`
      : connection.onlyReads
        ? redact(unmarkedChangeWords(connection))
        : null;
  const problem = (error: unknown) =>
    isNotAvailable(error) ? old : safeUsageError(error, connection.gatewayUrl, redact, machine);
  useFormAlert(error ?? (busy ? undefined : notice?.words));
  const clear = () => {
    setError(null);
    setNotice(null);
  };
  const save = async (
    command: Extract<BridgeCommand, { type: "setBotWeekLimit" | "setTurnLimit" }>,
    saved: Notice,
    done: () => void,
  ) => {
    const current = () => {
      const next = client.store.get().connection;
      return (
        live.current &&
        next.status === "connected" &&
        next.canManage &&
        !next.onlyReads &&
        (command.type !== "setTurnLimit" || !next.cantSetTurnLimit) &&
        sameShown(connection, next)
      );
    };
    if (!current() || pending.current || reason) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await send(command);
      if (current()) {
        done();
        setNotice({ ...saved, seen: recorded });
      }
    } catch (failure) {
      if (current()) setError(problem(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const feedback = error ? (
    <Txt accessibilityRole="alert" color="danger">
      {error}
    </Txt>
  ) : notice && !busy ? (
    <Txt>{notice.words}</Txt>
  ) : null;
  return { machine, old, reason, busy, save, clear, setError, feedback, problem, active, notice };
}

export function TurnLimit({
  connection,
  minutes,
}: {
  connection: ConnectionState;
  minutes: number | undefined;
}) {
  const { client } = useRuntime();
  const action = useLimitSave(connection, minutes);
  const update = useEngineUpdate(connection);
  const [draft, setDraft] = useState<{ typed: string; seen: number } | null>(null);
  const why =
    action.reason ??
    (minutes === undefined
      ? action.old
      : !connection.canManage || connection.cantSetTurnLimit
        ? T.owner
        : null);
  const cancel = () => {
    setDraft(null);
    action.clear();
  };
  const save = () => {
    if (!draft || why) return;
    const next = Number(digits(draft.typed));
    if (!validMinutes(next)) return action.setError(T.invalid);
    const state = client.store.get();
    const current = state.turnLimitMinutes;
    if (current === undefined) return;
    if (current === next) return cancel();
    if (current !== draft.seen) {
      setDraft({ ...draft, seen: current });
      return action.setError(
        `The time limit changed to ${minutesText(current)}. Save again to replace it.`,
      );
    }
    void action.save(
      { type: "setTurnLimit", minutes: next },
      { words: `Replies stop after ${minutesText(next)}`, after: next },
      () => setDraft(null),
    );
  };
  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        ...settingsColumn,
        paddingVertical: S["space-4"],
        gap: S["space-3"],
      }}
    >
      <SettingsGroup title={action.machine}>
        <View style={card}>
          <Txt weight="medium">{T.title}</Txt>
          {why || minutes === undefined ? (
            <>
              {minutes !== undefined && <Txt>{minutesText(minutes)}</Txt>}
              <Txt color="text-muted">{why}</Txt>
              {why === action.old && update.button}
            </>
          ) : (
            <>
              <NumberField
                testID="turn-minutes"
                accessibilityLabel={`${T.title} minutes`}
                value={draft?.typed ?? String(minutes)}
                editable={!action.busy}
                onChangeText={(typed) => {
                  action.clear();
                  setDraft({ typed, seen: draft?.seen ?? minutes });
                }}
              />
              <Txt color="text-muted">minutes</Txt>
              <Txt color="text-muted">{T.all}</Txt>
              {action.feedback}
              {draft && (
                <LimitButtons
                  kind="turn"
                  label={W.save}
                  busy={action.busy}
                  save={save}
                  cancel={cancel}
                />
              )}
            </>
          )}
        </View>
      </SettingsGroup>
      {minutes !== undefined && (
        <Txt color="text-muted" size={S["text-sm"]}>
          {T.note(action.machine)}
        </Txt>
      )}
      {update.sheet}
    </ScrollView>
  );
}

type Draft = {
  typed: string;
  pause: boolean;
  once: boolean;
  seen: WeekLimit | null;
  /** When the week it was opened in ends; null once the engine has said that week is over. */
  end: number | null;
};

export function WeeklyLimit({
  connection,
  bot,
  agent,
  now,
  refresh,
  online,
}: {
  connection: ConnectionState;
  bot: Bot;
  agent: string;
  now: number;
  refresh: number;
  online: boolean;
}) {
  const { client, send, redact } = useRuntime();
  const action = useLimitSave(connection, bot.weekLimit ?? null, sameKeptLimit);
  const update = useEngineUpdate(connection);
  const name = redact(bot.name);
  const why =
    action.reason ??
    (bot.weekLimit === undefined ? action.old : !connection.canManage ? W.managers : null);
  const scope =
    online && action.active && !why
      ? JSON.stringify([connection.connectedAt, bot.id, bot.usedAt, agent, refresh])
      : null;
  const stamp = gatewayStamp(connection);
  const [read, retry] = useKeyedRead(
    scope,
    () => send({ type: "readBotWeek", botId: bot.id, stamp }),
    client,
  );
  const week = read.status === "ready" ? read.value : null;
  // The engine's clock may still be in the previous week. Ask at most once per tick.
  const checked = useRef<number | null>(null);
  useEffect(() => {
    if (week && now >= week.resetsAt && checked.current !== now) {
      checked.current = now;
      retry();
    }
  }, [now, week, retry]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const expired = (until?: number | null) => week !== null && !!until && until <= week.from;
  const until = action.notice?.after?.until;
  if (expired(until)) action.clear();
  const unsure = week === null && until !== undefined && until <= now;
  if (draft?.once && expired(draft.end)) setDraft({ ...draft, end: null });
  const over = draft?.once === true && draft.end === null;
  useFormAlert(over ? W.weekOver : undefined);
  const [history] = useKeyedRead(
    draft && week?.reports ? scope : null,
    () => send({ type: "readUsageHistory", stamp, range: "30d", timeZone: deviceTimeZone() }),
    client,
  );
  const last = lastWeek(history.status === "ready" ? history.value : null, bot.id, week);
  const was = limitNow(bot, week, now);
  const row = limitRow(name, was, week);
  const reports = week?.reports !== false && was?.held !== false;
  const edit = (change: Partial<Draft>) => {
    action.clear();
    if (draft) setDraft({ ...draft, ...change });
    else if (week)
      setDraft({
        // Without separators: the number pad has none, so one digit more would be refused.
        typed: was ? String(was.tokens) : "",
        pause: was?.pause ?? true,
        once: was?.until !== undefined,
        seen: bot.weekLimit ?? null,
        end: week.resetsAt,
      });
  };
  const cancel = () => {
    setDraft(null);
    action.clear();
  };
  const change = (to: WeekLimitAsked | null, restore = false) => {
    if (why || !week || !online || action.busy) return;
    const state = client.store.get();
    const current = state.bots.find((each) => each.id === bot.id);
    if (
      current?.weekLimit === undefined ||
      current.createdAt !== bot.createdAt ||
      current.botSequence !== bot.botSequence
    )
      return;
    const seen = restore ? action.notice?.after : draft ? draft.seen : bot.weekLimit;
    if (!sameKeptLimit(current.weekLimit, seen ?? null)) {
      if (draft) setDraft({ ...draft, seen: current.weekLimit });
      if (restore) action.clear();
      return action.setError(draft ? `${W.changed} Save again to replace it.` : W.changed);
    }
    if (sameLimit(to, askedOf(was))) return cancel();
    const until = to?.once ? (restore ? action.notice?.before?.until : draft?.end) : undefined;
    if (until === null || expired(until)) {
      if (restore) action.clear();
      return action.setError(W.weekOver);
    }
    const after = to && {
      tokens: to.tokens,
      pause: to.pause,
      held: true,
      ...(until !== undefined && { until }),
    };
    void action.save(
      {
        type: "setBotWeekLimit",
        botId: bot.id,
        ...(bot.createdAt !== undefined && { createdAt: bot.createdAt }),
        limit: to,
        stamp,
        ...(until !== undefined && { until }),
      },
      { words: limitSaved(name, after, week), after, ...(!restore && reports && { before: was }) },
      () => setDraft(null),
    );
  };
  const tokens = draft && tokensTyped(digits(draft.typed));
  const asked = draft && tokens !== null ? { tokens, pause: draft.pause, once: draft.once } : null;
  const preview =
    draft &&
    limitReadout(
      name,
      tokens,
      draft.pause,
      week,
      pausedNow(was, week) && sameLimit(asked, askedOf(was)),
    );
  const remove = (
    <Button
      label={W.remove}
      labelColor="danger"
      testID="week-remove"
      disabled={action.busy || !week}
      onPress={() => change(null)}
    />
  );
  const choice = (
    key: "pause" | "warn" | "every" | "once",
    selected: boolean,
    onPress: () => void,
  ) => (
    <Choice
      label={W[key]}
      selected={selected}
      disabled={action.busy}
      testID={`week-${key}`}
      onPress={onPress}
    />
  );
  const summary = week && reports ? weekRow(week) : null;
  return (
    <>
      <SettingsGroup>
        <View style={card}>
          {bot.weekLimit === undefined ? (
            <Txt weight="medium">{W.weekly}</Txt>
          ) : (
            <>
              <Txt weight="medium">{row.title}</Txt>
              {was ? (
                <>
                  <Txt>{`${fullCount(was.tokens)} tokens ${W.across} · ${was.pause ? W.pause : W.warnOnly}`}</Txt>
                  {was.until !== undefined && (
                    <Txt color="text-muted">{`Ends ${weekEnds(was.until)}.`}</Txt>
                  )}
                </>
              ) : (
                !why && reports && !draft && <Txt color="text-muted">{row.line}</Txt>
              )}
            </>
          )}
          {summary && (
            <>
              <Txt weight="medium">{W.week}</Txt>
              <Txt>{summary.value}</Txt>
              <Txt color="text-muted" size={S["text-sm"]}>
                {summary.line}
              </Txt>
            </>
          )}
          {why ? (
            <>
              <Txt color="text-muted">{why}</Txt>
              {why === action.old && update.button}
            </>
          ) : read.status === "error" ? (
            <>
              <Txt accessibilityRole="alert" color="danger">
                {action.problem(read.error)}
              </Txt>
              {isNotAvailable(read.error) ? (
                update.button
              ) : (
                <Button label="Try again" onPress={retry} testID="week-retry" />
              )}
            </>
          ) : !week ? (
            <Txt color="text-muted">Reading this week…</Txt>
          ) : !reports ? (
            <>
              <Txt color="text-muted">{notReported(ENGINE_AGENT_NAMES[agent] ?? "Its agent")}</Txt>
              {was && remove}
            </>
          ) : (
            !draft && (
              <Button
                label={was ? W.edit : W.set}
                testID="week-limit-open"
                onPress={() => edit({})}
                disabled={action.busy}
              />
            )
          )}
          {(!draft || !reports) && !unsure && action.feedback}
          {action.notice?.before !== undefined && !why && week && reports && (
            <Button
              label="Undo"
              testID="week-undo"
              disabled={action.busy}
              onPress={() => change(askedOf(action.notice?.before ?? null), true)}
            />
          )}
        </View>
      </SettingsGroup>
      {draft && preview && !why && reports && (
        <>
          <SettingsGroup>
            <View style={card}>
              <Txt weight="medium">{W.field}</Txt>
              <NumberField
                autoFocus
                testID="week-tokens"
                accessibilityLabel={W.field}
                value={draft.typed}
                onChangeText={(typed) => edit({ typed })}
                editable={!action.busy}
              />
              {last && <Txt color="text-muted">{lastWeekWords(last)}</Txt>}
              <Txt>
                {preview.says.before}
                {preview.says.tokens && `${preview.says.tokens} ${W.across}.`}
              </Txt>
              {preview.state && (
                <Txt accessibilityLiveRegion="polite" weight={preview.now ? "strong" : "regular"}>
                  {preview.state}
                </Txt>
              )}
            </View>
          </SettingsGroup>
          <SettingsGroup title={W.atLimit}>
            {choice("pause", draft.pause, () => edit({ pause: true }))}
            {choice("warn", !draft.pause, () => edit({ pause: false }))}
          </SettingsGroup>
          <SettingsGroup title={W.duration}>
            {choice("every", !draft.once, () => edit({ once: false }))}
            {choice("once", draft.once && !over, () =>
              edit({ once: true, end: week?.resetsAt ?? draft.end }),
            )}
          </SettingsGroup>
          <Txt color={over ? "danger" : "text-muted"}>
            {over ? W.weekOver : limitEnds(draft.once, was, week)}
          </Txt>
          {action.feedback}
          <LimitButtons
            kind="week"
            waiting={!week || over}
            label={was ? W.save : W.set}
            busy={action.busy}
            save={() => (asked ? change(asked) : action.setError(TOKENS_REFUSED))}
            cancel={cancel}
          />
          {was && remove}
        </>
      )}
      {update.sheet}
    </>
  );
}
