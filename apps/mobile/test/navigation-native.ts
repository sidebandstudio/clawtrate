// React Navigation for the App's unit tests: its real core (the router, the container, actions),
// with a stand-in for the system's stack that draws every screen on it, the front one marked.
import { createElement, type ReactNode } from "react";
import type { ReactTestInstance } from "react-test-renderer";
import type * as Native from "@react-navigation/native";

type Core = typeof Native;

// The core is React Navigation's own dependency, found beside its package. Node's module API is
// loaded by name: the render typecheck leaves Node's types out (#1144).
async function navigationCore(): Promise<Core> {
  const { createRequire } = (await import("node:module" as string)) as {
    createRequire: (from: string) => { resolve: (id: string) => string };
  };
  const here = (import.meta as unknown as { url: string }).url;
  const native = createRequire(here).resolve("@react-navigation/native/package.json");
  return import(createRequire(native).resolve("@react-navigation/core"));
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
    useNavigationBuilder: (
      router: unknown,
      options: object,
    ) => {
      state: { key: string; index: number; routes: { key: string; name: string }[] };
      navigation: { dispatch: (action: object) => void };
      descriptors: Record<string, { options: object; render: () => ReactNode }>;
      NavigationContent: (props: { children: ReactNode }) => ReactNode;
    };
    StackRouter: unknown;
    StackActions: { pop: () => object };
    createNavigatorFactory: (navigator: unknown) => unknown;
  };
  function Stack({
    id,
    children,
    screenOptions,
    initialRouteName,
  }: {
    id?: string;
    children: ReactNode;
    screenOptions?: object;
    initialRouteName?: string;
  }) {
    const { state, navigation, descriptors, NavigationContent } = core.useNavigationBuilder(
      core.StackRouter,
      {
        children,
        screenOptions,
        initialRouteName,
      },
    );
    return createElement(
      NavigationContent,
      null,
      state.routes.map((route, index) =>
        createElement(
          "StackScreen",
          {
            key: route.key,
            navigator: id,
            name: route.name,
            front: index === state.index,
            options: descriptors[route.key]!.options,
            // A sheet swiped down, as the native stack hands it on.
            onDismissed: () =>
              navigation.dispatch({
                ...core.StackActions.pop(),
                source: route.key,
                target: state.key,
              }),
          },
          descriptors[route.key]!.render(),
        ),
      ),
    );
  }
  return { createNativeStackNavigator: core.createNavigatorFactory(Stack) };
}

/** The screen in front of the stack whose navigator has `id`: by default, the app's own. */
export function front(root: ReactTestInstance, id?: string): ReactTestInstance {
  const shown = root.findAll(
    (node) =>
      (node.type as unknown) === "StackScreen" &&
      node.props.front === true &&
      node.props.navigator === id,
  );
  if (shown.length !== 1) throw new Error(`${shown.length} screens in front`);
  return shown[0]!;
}
