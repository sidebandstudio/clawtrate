import type { AppSummary } from "@clawtrate/core";
import { SymbolView } from "expo-symbols";
import { Pressable, View, type ViewStyle } from "react-native";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";
import { APP_SYMBOLS, appTile } from "../presentation/apps.ts";

/** An app's icon on its colour, as the system draws an app's. */
export function AppTile({ app, size }: { app: Pick<AppSummary, "icon" | "tint">; size: number }) {
  const { fill, symbol } = appTile(app.tint);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 4,
        borderCurve: "continuous",
        backgroundColor: fill,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <SymbolView name={APP_SYMBOLS[app.icon]} tintColor={symbol} size={size / 2} />
    </View>
  );
}

export function AppTag({ id, remove }: { id: string; remove?: () => void }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const app = useClawtrateState().apps?.find((each) => each.id === id);
  const name = app ? redact(app.name) : "Unavailable app";
  const style: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: remove ? "flex-start" : "flex-end",
    backgroundColor: c["bg-bubble"],
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: remove ? 7 : 4,
    marginBottom: remove ? 0 : 4,
  };
  const content = (
    <>
      {app && <AppTile app={app} size={18} />}
      <Txt size={S["text-sm"]} color="text-muted" numberOfLines={1} style={{ flexShrink: 1 }}>
        {name}
      </Txt>
    </>
  );
  return remove ? (
    <Pressable
      testID="composer-app"
      accessibilityRole="button"
      accessibilityLabel={`Remove ${name} from message`}
      hitSlop={6}
      onPress={() => remove()}
      style={style}
    >
      {content}
      <CloseIcon color={c["text-muted"]} size={14} />
    </Pressable>
  ) : (
    <View testID="message-app" accessible accessibilityLabel={`App, ${name}`} style={style}>
      {content}
    </View>
  );
}
