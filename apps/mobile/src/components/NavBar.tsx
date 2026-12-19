// On iPhone and the folded Duo a pushed page shows the system navigation bar of the screen it is
// on: its title, its own actions on the right, and Back. Under the bar a page leaves out the status
// bar's inset, which the bar keeps clear. A page drawn anywhere else, beside the list on the open
// Duo, keeps its own header.

import type {
  NativeStackHeaderItem,
  NativeStackHeaderItemButton,
  NativeStackNavigationOptions,
} from "@react-navigation/native-stack";
import { createContext, createElement, useContext, useLayoutEffect, useRef } from "react";
import { View } from "react-native";

export type NavBarScreenValue = {
  setOptions: (options: NativeStackNavigationOptions) => void;
  /** A page inside the screen takes the bar's Back while it is open; null gives it back. */
  holdBack: (onBack: (() => void) | null) => void;
  /** Runs `run` each time the screen's push or pop has ended; returns how to stop. */
  onShown?: (run: () => void) => () => void;
};

export const NavBarScreen = createContext<NavBarScreenValue | null>(null);

type NavBarAction = {
  id: string;
  label: string;
  symbol: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
  /** What VoiceOver reads instead of the label. */
  spoken?: string;
  badge?: NativeStackHeaderItemButton["badge"];
};

export type NavBarItem =
  | NavBarAction
  | { id: string; label: string; symbol: string; menu: NavBarAction[] };

export function useNavBar(): boolean {
  return useContext(NavBarScreen) !== null;
}

export function NavBar({
  title,
  large = false,
  titleShown = true,
  leading = [],
  items = [],
  inner,
}: {
  title: string;
  large?: boolean;
  /** Hidden, the title still names the screen for the Back of the page above. */
  titleShown?: boolean;
  leading?: NavBarItem[];
  items?: NavBarItem[];
  /** A page open inside the screen: Back says where it goes and closes that page. */
  inner?: { back: string; onBack: () => void } | undefined;
}) {
  const screen = useContext(NavBarScreen);
  const latest = useRef({ leading, items, inner });
  latest.current = { leading, items, inner };
  const back = inner?.back;
  // A press reads the page as it is now, not as it was when the bar was drawn.
  const press = (id: string) => () =>
    [...latest.current.leading, ...latest.current.items]
      .flatMap((item) => ("menu" in item ? item.menu : [item]))
      .find((action) => action.id === id)
      ?.onPress();
  // Presses are left out: only what the bar shows redraws it.
  const words = JSON.stringify([leading, items]);
  useLayoutEffect(() => {
    if (!screen) return;
    const shown = (side: NavBarItem[]): NativeStackHeaderItem[] =>
      side.map((item) =>
        "menu" in item
          ? {
              type: "menu",
              label: item.label,
              icon: icon(item.symbol),
              identifier: item.id,
              menu: {
                items: item.menu.map((action) => ({
                  type: "action",
                  label: action.label,
                  icon: icon(action.symbol),
                  disabled: !!action.disabled,
                  destructive: !!action.destructive,
                  onPress: press(action.id),
                })),
              },
            }
          : {
              type: "button",
              label: item.label,
              icon: icon(item.symbol),
              identifier: item.id,
              disabled: !!item.disabled,
              onPress: press(item.id),
              ...(item.spoken !== undefined && {
                accessibilityLabel: item.spoken,
              }),
              ...(item.badge && { badge: item.badge }),
            },
      );
    const left = shown(latest.current.leading);
    const right = shown(latest.current.items);
    screen.setOptions({
      title,
      headerTitle: titleShown ? title : blank,
      headerLargeTitleEnabled: large,
      // A large title makes the bar see-through by default, and the page would start under it.
      headerTransparent: false,
      // Blank, the system's Back shows the title of the page beneath.
      headerBackTitle: back ?? "",
      // None, the system's Back keeps its place.
      ...(left.length && { unstable_headerLeftItems: () => left }),
      unstable_headerRightItems: () => right,
    });
  }, [screen, title, large, titleShown, back, words]);
  const held = back !== undefined;
  useLayoutEffect(() => {
    if (!screen || !held) return;
    screen.holdBack(() => latest.current.inner?.onBack());
    return () => screen.holdBack(null);
  }, [screen, held]);
  return null;
}

// An empty view in the title's place: the bar shows no title, and the screen keeps its name.
const blank = () => createElement(View);

const icon = (symbol: string) => ({
  type: "sfSymbol" as const,
  name: symbol as never,
});
