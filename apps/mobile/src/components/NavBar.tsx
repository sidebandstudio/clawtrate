// On iPhone and the folded Duo a pushed page shows the system navigation bar of the screen it is
// on: its title, its own actions on the right, and Back. Under the bar a page leaves out the status
// bar's inset, which the bar keeps clear. A page drawn anywhere else, beside the list on the open
// Duo, keeps its own header.

import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { createContext, useContext, useLayoutEffect, useRef } from "react";

export type NavBarScreenValue = {
  setOptions: (options: NativeStackNavigationOptions) => void;
  /** A page inside the screen takes the bar's Back while it is open; null gives it back. */
  holdBack: (onBack: (() => void) | null) => void;
};

export const NavBarScreen = createContext<NavBarScreenValue | null>(null);

export type NavBarItem = { id: string; label: string; symbol: string; onPress: () => void };

export function useNavBar(): boolean {
  return useContext(NavBarScreen) !== null;
}

export function NavBar({
  title,
  large = false,
  items = [],
  inner,
}: {
  title: string;
  large?: boolean;
  items?: NavBarItem[];
  /** A page open inside the screen: Back says where it goes and closes that page. */
  inner?: { back: string; onBack: () => void } | undefined;
}) {
  const screen = useContext(NavBarScreen);
  const latest = useRef({ items, inner });
  latest.current = { items, inner };
  const back = inner?.back;
  const words = JSON.stringify(items.map(({ id, label, symbol }) => [id, label, symbol]));
  useLayoutEffect(() => {
    if (!screen) return;
    const shown = latest.current.items;
    screen.setOptions({
      title,
      headerLargeTitleEnabled: large,
      // A large title makes the bar see-through by default, and the page would start under it.
      headerTransparent: false,
      // Blank, the system's Back shows the title of the page beneath.
      headerBackTitle: back ?? "",
      unstable_headerRightItems: () =>
        shown.map(({ id, label, symbol }) => ({
          type: "button",
          label,
          icon: { type: "sfSymbol", name: symbol as never },
          identifier: id,
          // The press reads the page as it is now: only the words redraw the bar.
          onPress: () => latest.current.items.find((item) => item.id === id)?.onPress(),
        })),
    });
  }, [screen, title, large, back, words]);
  const held = back !== undefined;
  useLayoutEffect(() => {
    if (!screen || !held) return;
    screen.holdBack(() => latest.current.inner?.onBack());
    return () => screen.holdBack(null);
  }, [screen, held]);
  return null;
}
