import { USAGE_RANGES, type ClawtrateState, type UsageView } from "@clawtrate/core";
import { Host, Picker, Text as UIText } from "@expo/ui/swift-ui";
import { labelsHidden, pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import { useMemo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { machineName } from "../../../../packages/ui/src/format.ts";
import {
  accountNamer,
  botNamer,
  bucketName,
  chartReading,
  drawnLines,
  FIGURES,
  FIGURE_NAMES,
  GROUPINGS,
  HISTORY_LOADING,
  historyFailed,
  linePath,
  MISSING_WORDS,
  reportWords,
  tonesOf,
  usageReport,
  valueText,
  type Drawn,
  type UsageFigureKind,
} from "../../../../packages/ui/src/settings/usage-chart.ts";
import { NameValueRow } from "../components/NameValueRow.tsx";
import { SettingsDivider, SettingsGroup, SettingsRow } from "../components/SettingsRows.tsx";
import { Button, NATIVE_ACCENT, Txt } from "../components/ui.tsx";
import { useRuntime } from "../runtime.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import type { useUsageHistory } from "./Usage.tsx";

type Read = NonNullable<ReturnType<typeof useUsageHistory>>;

const HEIGHT = 144;
const PAD = 6;
const DASHES = ["1 5", "", "7 5", "2 4", "12 4 2 4", "4 4", "9 3 3 3"];

function Chart({
  lines,
  view,
  figure,
  zone,
}: {
  lines: Drawn[];
  view: UsageView;
  figure: UsageFigureKind;
  zone: string;
}) {
  const { c } = useTheme();
  const [width, setWidth] = useState(0);
  const last = view.known.length - 1;
  const [at, setAt] = useState(last);
  const { top, when, spoken, shown } = chartReading(lines, view, figure, zone);
  const x = (width * at) / last;
  const select = (index: number) => setAt(Math.max(0, Math.min(last, index)));
  const colors = [
    c["text-faint"],
    c.accent,
    c.text,
    c["text-muted"],
    c.accent,
    c.text,
    c["text-muted"],
  ];
  const stroke = ({ tone }: Drawn) => ({
    stroke: colors[tone]!,
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    ...(DASHES[tone] && { strokeDasharray: DASHES[tone] }),
    fill: "none",
  });
  return (
    <>
      <Pressable
        accessible
        testID="usage-chart"
        accessibilityRole="adjustable"
        accessibilityLabel={`${view.every === "hour" ? "Hourly" : "Daily"} ${FIGURE_NAMES[figure]}`}
        accessibilityValue={{ text: spoken(at) }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent }) =>
          select(at + (nativeEvent.actionName === "increment" ? 1 : -1))
        }
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width - 2 * PAD)}
        onPress={({ nativeEvent }) =>
          select(Math.round(((nativeEvent.locationX - PAD) * last) / width))
        }
      >
        <Txt size={S["text-sm"]} color="text-muted">
          {valueText(figure, top)}
        </Txt>
        <View pointerEvents="none" style={{ height: HEIGHT + 2 * PAD }}>
          {width > 0 && (
            <Svg
              width="100%"
              height="100%"
              viewBox={`-${PAD} -${PAD} ${width + 2 * PAD} ${HEIGHT + 2 * PAD}`}
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <Path key={i} d={`M0 ${(i * HEIGHT) / 4}h${width}`} stroke={c["border-strong"]} />
              ))}
              <Path d={`M${x} 0v${HEIGHT}`} stroke={c["text-faint"]} />
              {lines.map((line) => (
                <Path
                  key={line.key}
                  d={linePath(line.values, top, width, HEIGHT).line}
                  {...stroke(line)}
                />
              ))}
              {lines.map((line) => {
                const value = line.values[at]!;
                return value === null ? null : (
                  <Circle
                    key={line.key}
                    cx={x}
                    cy={HEIGHT * (1 - value / top)}
                    r={4}
                    fill={colors[line.tone]!}
                  />
                );
              })}
            </Svg>
          )}
        </View>
        <NameValueRow
          label={bucketName(view.starts[0]!, view.every, zone)}
          labelProps={{ size: S["text-sm"], color: "text-muted" }}
          value={bucketName(view.starts[last]!, view.every, zone)}
        />
      </Pressable>
      <View accessibilityElementsHidden style={{ gap: S["space-2"] }}>
        <Txt weight="medium">{when(at)}</Txt>
        {lines.map((line) => (
          <View
            key={line.key}
            style={{ flexDirection: "row", gap: S["space-2"], alignItems: "center" }}
          >
            <Svg width={36} height={8}>
              <Path d="M2 4H34" {...stroke(line)} />
            </Svg>
            <NameValueRow style={{ flex: 1 }} label={line.name} value={shown(line, at)} />
          </View>
        ))}
      </View>
    </>
  );
}

