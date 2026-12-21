import {
  dateIn,
  gatewayStamp,
  sameStamp,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type ProviderLimit,
  type ProviderLimits,
  type UsagePeriod,
  type UsageReport,
} from "@clawtrate/core";
import { Gauge, Host, ProgressView } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  gaugeStyle,
  progressViewStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { NameValueRow } from "../components/NameValueRow.tsx";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import {
  barRows,
  barText,
  botBars,
  botUsageError,
  botUsageLoading,
  BREAKDOWN_UNAVAILABLE,
  costHint,
  costValue,
  deviceTimeZone,
  figureAge,
  figureLine,
  full,
  ENGINE_USAGE_COUNTING,
  LIMITS_ERROR,
  LIMITS_LOADING,
  limitsErrorOn,
  limitsNone,
  limitWords,
  noLimitsLine,
  noPlanLimits,
  PERIODS,
  planCard,
  plansOf,
  quietAgents,
  ROUTINES_SHARE,
  silentLimit,
  sourceBars,
  sourcesNote,
  stillCounted,
  TOKEN_PARTS,
  tokensText,
  USAGE_COUNTING,
  USAGE_LOADING,
  usageError,
} from "../../../../packages/ui/src/usage/words.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { useInFront } from "../components/motion.ts";
import { SettingsDivider, SettingsGroup, settingsRowStyle } from "../components/SettingsRows.tsx";
import { Button, Txt } from "../components/ui.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import { NOT_YET } from "../not-available.ts";
import { noLimitsFor } from "../presentation/usage.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import {
  createUsageReader,
  safeUsageError,
  type UsageRead,
  type UsageResult,
} from "../usage-read.ts";

export const USAGE_TITLE = "Usage";
const TOO_OLD = "This gateway doesn't report usage.";
const TRY_AGAIN = "Try again";

function Heading({ children }: { children: string }) {
  return (
    <Txt accessibilityRole="header" weight="strong" size={S["text-lg"]}>
      {children}
    </Txt>
  );
}

function Note({ children, testID }: { children: string; testID?: string }) {
  return (
    <Txt color="text-muted" size={S["text-sm"]} testID={testID}>
      {children}
    </Txt>
  );
}

/** A limit is a capacity, as iOS draws one; a bot's share of the usage is progress along it. */
export function Bar({
  width,
  limit,
  warning,
}: {
  width: number;
  limit?: boolean;
  warning?: boolean;
}) {
  const { c, scheme } = useTheme();
  const modifiers = [tint(warning ? c.warn : c["accent-line"]), accessibilityHidden(true)];
  return (
    <Host matchContents={{ vertical: true }} colorScheme={scheme}>
      {limit ? (
        <Gauge value={width / 100} modifiers={[gaugeStyle("linearCapacity"), ...modifiers]} />
      ) : (
        <ProgressView value={width / 100} modifiers={[progressViewStyle("linear"), ...modifiers]} />
      )}
    </Host>
  );
}

/** Each entry's key: its agent and name, or its place where another entry has both. */
function entryKeys(providers: readonly ProviderLimit[]): string[] {
  const named = providers.map((each) => JSON.stringify([each.provider, each.displayName]));
  return named.map((key, at) => (named.indexOf(key) === named.lastIndexOf(key) ? key : `${at}`));
}

/**
 * On the engine, a plan each, by its one name: its share used, large, when it resets and its bar,
 * or that its service hasn't said; then the programs that never report, and that routines share
 * the plans.
 */
