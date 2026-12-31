import {
  dateIn,
  gatewayStamp,
  listedBots,
  sameStamp,
  type Bot,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type ProviderLimit,
  type ProviderLimits,
  type UsageGrouping,
  type UsagePeriod,
  type UsageRange,
  type UsageReport,
  type WorkCounts,
} from "@clawtrate/core";
import { Gauge, Host, ProgressView } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  gaugeStyle,
  progressViewStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from "react";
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
  groupRuns,
  planState,
  RUN_GROUPINGS,
  RUNS_DAYS,
  RUNS_HEADING,
  RUNS_LOADING,
  RUNS_NONE,
  RUNS_NOTE,
  runsFailed,
  runsOffline,
  runsTotal,
  type RunGrouping,
  ENGINE_USAGE_COUNTING,
  LIMITS_ERROR,
  LIMITS_LOADING,
  limitsErrorOn,
  limitsNone,
  limitWords,
  noLimitsLine,
  PERIODS,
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
import { engineMachine, machineName } from "../../../../packages/ui/src/format.ts";
import { useInFront } from "../components/motion.ts";
import { WeeklyLimit } from "./Limits.tsx";
import { limitNow, limitRow } from "../../../../packages/ui/src/usage/week-limit-words.ts";
import {
  SettingsDivider,
  SettingsGroup,
  SettingsRow,
  settingsRowStyle,
} from "../components/SettingsRows.tsx";
import { Button, Txt, foldState } from "../components/ui.tsx";
import { ChevronIcon } from "../components/icons.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import { NOT_YET } from "../not-available.ts";
import { noLimitsFor, toldPlans } from "../presentation/usage.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { useUsageRefresh } from "../../../../packages/ui/src/usage/history-refresh.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { isMembers } from "../../../../packages/ui/src/access.ts";
import {
  botNamer,
  FIGURE_NAMES,
  idleBotMissing,
  MISSING_WORDS,
  usageReport,
  valueText,
  type UsageFigureKind,
} from "../../../../packages/ui/src/settings/usage-chart.ts";
import { UsageTrend } from "./UsageTrend.tsx";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import {
  createUsageReader,
  readHistory,
  safeUsageError,
  usageBotKey,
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

/** The gateway's own words for a failure, one step down from the app's sentence. */
function LimitsDetails({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ alignItems: "flex-start", gap: S["space-2"] }}>
      <Button
        testID="usage-limits-details"
        label={open ? "Hide details" : "Details"}
        variant="quiet"
        small
        onPress={() => setOpen(!open)}
        // Its words line up with the sentence above.
        style={{ paddingHorizontal: 0 }}
      />
      {open && <Note testID="usage-limits-message">{text}</Note>}
    </View>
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
 * On the engine, a plan each, by its one name: its share used, large, when it resets, when it was
 * read and its bar; or, plainly and with no figure, why there is none (`planState`). Then the
 * programs that never report, and that routines share the plans.
 */
function PlanList({
  limits,
  accounts,
  agents,
  online,
  machine,
  now,
}: {
  limits: ProviderLimits;
  accounts: readonly GatewayAccount[];
  agents: readonly EngineAgent[];
  online: boolean;
  machine: string;
  now: number;
}) {
  const { redact } = useRuntime();
  const plans = toldPlans(accounts, limits);
  const never = quietAgents(limits.providers, agents);
  // A window without its own time is as of the limits' time, when they have one.
  const read = limits.updatedAt;
  return (
    <>
      {plans.map(({ account, name: given, windows }) => {
        const name = redact(given);
        const plan = planState({
          name,
          provider: account.provider,
          status: account.status,
          refused: account.launcherRefused,
          windows: windows.map((each) =>
            each.readAt === undefined && read !== null ? { ...each, readAt: read } : each,
          ),
          online,
          machine,
          now,
        });
        const shown = plan.kind === "shown" ? plan : null;
        const line = shown && [shown.card.line, shown.read].filter(Boolean).join(" · ");
        return (
          <View
            key={account.id}
            accessible
            accessibilityLabel={
              shown
                ? shown.read
                  ? `${shown.card.spoken} ${shown.read}.`
                  : shown.card.spoken
                : `${name}. ${plan.kind === "shown" ? "" : plan.line}`
            }
            testID={`usage-plan-${account.id}`}
            style={{ gap: S["space-2"], paddingVertical: S["space-2"] }}
          >
            <Note>{name}</Note>
            {shown ? (
              <>
                <Txt size={22} weight="strong">{`${shown.card.percent} used`}</Txt>
                {line && (
                  <Txt size={S["text-lg"]} color="text-muted">
                    {line}
                  </Txt>
                )}
                <Bar width={shown.card.width} limit warning={shown.card.tone === "warn"} />
              </>
            ) : (
              <Txt color="text-muted">{plan.kind === "shown" ? "" : plan.line}</Txt>
            )}
          </View>
        );
      })}
      {plans.length === 0 &&
        never.length === 0 &&
        !limits.providers.some((each) => each.notTold) && (
          <Note testID="usage-limits-none">{limitsNone(limits.updatedAt)}</Note>
        )}
      {never.length > 0 && <Note testID="usage-limits-never">{noLimitsLine(never)}</Note>}
      {plans.length > 0 && <Note testID="usage-routines-share">{ROUTINES_SHARE}</Note>}
    </>
  );
}

/**
 * On the engine, apart from the limits: the runs it started in the last week, from its own record,
 * summed by bot, by routine or by source; never a share of a plan. Read only once the person opens
 * the group, and again on another connection.
 */
function RecordedRuns({
  state,
  machine,
}: {
  state: Pick<ClawtrateState, "connection" | "bots" | "routines">;
  machine: string;
}) {
  const { c } = useTheme();
  const { send, redact } = useRuntime();
  const { connection } = state;
  const [open, setOpen] = useState(false);
  const [by, setBy] = useState<RunGrouping>("bot");
  const key = JSON.stringify([connection.gatewayId, connection.target, connection.connectedAt]);
  const [answer, setAnswer] = useState<{ key: string; counts: WorkCounts | null } | null>(null);
  const online = connection.status === "connected";
  useEffect(() => {
    if (!open || !online) return;
    let live = true;
    send({
      type: "readWorkCounts",
      stamp: gatewayStamp(connection),
      since: Date.now() - RUNS_DAYS * 86_400_000,
    }).then(
      (counts) => live && setAnswer({ key, counts }),
      () => live && setAnswer({ key, counts: null }),
    );
    return () => {
      live = false;
    };
    // The connection is read through `key`: a read goes once for each connection shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, key, open, online]);
  const held = answer?.key === key ? answer : null;
  const bots = new Map(state.bots.map((bot) => [bot.id, bot.name]));
  const routines = new Map(state.routines.routines.map((each) => [each.id, each.name]));
  const counts = held?.counts ?? null;
  const total = counts ? counts.rows.reduce((sum, row) => sum + row.runs, 0) : 0;
  const groups = counts
    ? groupRuns(counts.rows, by, {
        bot: (id) => bots.get(id) ?? null,
        routine: (id) => routines.get(id) ?? null,
      })
    : [];
  // Out of reach, counts read before are not shown as if they were now's.
  const line = !online
    ? runsOffline(machine)
    : counts !== null
      ? total === 0
        ? RUNS_NONE
        : null
      : held === null
        ? RUNS_LOADING
        : runsFailed(machine);
  return (
    <View testID="usage-runs" style={{ gap: S["space-2"] }}>
      <Pressable
        testID="usage-runs-toggle"
        accessibilityRole="button"
        {...foldState(open)}
        accessibilityLabel={
          open && online && total > 0 ? `${RUNS_HEADING}, ${runsTotal(total)}` : RUNS_HEADING
        }
        onPress={() => setOpen((was) => !was)}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-2"],
          borderRadius: S["radius-sm"],
          backgroundColor: pressed ? c["bg-hover"] : "transparent",
        })}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-faint"]} />
        </View>
        <Txt accessibilityRole="header" weight="strong" size={S["text-lg"]}>
          {RUNS_HEADING}
        </Txt>
        {open && online && total > 0 && (
          <Txt size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
            {runsTotal(total)}
          </Txt>
        )}
      </Pressable>
      {open && (
        <>
          {line !== null ? (
            <View accessibilityRole="text" accessibilityLiveRegion="polite">
              <Note testID="usage-runs-line">{line}</Note>
            </View>
          ) : (
            <>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="Group runs by"
                style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-1"] }}
              >
                {RUN_GROUPINGS.map(([value, label]) => (
                  <Pill
                    key={value}
                    testID={`usage-runs-by-${value}`}
                    label={label}
                    selected={value === by}
                    onPress={() => setBy(value)}
                  />
                ))}
              </View>
              <SettingsGroup>
                {groups.map((group, at) => (
                  <View key={group.key}>
                    {at > 0 && <SettingsDivider />}
                    <NameValueRow
                      style={settingsRowStyle}
                      label={redact(group.name)}
                      labelProps={{ weight: "medium" }}
                      value={full(group.runs)}
                      valueProps={{ testID: `usage-run-${group.key}` }}
                    />
                  </View>
                ))}
              </SettingsGroup>
            </>
          )}
          <Note testID="usage-runs-note">{RUNS_NOTE}</Note>
        </>
      )}
    </View>
  );
}