export function UsageTrend({
  state,
  read,
  now,
  botId,
  onBot,
}: {
  state: Pick<ClawtrateState, "bots" | "accounts" | "connection">;
  read: Read;
  now: number;
  botId: string | null;
  onBot: (id: string, name: string) => void;
}) {
  const { redact } = useRuntime();
  const { scheme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { range, figure, zone, reading, status } = read;
  const grouping = botId === null ? read.grouping : "account";
  const report = useMemo(
    () =>
      reading &&
      usageReport(reading.history, {
        figure,
        grouping,
        accounts: null,
        bot: botId ?? undefined,
      }),
    [reading, figure, grouping, botId],
  );
  const problem =
    status === "error" ? (
      <View accessibilityRole="alert" style={{ gap: S["space-2"] }}>
        <Txt>{historyFailed(redact(machineName(state.connection)))}</Txt>
        <Button label="Try again" testID="usage-history-retry" onPress={read.retry} />
      </View>
    ) : status === "loading" ? (
      <Txt color="text-muted">
        {HISTORY_LOADING}
        {reading && reading.history.range !== range ? ` Showing ${reading.history.range}.` : ""}
      </Txt>
    ) : null;
  if (!reading || !report) return problem;
  const { history, at } = reading;
  const { value, note, foot, cut, nothing } = reportWords(report, history, figure, zone, at, now);
  const account = accountNamer(state.accounts.accounts);
  const bot = botNamer(state.bots);
  const keys = report.lines.map((line) => line.key);
  const lines = drawnLines(
    report.lines,
    (line) => redact(grouping === "account" ? account(line.key, line) : bot(line.key)),
    tonesOf(keys, keys),
  );
  const controls = [
    pickerStyle(stacked(fontScale) ? "menu" : "segmented"),
    labelsHidden(),
    tint(NATIVE_ACCENT),
  ];
  return (
    <>
      <Host matchContents={{ vertical: true }} colorScheme={scheme}>
        <Picker
          testID="usage-range"
          label="Usage range"
          selection={range}
          onSelectionChange={read.setRange}
          modifiers={controls}
        >
          {USAGE_RANGES.map((each) => (
            <UIText key={each} modifiers={[tag(each)]}>
              {each}
            </UIText>
          ))}
        </Picker>
      </Host>
      {problem}
      <SettingsGroup>
        <View style={{ padding: S["space-4"], gap: S["space-2"] }}>
          <Host matchContents={{ vertical: true }} colorScheme={scheme}>
            <Picker
              testID="usage-figure"
              label="Choose a metric to chart"
              selection={figure}
              onSelectionChange={read.setFigure}
              modifiers={[pickerStyle("menu"), labelsHidden(), tint(NATIVE_ACCENT)]}
            >
              {FIGURES.map((each) => (
                <UIText key={each} modifiers={[tag(each)]}>
                  {FIGURE_NAMES[each]}
                </UIText>
              ))}
            </Picker>
          </Host>
          {botId === null && (
            <Host matchContents={{ vertical: true }} colorScheme={scheme}>
              <Picker
                testID="usage-grouping"
                label="Compare usage by"
                selection={grouping}
                onSelectionChange={read.setGrouping}
                modifiers={controls}
              >
                {GROUPINGS.map(([key, name]) => (
                  <UIText key={key} modifiers={[tag(key)]}>
                    {name}
                  </UIText>
                ))}
              </Picker>
            </Host>
          )}
          {nothing ? (
            <>
              <Txt weight="medium">{nothing[0]}</Txt>
              <Txt color="text-muted">{nothing[1]}</Txt>
            </>
          ) : (
            <>
              <Txt testID="usage-history-total" weight="strong" size={22}>
                {valueText(figure, value[figure], true)}
              </Txt>
              {note(figure) && <Txt color="text-muted">{note(figure)}</Txt>}
              <Chart
                key={history.range}
                lines={lines}
                view={report.view}
                figure={figure}
                zone={zone}
              />
            </>
          )}
          {cut && !nothing && <Txt color="text-muted">Partial totals. {cut}</Txt>}
          <Txt size={S["text-sm"]} color="text-muted">
            {[history.range, ...foot].join(" · ")}
          </Txt>
        </View>
      </SettingsGroup>
      {botId === null && report.bots.length > 0 && (
        <SettingsGroup title={`By bot · ${FIGURE_NAMES[figure]}`}>
          {report.bots.map((line, i) => {
            const name = redact(bot(line.key));
            return (
              <View key={line.key}>
                {i > 0 && <SettingsDivider />}
                <SettingsRow
                  testID={`usage-bot-${line.key}`}
                  label={name}
                  value={line.none ? MISSING_WORDS[line.none] : valueText(figure, line.total)}
                  wrapValue
                  onPress={() => onBot(line.key, name)}
                />
              </View>
            );
          })}
        </SettingsGroup>
      )}
    </>
  );
}