function PlanList({
  limits,
  accounts,
  agents,
  now,
}: {
  limits: ProviderLimits;
  accounts: readonly GatewayAccount[];
  agents: readonly EngineAgent[];
  now: number;
}) {
  const { redact } = useRuntime();
  const plans = plansOf(accounts, limits);
  const never = quietAgents(limits.providers, agents);
  return (
    <>
      {plans.map(({ account, name: given, windows }) => {
        const name = redact(given);
        const card = planCard(name, windows, now);
        return (
          <View
            key={account.id}
            accessible
            accessibilityLabel={card ? card.spoken : `${name}. ${noPlanLimits(account.provider)}`}
            testID={`usage-plan-${account.id}`}
            style={{ gap: S["space-2"], paddingVertical: S["space-2"] }}
          >
            <Note>{name}</Note>
            {card ? (
              <>
                <Txt size={22} weight="strong">{`${card.percent} used`}</Txt>
                {card.line && (
                  <Txt size={S["text-lg"]} color="text-muted">
                    {card.line}
                  </Txt>
                )}
                <Bar width={card.width} limit warning={card.tone === "warn"} />
              </>
            ) : (
              <Txt color="text-muted">{noPlanLimits(account.provider)}</Txt>
            )}
          </View>
        );
      })}
      {plans.length === 0 && never.length === 0 && (
        <Note testID="usage-limits-none">{limitsNone(limits.updatedAt)}</Note>
      )}
      {never.length > 0 && <Note testID="usage-limits-never">{noLimitsLine(never)}</Note>}
      {plans.length > 0 && <Note testID="usage-routines-share">{ROUTINES_SHARE}</Note>}
    </>
  );
}

/** A gateway's limits: a row each window its providers report. */
function LimitList({
  limits,
  clean,
  now,
}: {
  limits: ProviderLimits;
  clean: (text: string) => string;
  now: number;
}) {
  const { providers } = limits;
  const keys = entryKeys(providers);
  const windows = providers.flatMap((provider, at) =>
    provider.windows.map((window, index) => ({
      id: `${keys[at]}:${index}`,
      ...limitWords(
        clean(provider.displayName),
        { ...window, label: clean(window.label) },
        limits.updatedAt,
        now,
      ),
    })),
  );
  // Those that report none, and say no reason, in one line.
  const silent = providers
    .filter((provider) => provider.windows.length === 0 && provider.error === null)
    .map((provider) => clean(provider.displayName));
  return (
    <>
      {windows.length === 0 && silent.length === 0 && (
        <Note testID="usage-limits-none">{limitsNone(limits.updatedAt)}</Note>
      )}
      {windows.map((window) => (
        <View
          key={window.id}
          accessible
          accessibilityLabel={`${window.spoken}${window.reset ? `, ${window.reset}` : ""}.`}
          style={{ gap: S["space-2"], paddingVertical: S["space-2"] }}
        >
          <Note>{window.heading}</Note>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "baseline",
              columnGap: S["space-3"],
            }}
          >
            <Txt size={22} weight="strong" style={{ flexShrink: 1 }}>
              {window.share}
            </Txt>
            {window.reset && (
              <Txt size={S["text-lg"]} color="text-muted" style={{ flexShrink: 1 }}>
                {window.reset}
              </Txt>
            )}
          </View>
          <Bar width={window.width} limit warning={window.tone === "warn"} />
        </View>
      ))}
      {silent.length > 0 && (
        <Note testID={windows.length === 0 ? "usage-limits-none" : "usage-limits-silent"}>
          {noLimitsFor(silent, windows.length === 0 ? limits.updatedAt : null)}
        </Note>
      )}
      {providers.map(
        (provider, at) =>
          provider.windows.length === 0 &&
          provider.error !== null && (
            <Note key={keys[at]}>
              {silentLimit(clean(provider.displayName), clean(provider.error))}
            </Note>
          ),
      )}
    </>
  );
}

