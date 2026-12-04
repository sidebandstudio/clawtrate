import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { ViewProps } from "react-native";
import type { WindowShape } from "../presentation/panes.ts";
import { barHoldsItems, type BarAction, type BarItem } from "../presentation/vertical-bar.ts";

export type BarProps = ViewProps & {
  items: BarItem[];
  focusItem?: string | undefined;
  onItemPress: (event: { nativeEvent: { id: string } }) => void;
};

export const VerticalBarHost = createContext<{
  shape: WindowShape | null;
  BarView: ComponentType<BarProps>;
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
      items={actions.map(({ press: _press, ...item }) => item)}
      onItemPress={({ nativeEvent }) => {
        const action = actions.find((item) => item.id === nativeEvent.id);
        if (action?.enabled) action.press();
      }}
    />
  );
}
