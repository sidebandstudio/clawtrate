import {
  gatewayStamp,
  WIDGET_SIZES,
  type ConnectionState,
  type WidgetSummary,
} from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { Alert, ScrollView, useWindowDimensions, View } from "react-native";
import { widgetPreview } from "../host/index.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useInFront } from "./motion.ts";
import { Button, Txt } from "./ui.tsx";

const sizes = {
  small: ["Small", [170, 170]],
  medium: ["Medium", [364, 170]],
  large: ["Large", [364, 382]],
  circular: ["Lock Screen", [76, 76]],
  rectangular: ["Lock Screen", [172, 76]],
  inline: ["Lock Screen", [260, 24]],
} as const;

export function WidgetCard({
  entry,
  connection,
  readOnly,
}: {
  entry: WidgetSummary | undefined;
  connection: ConnectionState;
  readOnly: boolean;
}) {
  if (!widgetPreview || !entry) return null;
  return (
    <Preview
      key={entry.id}
      entry={entry}
      native={widgetPreview}
      connection={connection}
      readOnly={
        readOnly ||
        !connection.canManage ||
        !connection.widgets ||
        (connection.status === "connected" && !connection.canOperate)
      }
    />
  );
}

function Preview({
  entry,
  native,
  connection,
  readOnly,
}: {
  entry: WidgetSummary;
  connection: ConnectionState;
  native: NonNullable<typeof widgetPreview>;
  readOnly: boolean;
}) {
  const { c, scheme } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const { send, redact } = useRuntime();
  const [width, setWidth] = useState(364);
  const [placed, setPlaced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const foreground = useInFront(true);
  const choice = `${connection.gatewayId}/${entry.id}`;
  useEffect(() => {
    if (!foreground) return;
    let live = true;
    void native.placed().then((ids) => {
      if (live) setPlaced(ids.includes(choice));
    });
    return () => {
      live = false;
    };
  }, [native, foreground, choice]);
  const { widget } = entry;
  const name = redact(widget.name);
  const shown = WIDGET_SIZES.filter((size) => widget.moments.some((moment) => moment.sizes[size]));
  const offsets = [0];
  for (const size of shown.slice(0, -1)) {
    offsets.push(offsets.at(-1)! + Math.min(width, sizes[size][1][0]) + S["space-3"]);
  }
  const json = useMemo(
    () => JSON.stringify(widget, (_, value) => (typeof value === "string" ? redact(value) : value)),
    [widget, redact],
  );
  function remove() {
    const stamp = gatewayStamp(connection);
    Alert.alert(
      `Remove ${name}?`,
      "It will no longer be available on your iPhone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => {
            setBusy(true);
            setRefused(null);
            void send({ type: "removeWidget", widgetId: entry.id, stamp })
              .catch((error: unknown) => setRefused(refusalWords(error, redact)))
              .finally(() => setBusy(false));
          },
        },
      ],
      { userInterfaceStyle: scheme },
    );
  }
  return (
    <View
      testID="widget-card"
      style={{
        alignSelf: "stretch",
        marginTop: S["space-2"],
        gap: S["space-2"],
        paddingVertical: 8,
        paddingHorizontal: S["space-3"],
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          flexDirection: stack ? "column" : "row",
          alignItems: stack ? "flex-start" : "center",
          gap: S["space-2"],
        }}
      >
        <Txt weight="medium" style={!stack && { flex: 1 }}>
          {name}
        </Txt>
        {!readOnly && (
          <Button
            small
            label="Remove"
            spoken={`Remove ${name}`}
            testID="widget-remove"
            busy={busy}
            disabled={busy || connection.status !== "connected"}
            onPress={remove}
          />
        )}
      </View>
      <Txt size={S["text-sm"]} color="text-muted" accessibilityRole={refused ? "alert" : undefined}>
        {refused ??
          (placed
            ? "On your iPhone"
            : shown.every((size) => sizes[size][0] === "Lock Screen")
              ? "Touch and hold your Lock Screen, tap Customize, then Lock Screen, and pick Clawtrate"
              : "Touch and hold your Home Screen, tap Edit, then Add Widget, and pick Clawtrate")}
      </Txt>
      <ScrollView
        horizontal
        snapToOffsets={offsets}
        decelerationRate="fast"
        disableIntervalMomentum
        style={{ marginHorizontal: -S["space-3"] }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width - 2 * S["space-3"])}
        contentContainerStyle={{ paddingHorizontal: S["space-3"], gap: S["space-3"] }}
      >
        {shown.map((size) => {
          const [label, points] = sizes[size];
          const scale = Math.min(1, width / points[0]);
          return (
            <View key={size} style={{ gap: S["space-1"], width: points[0] * scale }}>
              <Txt size={S["text-sm"]} color="text-muted">
                {label}
              </Txt>
              <native.Face
                json={json}
                size={size}
                points={points}
                dark={scheme === "dark"}
                style={{ height: points[1] * scale }}
              />
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}