function ReportNotice({
  result,
  name,
  onRetry,
}: {
  result: UsageResult<UsageReport> | undefined;
  name: string | null;
  onRetry: () => void;
}) {
  if (!result) return <Note>{name === null ? USAGE_LOADING : botUsageLoading(name)}</Note>;
  if (result.status === "unavailable") return <Note>{TOO_OLD}</Note>;
  // The engine keeps no counts: its report is never read.
  if (result.status === "ready" || result.status === "not-yet") return null;
  const message =
    result.status === "busy"
      ? "Clawtrate is reading other usage from the gateway first."
      : name === null
        ? usageError(result.message)
        : `${botUsageError(name)}. ${result.message}`;
  return (
    <View accessibilityRole="alert">
      <Note>{message}</Note>
      <Button variant="quiet" large label={TRY_AGAIN} onPress={onRetry} testID="usage-retry" />
    </View>
  );
}

function BotFigures({ report }: { report: UsageReport }) {
  const { figure, sources } = report;
  const costNote = costHint(figure.cost, figure.asOf, figure.counting);
  const messages = sources ? sourceBars(sources).find((row) => row.id === "bots") : undefined;
  const sourceNote = sources ? sourcesNote(sources, stillCounted(report)).trim() : "";
  return (
    <>
      <SettingsGroup>
        {TOKEN_PARTS.map(([key, label]) => (
          <View key={key}>
            <Fact
              id={key}
              label={label}
              value={
                figure.missingTokens?.includes(key)
                  ? "Unavailable"
                  : `${full(figure.tokens[key])} tokens`
              }
            />
            <SettingsDivider />
          </View>
        ))}
        <Fact id="total" label="Total" value={tokensText(figure)} />
      </SettingsGroup>
      <SettingsGroup>
        <Fact id="cost" label="Cost" value={costValue(figure.cost, figure.counting)} />
        {(figure.cost.status !== "unavailable" || costNote !== null) && (
          <View style={figureNotes}>
            {figure.cost.status !== "unavailable" && (
              <Note testID="usage-as-of">{figureAge(figure)}</Note>
            )}
            {costNote !== null && <Note>{costNote}</Note>}
          </View>
        )}
      </SettingsGroup>
      <SettingsGroup>
        <Fact
          id="source-bots"
          label={messages?.name ?? "Messages from other bots"}
          value={messages ? barText(messages) : "Unavailable"}
        />
        <View style={figureNotes}>
          <Note testID="usage-breakdown">{BREAKDOWN_UNAVAILABLE}</Note>
          {messages && sourceNote && <Note>{sourceNote}</Note>}
        </View>
      </SettingsGroup>
    </>
  );
}

const figureNotes = {
  paddingHorizontal: S["space-4"],
  paddingBottom: S["space-3"],
  gap: S["space-1"],
};

function Fact({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <NameValueRow
      style={settingsRowStyle}
      label={label}
      labelProps={{ weight: "medium" }}
      value={value}
      valueProps={{ testID: `usage-${id}` }}
    />
  );
}

function BotList({
  report,
  nameOf,
  open,
}: {
  report: UsageReport;
  nameOf: (id: string) => string;
  open: (id: string) => void;
}) {
  const { c } = useTheme();
  return (
    <>
      <Heading>By bot</Heading>
      {barRows(botBars(report, nameOf)).map((row) => (
        <Pressable
          key={row.id}
          testID={`usage-bot-${row.id}`}
          accessibilityRole="button"
          accessibilityLabel={`${row.name}, ${barText(row)}.`}
          onPress={() => open(row.id)}
          style={({ pressed }) => ({
            minHeight: TOUCH.taskRow,
            padding: S["space-3"],
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-2"],
            borderRadius: S["radius-md"],
            backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
          })}
        >
          <View style={{ flex: 1, gap: S["space-1"] }}>
            <Txt weight="medium">{row.name}</Txt>
            <Note>{barText(row)}</Note>
            {row.width !== null && <Bar width={row.width} />}
          </View>
        </Pressable>
      ))}
    </>
  );
}

export type UsageSnapshot = { key: string; read: UsageRead | null };

