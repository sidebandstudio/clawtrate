import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { ViewProps } from "react-native";
import type { WindowShape } from "../presentation/panes.ts";
import { useTheme } from "../theme/index.ts";
import { barHoldsItems, type BarAction, type BarItem } from "../presentation/vertical-bar.ts";
import type { ChatMenuChoice } from "../presentation/chat-menu.ts";

export type BarProps = ViewProps & {
  items: BarItem[];
  focusItem?: string | undefined;
  /** The chosen section's colour. */
  tint: string;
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

export const BarSections = createContext<BarAction[]>([]);
const BarScope = createContext(true);
// The bar is one native view: of the screens laid out around it, only one may fill it.
const BarOwner = createContext(true);

export function VerticalBarScope({
  active,
  owns = true,
  children,
}: {
  active: boolean;
  owns?: boolean;
  children: ReactNode;
}) {
  const parent = useContext(BarScope);
  const parentOwns = useContext(BarOwner);
  return (
    <BarScope.Provider value={parent && active}>
      <BarOwner.Provider value={parentOwns && owns}>{children}</BarOwner.Provider>
    </BarScope.Provider>
  );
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
  actions: screenActions,
  focusItem,
}: {
  actions: BarAction[];
  focusItem?: string | undefined;
}) {
  const host = useContext(VerticalBarHost);
  const owns = useContext(BarOwner);
  const { c } = useTheme();
  const actions = [...screenActions, ...useContext(BarSections)];
  if (!host || !owns) return null;
  return (
    <host.BarView
      style={{ position: "absolute", width: 0, height: 0 }}
      pointerEvents="none"
      collapsable={false}
      accessibilityElementsHidden
      focusItem={focusItem}
      tint={c.accent}
      items={actions.map((action) => {
        const { choose: _choose, ...rest } = action;
        if (!("press" in rest)) return rest;
        const { press: _press, ...item } = rest;
        return item;
      })}
      onItemPress={({ nativeEvent }) => {
        const action = actions.find((item) => item.id === nativeEvent.id);
        if (!action) return;
        if (nativeEvent.choice) action.choose?.(nativeEvent.choice);
        else if ("press" in action && action.enabled) {
          action.press();
        }
      }}
    />
  );
}
