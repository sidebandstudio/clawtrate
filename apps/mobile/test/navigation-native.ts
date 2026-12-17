// React Navigation for the App's unit tests: its real core (the router, the container, actions),
// with a stand-in for the system's stack that draws every screen on it, the front one marked.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createElement, type ReactNode } from "react";
import type { ReactTestInstance } from "react-test-renderer";

type Core = typeof import("@react-navigation/native");

async function navigationCore(): Promise<Core> {
  const native = createRequire(import.meta.url).resolve("@react-navigation/native/package.json");
  return import(pathToFileURL(createRequire(native).resolve("@react-navigation/core")).href);
}

export async function navigationNative() {
  const core = await navigationCore();
  const theme = { dark: false, colors: {}, fonts: {} };
  return {
    ...core,
    NavigationContainer: core.BaseNavigationContainer,
    DefaultTheme: theme,
    DarkTheme: theme,
  };
}

export async function navigationNativeStack() {
  const core = (await navigationCore()) as Core & {
    useNavigationBuilder: (router: unknown, options: object) => {
      state: { index: number; routes: { key: string; name: string }[] };
      descriptors: Record<string, { options: object; render: () => ReactNode }>;
      NavigationContent: (props: { children: ReactNode }) => ReactNode;
    };
    StackRouter: unknown;
    createNavigatorFactory: (navigator: unknown) => unknown;
  };
  function Stack({ children, screenOptions }: { children: ReactNode; screenOptions?: object }) {
    const { state, descriptors, NavigationContent } = core.useNavigationBuilder(core.StackRouter, {
      children,
      screenOptions,
    });
    return createElement(
      NavigationContent,
      null,
      state.routes.map((route, index) =>
        createElement(
          "StackScreen",
          {
            key: route.key,
            name: route.name,
            front: index === state.index,
            options: descriptors[route.key]!.options,
          },
          descriptors[route.key]!.render(),
        ),
      ),
    );
  }
  return { createNativeStackNavigator: core.createNavigatorFactory(Stack) };
}

/** The screen in front. */
export function front(root: ReactTestInstance): ReactTestInstance {
  const shown = root.findAll(
    (node) => (node.type as unknown) === "StackScreen" && node.props.front === true,
  );
  if (shown.length !== 1) throw new Error(`${shown.length} screens in front`);
  return shown[0]!;
}
