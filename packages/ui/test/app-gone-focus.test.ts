// An app open with its chat beside it is removed elsewhere (#6918): who writes in that chat keeps the
// keyboard, and otherwise the page's title takes it.
import { initialState, type AppSummary, type ClawtrateState } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(element: { type: unknown }): unknown },
  ): { update(element: unknown): void; unmount(): void };
  act(work: () => void): void;
};
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => ({}),
  useClawtrateSelector: () => undefined,
}));
vi.mock("../src/apps/AppSurface.tsx", () => ({ AppSurface: () => null }));
vi.mock("../src/apps/AppPage.tsx", () => ({ AppPage: () => null }));
const { AppsView } = await import("../src/apps/AppsView.tsx");

const app: AppSummary = {
  ...{ id: "gym", botId: "pip", name: "Gym", icon: "box", tint: "blue", saved: true },
  ...{ taskId: null, pinnedAt: null, openedAt: null, version: 1, proposed: null },
  ...{ changed: 0, updatedAt: 0 },
};
const view = (apps: AppSummary[]) => {
  const state: ClawtrateState = { ...initialState, apps };
  const none = () => {};
  return createElement(AppsView, {
    ...{ state, nav: { app: "gym", chat: true }, onNav: none, onClose: none, onChat: none },
    ...{ onCloseChat: none, onMade: none, interactive: true, narrow: false, phone: false },
    ...{ openBot: null, strip: null, request: null, onRequest: none },
  });
};

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["in the chat beside it", true, 0],
  ["elsewhere", false, 1],
])(
  "#6918: as an open app is removed with the keyboard %s, the message box keeps it or the title gets it",
  (_where, writing, taken) => {
    const field = {};
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("document", {
      activeElement: writing ? field : null,
      getElementById: (id: string) =>
        id === "app-chat" ? { contains: (each: unknown) => each === field } : null,
    });
    const focus = vi.fn();
    const createNodeMock = ({ type }: { type: unknown }) =>
      type === "h1" ? { focus } : { querySelector: () => null };
    let shown!: ReturnType<typeof create>;
    act(() => void (shown = create(view([app]), { createNodeMock })));
    focus.mockClear();
    act(() => shown.update(view([])));
    expect(focus).toHaveBeenCalledTimes(taken);
    act(() => shown.unmount());
  },
);
