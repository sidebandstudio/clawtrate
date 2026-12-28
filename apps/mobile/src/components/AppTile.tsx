import type { AppSummary } from "@clawtrate/core";
import { SymbolView } from "expo-symbols";
import { View } from "react-native";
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
