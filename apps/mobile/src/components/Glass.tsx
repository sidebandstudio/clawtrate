// The system's Liquid Glass behind what floats over a screen's content, from iOS 26, which also
// answers Reduce Transparency and Increase Contrast. Before that, a solid surface.

import { Host, Rectangle } from "@expo/ui/swift-ui";
import { foregroundStyle, glassEffect } from "@expo/ui/swift-ui/modifiers";
import { createContext, useContext } from "react";
import { View } from "react-native";
import { useTheme } from "../theme/index.ts";

/** Whether this iOS draws Liquid Glass. */
export const GlassHost = createContext(false);

const FILL = { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 } as const;

export function Glass({ radius }: { radius: number }) {
  const { c, scheme } = useTheme();
  const glass = useContext(GlassHost);
  if (!glass)
    return (
      <View
        pointerEvents="none"
        style={[FILL, { borderRadius: radius, backgroundColor: c["bg-raised"] }]}
      />
    );
  return (
    <View pointerEvents="none" accessibilityElementsHidden style={FILL}>
      <Host colorScheme={scheme} ignoreSafeArea="all" style={FILL}>
        <Rectangle
          modifiers={[
            foregroundStyle("transparent"),
            glassEffect({
              glass: { variant: "regular" },
              shape: "roundedRectangle",
              cornerRadius: radius,
            }),
          ]}
        />
      </Host>
    </View>
  );
}
