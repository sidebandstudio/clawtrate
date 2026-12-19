// On iPhone and the folded Duo a pushed page shows the system navigation bar of the screen it is
// on: its title, its own actions on the right, and Back. Under the bar a page leaves out the status
// bar's inset, which the bar keeps clear. A page drawn anywhere else, beside the list on the open
// Duo, keeps its own header.

import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type NavBarScreenValue = {
  setOptions: (options: NativeStackNavigationOptions) => void;
  /** A page inside the screen takes the bar's Back while it is open; null gives it back. */
  holdBack: (onBack: (() => void) | null) => void;
};

export const NavBarScreen = createContext<NavBarScreenValue | null>(null);

type NavBarAction = {
  id: string;
  label: string;
  symbol: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
};

export type NavBarItem =
  | NavBarAction
  | { id: string; label: string; symbol: string; menu: NavBarAction[] };

export function useNavBar(): boolean {
  return useContext(NavBarScreen) !== null;
}

export function NavBar({
  title,
  titleView,
  large = false,
  items = [],
  inner,
}: {
  title: string;
  /** Drawn in the title's place; `title` still names the page for the system's Back above it. */
  titleView?: ReactNode;
  large?: boolean;
  items?: NavBarItem[];
  /** A page open inside the screen: Back says where it goes and closes that page. */
  inner?: { back: string; onBack: () => void } | undefined;
}) {
  const screen = useContext(NavBarScreen);
  const latest = useRef({ items, inner });
  latest.current = { items, inner };
  const back = inner?.back;
  // The bar draws the title view once; the page's later draws reach it through this store.
  const [view] = useState(viewStore);
  useLayoutEffect(() => view.set(titleView));
  const titled = titleView !== undefined;
  // A press reads the page as it is now, not as it was when the bar was drawn.
  const press = (id: string) => () =>
    latest.current.items
      .flatMap((item) => ("menu" in item ? item.menu : [item]))
      .find((action) => action.id === id)
      ?.onPress();
  // Presses are left out: only what the bar shows redraws it.
  const words = JSON.stringify(items);
  useLayoutEffect(() => {
    if (!screen) return;
    const shown = latest.current.items;
    screen.setOptions({
      title,
      headerTitle: titled ? () => <TitleView store={view} /> : title,
      headerLargeTitleEnabled: large,
      // A large title makes the bar see-through by default, and the page would start under it.
      headerTransparent: false,
      // Blank, the system's Back shows the title of the page beneath.
      headerBackTitle: back ?? "",
      unstable_headerRightItems: () =>
        shown.map((item) =>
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
              },
        ),
    });
  }, [screen, title, titled, view, large, back, words]);
  const held = back !== undefined;
  useLayoutEffect(() => {
    if (!screen || !held) return;
    screen.holdBack(() => latest.current.inner?.onBack());
    return () => screen.holdBack(null);
  }, [screen, held]);
  return null;
}

function viewStore() {
  let node: ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    get: () => node,
    set: (next: ReactNode) => {
      if (next === node) return;
      node = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

function TitleView({ store }: { store: ReturnType<typeof viewStore> }) {
  return useSyncExternalStore(store.subscribe, store.get);
}

const icon = (symbol: string) => ({ type: "sfSymbol" as const, name: symbol as never });
