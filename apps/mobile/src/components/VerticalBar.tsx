import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { ViewProps } from "react-native";
import type { WindowShape } from "../presentation/panes.ts";
import { barHoldsItems, type BarAction, type BarItem } from "../presentation/vertical-bar.ts";
import type { ChatMenuChoice } from "../presentation/chat-menu.ts";

export type BarProps = ViewProps & {
  items: BarItem[];
  focusItem?: string | undefined;
  onItemPress: (event: { nativeEvent: { id: string; choice?: ChatMenuChoice } }) => void;
};

export type ScrollHeaderGuideProps = ViewProps & {
  bodyID: string;
  onClearanceChange: (event: { nativeEvent: { height: number } }) => void;
};

export const VerticalBarHost = createContext<{
  shape: WindowShape | null;
  insets?: WindowShape["safeArea"];
  BarView: ComponentType<BarProps>;
  ScrollHeaderGuide?: ComponentType<ScrollHeaderGuideProps>;
} | null>(null);

const BarScope = createContext(true);

export function VerticalBarScope({ active, children }: { active: boolean; children: ReactNode }) {
  const parent = useContext(BarScope);
  return <BarScope.Provider value={parent && active}>{children}</BarScope.Provider>;
}

export function useVerticalBar(active = true): boolean {
  const inScope = useContext(BarScope);
  const host = useContext(VerticalBarHost);
  return barHoldsItems(host?.shape ?? null, inScope && active);
}

export function useFoldedVerticalBar(active = true): boolean {
  const shape = useContext(VerticalBarHost)?.shape;
  return useVerticalBar(active && shape?.hasHinge === true && shape.sizeClass === "compact");
}

export function VerticalBar({
  actions,
  focusItem,
}: {
  actions: BarAction[];
  focusItem?: string | undefined;
}) {
  const host = useContext(VerticalBarHost);
  if (!host) return null;
  return (
    <host.BarView
      style={{ position: "absolute", width: 0, height: 0 }}
      pointerEvents="none"
      collapsable={false}
      accessibilityElementsHidden
      focusItem={focusItem}
      items={actions.map((action) => {
        if ("choose" in action) {
          const { choose: _choose, ...item } = action;
          return item;
        }
        const { press: _press, ...item } = action;
        return item;
      })}
      onItemPress={({ nativeEvent }) => {
        const action = actions.find((item) => item.id === nativeEvent.id);
        if (!action) return;
        if ("choose" in action) {
          if (nativeEvent.choice) action.choose(nativeEvent.choice);
        } else if (action.enabled) {
          action.press();
        }
      }}
    />
  );
}