export function Usage({
  state,
  now,
  botId,
  botName,
  period,
  onPeriod,
  onBot,
  preview,
}: {
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | "engineAgents" | "accounts">;
  now: number;
  botId: string | null;
  botName?: string | undefined;
  period: UsagePeriod;
  onPeriod: (period: UsagePeriod) => void;
  onBot: (id: string, name: string, overview: UsageSnapshot) => void;
  preview?: UsageSnapshot;
}) {
  const { c } = useTheme();
  const { client, send, redact, redactExcerpt, engine } = useRuntime();
  const { connection } = state;
  // On the engine, its machine's name, said where the gateway was.
  const on = engineMachine(connection);
  const opened = useOpenedOn(connection);
  const foreground = useInFront(preview === undefined);
  const { target, gatewayId, connectedAt, gatewayUrl, status } = connection;
  const [attempt, setAttempt] = useState({ id: 0, limits: 0, pull: false });
  const [readUsage] = useState(createUsageReader);
  const selectedPeriod = useRef<ComponentRef<typeof Pressable>>(null);
  const fromBot = useRef(false);
  useLayoutEffect(() => {
    if (preview) return;
    if (fromBot.current && botId === null && selectedPeriod.current)
      AccessibilityInfo.sendAccessibilityEvent(selectedPeriod.current, "focus");
    fromBot.current = botId !== null;
  }, [botId, preview]);
  const limitsKey = JSON.stringify([target, gatewayId, connectedAt, attempt.limits]);
  const timeZone = deviceTimeZone();
  const reportKey = JSON.stringify([
    target,
    gatewayId,
    connectedAt,
    status,
    botId,
    period,
    dateIn(now, timeZone),
    timeZone,
    botId === null ? state.bots.map((bot) => bot.id).sort() : null,
  ]);
  const key = `${reportKey}:${attempt.id}`;
  const [answer, setAnswer] = useState<{ key: string; read: UsageRead | null }>({
    key,
    read: null,
  });
  // Returning to the same selection is a new visit, even if its last read was interrupted.
  if (answer.key !== key) setAnswer({ key, read: null });
  const sameGateway = sameStamp(opened, gatewayStamp(connection));
  const answered = answer.key === key && answer.read !== null;
  const mayRead = sameGateway && foreground && status === "connected";

  useLayoutEffect(() => {
    if (!mayRead || answered) return;
    let live = true;
    const current = () => {
      const now = client.store.get().connection;
      return (
        live &&
        AppState.currentState === "active" &&
        now.status === "connected" &&
        now.connectedAt === connectedAt &&
        sameStamp(opened, gatewayStamp(now))
      );
    };
    void readUsage(
      send,
      { stamp: opened, botId, period, timeZone, ...(engine && { counts: false }) },
      current,
      (error) => safeUsageError(error, gatewayUrl, redact, on),
      limitsKey,
    ).then((read) => {
      if (read && current()) setAnswer({ key, read });
    });
    return () => {
      live = false;
    };
  }, [
    answered,
    botId,
    client,
    connectedAt,
    engine,
    gatewayUrl,
    key,
    on,
    limitsKey,
    mayRead,
    opened,
    period,
    readUsage,
    redact,
    send,
    timeZone,
  ]);

  const fresh = preview
    ? preview.key === reportKey
      ? preview.read
      : null
    : sameGateway && status === "connected" && answered
      ? answer.read
      : null;
  const report = fresh?.report.status === "ready" ? fresh.report.value : null;
  const differentGateway = opened.target !== target || (gatewayId !== null && !sameGateway);
  const discoveryFinished =
    state.discovery.status === "ready" || state.discovery.status === "error";
  const problem = differentGateway
    ? `The connection to ${on ?? "the gateway"} changed.`
    : !sameGateway && status === "connected" && discoveryFinished
      ? on === undefined
        ? "Usage is unavailable until the gateway identifies itself."
        : `Usage shows once ${on} is connected.`
      : status === "error" || status === "disconnected"
        ? `The connection to ${on ?? "the gateway"} closed.`
        : null;
  const retry = (pull = false, refreshLimits = pull && botId === null) =>
    setAttempt((last) => ({
      id: last.id + 1,
      limits: last.limits + (refreshLimits ? 1 : 0),
      pull,
    }));
  const nameOf = (id: string) => redact(state.bots.find((bot) => bot.id === id)?.name ?? id);
  const name = botId === null ? null : (botName ?? botId);
  return (
    <ScrollView
      key={botId === null ? "overview" : `bot:${botId}`}
      testID="usage-screen"
      style={{ flex: 1 }}
      alwaysBounceVertical
      contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
      refreshControl={
        <RefreshControl
          refreshing={attempt.pull && mayRead && !answered}
          onRefresh={() => retry(true)}
          tintColor={c["text-muted"]}
        />
      }
    >
      {botId === null ? (
        <>
          <Heading>Limits</Heading>
          {fresh?.limits?.status === "ready" ? (
            connection.engine ? (
              <PlanList
                limits={fresh.limits.value}
                accounts={state.accounts.accounts}
                agents={state.engineAgents ?? []}
                now={now}
              />
            ) : (
              <LimitList
                limits={fresh.limits.value}
                clean={(text) => safeUsageError(text, gatewayUrl, redactExcerpt, on)}
                now={now}
              />
            )
          ) : fresh?.limits?.status === "unavailable" ? (
            <Note>
              {on === undefined
                ? "This gateway doesn't report provider limits."
                : `No limits reported on ${on}.`}
            </Note>
          ) : fresh?.limits?.status === "not-yet" ? (
            <Note testID="usage-limits-not-yet">{NOT_YET.limits}</Note>
          ) : fresh?.limits?.status === "error" ? (
            <>
              <Note>{`${on === undefined ? LIMITS_ERROR : limitsErrorOn(on)} ${fresh.limits.message}`}</Note>
              <Button
                variant="quiet"
                label={TRY_AGAIN}
                onPress={() => retry(false, true)}
                testID="usage-limits-retry"
              />
            </>
          ) : (
            !problem && <Note>{LIMITS_LOADING}</Note>
          )}
        </>
      ) : (
        name !== null && <Heading>{name}</Heading>
      )}
      {!engine && (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Period"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-1"] }}
        >
          {PERIODS.map(([value, label]) => {
            const selected = value === period;
            return (
              <Pressable
                key={value}
                testID={`usage-period-${value}`}
                accessibilityRole="radio"
                ref={selected ? selectedPeriod : undefined}
                accessibilityState={{ checked: selected }}
                onPress={() => onPeriod(value)}
                style={{
                  minHeight: TOUCH.taskRow,
                  paddingHorizontal: S["space-3"],
                  paddingVertical: S["space-2"],
                  justifyContent: "center",
                  borderRadius: S["radius-md"],
                  backgroundColor: selected ? c["bg-inverse"] : c["bg-bubble"],
                }}
              >
                <Txt
                  weight={selected ? "strong" : "regular"}
                  color={selected ? "text-inverse" : "text"}
                >
                  {label}
                </Txt>
              </Pressable>
            );
          })}
        </View>
      )}
      {problem ? (
        <Note>{problem}</Note>
      ) : (
        !engine && <ReportNotice name={name} result={fresh?.report} onRetry={() => retry()} />
      )}
      {((report && stillCounted(report)) ||
        (fresh?.limits?.status === "ready" && fresh.limits.value.refreshing)) && (
        <Note testID="usage-counting">
          {on === undefined ? USAGE_COUNTING : ENGINE_USAGE_COUNTING}
        </Note>
      )}
      {report &&
        (botId === null ? (
          <>
            <Txt
              testID="usage-all-total"
              weight="medium"
            >{`Every bot: ${figureLine(report.figure)}.`}</Txt>
            <BotList
              report={report}
              nameOf={nameOf}
              open={(id) => onBot(id, nameOf(id), { key: reportKey, read: fresh })}
            />
          </>
        ) : (
          <BotFigures report={report} />
        ))}
    </ScrollView>
  );
}