function Pill({
  label,
  selected,
  onPress,
  testID,
  pressable,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
  pressable?: Ref<ComponentRef<typeof Pressable>> | undefined;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      ref={pressable}
      accessibilityState={{ checked: selected }}
      onPress={() => onPress()}
      style={{
        minHeight: TOUCH.taskRow,
        paddingHorizontal: S["space-3"],
        paddingVertical: S["space-2"],
        justifyContent: "center",
        borderRadius: S["radius-md"],
        backgroundColor: selected ? c["bg-inverse"] : c["bg-bubble"],
      }}
    >
      <Txt weight={selected ? "strong" : "regular"} color={selected ? "text-inverse" : "text"}>
        {label}
      </Txt>
    </Pressable>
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

// The engine answers for every bot at once. Settings and its bot page share that one reading.
export function useUsageHistory(
  runtime: Runtime,
  state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot">,
  active: boolean,
) {
  const { connection, bots, tasksByBot } = state;
  const { send, generation } = runtime;
  const online = useInFront(
    active &&
      !!connection.engine &&
      !runtime.sample &&
      !isMembers(connection) &&
      connection.status === "connected",
  );
  const [range, setRange] = useState<UsageRange>("30d");
  const [figure, setFigure] = useState<UsageFigureKind>("total");
  const [grouping, setGrouping] = useState<UsageGrouping>("account");
  const zone = online ? deviceTimeZone() : "";
  const stamp = gatewayStamp(connection);
  const scope = online
    ? JSON.stringify([
        generation,
        stamp,
        connection.connectedAt,
        zone,
        bots.map(usageBotKey).sort(),
      ])
    : null;
  const [answer, retry] = useKeyedRead(
    scope && JSON.stringify([scope, range]),
    async () => {
      const history = await readHistory(send, stamp, range, zone);
      return history && { history, at: Date.now(), scope };
    },
    send,
  );
  type Reading = Extract<typeof answer, { status: "ready" }>["value"];
  const [last, setLast] = useState<Reading>(null);
  const reading =
    answer.status === "ready"
      ? answer.value
      : last?.scope === scope && (answer.status === "loading" || last.history.range === range)
        ? last
        : null;
  useUsageRefresh(
    online ? tasksByBot : null,
    answer.status === "loading" ? null : (reading?.at ?? null),
    retry,
  );
  if (reading !== last) setLast(reading);
  if (!online || (answer.status === "ready" && !reading)) return null;
  return {
    range,
    setRange,
    figure,
    setFigure,
    grouping,
    setGrouping,
    zone,
    reading,
    status: answer.status,
    retry,
  };
}

function ByBot({
  bots,
  report,
  history,
  now,
  open,
}: {
  bots: Bot[];
  report: ReturnType<typeof usageReport> | null;
  history: ReturnType<typeof useUsageHistory>;
  now: number;
  open: (id: string, name: string) => void;
}) {
  const { redact } = useRuntime();
  const nameOf = botNamer(bots);
  const rows = new Map<string, string | undefined>();
  if (report && history?.reading) {
    const { figure, reading } = history;
    for (const line of report.bots) {
      rows.set(line.key, line.none ? MISSING_WORDS[line.none] : valueText(figure, line.total));
    }
    const known = report.view.known.every(Boolean);
    for (const bot of bots) {
      if (bot.weekLimit === undefined || rows.has(bot.id)) continue;
      const missing = idleBotMissing(bot, reading.history, known);
      rows.set(bot.id, missing ? MISSING_WORDS[missing] : valueText(figure, 0));
    }
  } else {
    for (const bot of bots) rows.set(bot.id, undefined);
  }
  if (!rows.size) return null;
  return (
    <SettingsGroup
      title={report && history ? `By bot · ${FIGURE_NAMES[history.figure]}` : "By bot"}
    >
      {[...rows].map(([id, value], index) => {
        const bot = bots.find((each) => each.id === id);
        const name = redact(nameOf(id));
        let detail;
        if (bot?.weekLimit !== undefined) {
          const limit = limitNow(bot, null, now);
          const row = limitRow(name, limit, null);
          detail = limit ? row.line : row.title;
        } else if (bot && !report) detail = "Weekly limit unavailable";
        return (
          <View key={id}>
            {index > 0 && <SettingsDivider />}
            <SettingsRow
              testID={`usage-bot-${id}`}
              label={name}
              {...(value && { value })}
              {...(detail && { line: detail })}
              wrapValue
              onPress={() => open(id, name)}
            />
          </View>
        );
      })}
    </SettingsGroup>
  );
}

export type UsageSnapshot = { key: string; read: UsageRead | null };

export function Usage({
  history,
  state,
  now,
  botId,
  botName,
  period,
  onPeriod,
  onBot,
  preview,
}: {
  history: ReturnType<typeof useUsageHistory>;
  state: Pick<
    ClawtrateState,
    | "connection"
    | "discovery"
    | "bots"
    | "tasksByBot"
    | "engineAgents"
    | "accounts"
    | "routines"
    | "usage"
  >;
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
  // On the engine the state holds the plans' limits as its read answers them, so they show while
  // the read is out: the page slides in with its plans, not "Reading…".
  const limits =
    fresh?.limits ??
    (connection.engine && mayRead && state.usage?.limits.status === "ok"
      ? { status: "ready" as const, value: state.usage.limits }
      : null);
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
  const open = (id: string, name: string) => onBot(id, name, { key: reportKey, read: fresh });
  const reading = mayRead ? history?.reading : null;
  const [sawTrend, setSawTrend] = useState(false);
  if (reading && !sawTrend) setSawTrend(true);
  const figure = history?.figure;
  const grouping = botId === null ? history?.grouping : "account";
  const trend = useMemo(
    () =>
      reading && figure && grouping
        ? usageReport(reading.history, {
            figure,
            grouping,
            accounts: null,
            bot: botId ?? undefined,
          })
        : null,
    [reading, figure, grouping, botId],
  );
  const bots = engine && !differentGateway ? listedBots(state) : [];
  const own = bots.find((bot) => bot.id === botId);
  const name = botId === null ? null : own ? redact(own.name) : (botName ?? botId);
  return (
    <ScrollView
      key={botId === null ? "overview" : `bot:${botId}`}
      testID="usage-screen"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      alwaysBounceVertical
      contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
      refreshControl={
        <RefreshControl
          refreshing={attempt.pull && mayRead && (!answered || history?.status === "loading")}
          onRefresh={() => {
            retry(true);
            history?.retry();
          }}
          tintColor={c["text-muted"]}
        />
      }
    >
      {botId === null ? (
        <>
          <Heading>Limits</Heading>
          {limits?.status === "ready" ? (
            connection.engine ? (
              <PlanList
                limits={limits.value}
                accounts={state.accounts.accounts}
                agents={state.engineAgents ?? []}
                online={status === "connected"}
                machine={machineName(connection)}
                now={now}
              />
            ) : (
              <LimitList
                limits={limits.value}
                clean={(text) => safeUsageError(text, gatewayUrl, redactExcerpt, on)}
                now={now}
              />
            )
          ) : limits?.status === "unavailable" ? (
            <Note>
              {on === undefined
                ? "This gateway doesn't report provider limits."
                : `No limits reported on ${on}.`}
            </Note>
          ) : limits?.status === "not-yet" ? (
            <Note testID="usage-limits-not-yet">{NOT_YET.limits}</Note>
          ) : limits?.status === "error" ? (
            <>
              <Note>{on === undefined ? LIMITS_ERROR : limitsErrorOn(on)}</Note>
              <LimitsDetails text={limits.message} />
              <Button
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
      {history && mayRead && (
        <UsageTrend state={state} read={history} now={now} botId={botId} report={trend} />
      )}
      {engine && botId === null && (
        <ByBot bots={bots} report={trend} history={history} now={now} open={open} />
      )}
      {connection.engine && !preview && botId === null && (
        <RecordedRuns state={state} machine={machineName(connection)} />
      )}
      {mayRead && connection.engine && botId !== null && own && sawTrend && !history && (
        <Note>Usage is no longer available.</Note>
      )}
      {engine &&
        botId !== null &&
        !differentGateway &&
        !preview &&
        (own ? (
          <WeeklyLimit
            key={JSON.stringify([target, gatewayId, own.id, own.createdAt, own.botSequence])}
            bot={own}
            connection={connection}
            now={now}
            online={mayRead}
            refresh={attempt.id}
            agent={
              state.accounts.bindings.find((binding) => binding.botId === botId)?.provider ?? ""
            }
          />
        ) : (
          !history && <Note>This bot is no longer available.</Note>
        ))}
      {!engine && (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Period"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-1"] }}
        >
          {PERIODS.map(([value, label]) => {
            const selected = value === period;
            return (
              <Pill
                key={value}
                testID={`usage-period-${value}`}
                label={label}
                selected={selected}
                pressable={selected ? selectedPeriod : undefined}
                onPress={() => onPeriod(value)}
              />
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
        (limits?.status === "ready" && limits.value.refreshing)) && (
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
            <BotList report={report} nameOf={nameOf} open={(id) => open(id, nameOf(id))} />
          </>
        ) : (
          <BotFigures report={report} />
        ))}
    </ScrollView>
  );
}
