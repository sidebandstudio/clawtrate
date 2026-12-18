import type { WindowShape } from "./panes.ts";
import type { MenuActions, ChatMenu, ChatMenuChoice } from "./chat-menu.ts";

export type BarItem = {
  id: string;
  symbol: string;
  title: string;
  label?: string;
  /** What VoiceOver reads after the label. */
  value?: string;
  hint?: string;
  group: "leading" | "pinned" | "trailing" | "bottom";
  quiet?: boolean;
  selected?: boolean;
  enabled: boolean;
  menu?: ChatMenu;
};

type BarButton = BarItem & { press: () => void; choose?: MenuActions["choose"] };
type BarMenu = BarItem & { menu: ChatMenu; choose: (choice: ChatMenuChoice) => void };
export type BarAction = BarButton | BarMenu;

export function barAction(
  id: string,
  symbol: string,
  title: string,
  group: BarItem["group"],
  press: () => void,
  options: Pick<BarItem, "label" | "value" | "hint" | "selected"> = {},
): BarButton {
  return { id, symbol, title, group, enabled: true, press, ...options };
}

export function barBack(
  title: string,
  press: () => void,
  id = "back",
  backMenu?: MenuActions,
): BarButton {
  return { ...barAction(id, "chevron.backward", title, "leading", press), ...backMenu };
}

export type Sidebar = { hidden: boolean; toggle: (after: () => void) => void };

export function barListToggle(sidebar: Sidebar): BarButton {
  return {
    ...barAction(
      "conversation-list-toggle",
      "sidebar.left",
      sidebar.hidden ? "Show list" : "Hide list",
      "leading",
      () => sidebar.toggle(() => {}),
    ),
    quiet: true,
  };
}

export function chatBarActions(
  back: string,
  onBack: () => void,
  title: string,
  menu: ChatMenu,
  choose: (choice: ChatMenuChoice) => void,
  backMenu?: MenuActions,
  sidebar?: Sidebar,
): [BarButton, BarMenu] {
  return [
    sidebar ? barListToggle(sidebar) : { ...barBack(back, onBack, "back", backMenu), quiet: true },
    {
      id: "chat-more",
      symbol: "ellipsis",
      title,
      group: "leading",
      quiet: true,
      enabled: menu.rows.length > 0,
      menu,
      choose,
    },
  ];
}

export const TASK_INFO_HINT = "Opens task info";

export function barTaskInfo(
  botName: string,
  redact: (text: string) => string,
  press: () => void,
): BarButton {
  return barAction("title-pill", "info.circle", "Task info", "trailing", press, {
    label: redact(botName),
    hint: TASK_INFO_HINT,
  });
}

export function barHoldsItems(shape: WindowShape | null, active: boolean): boolean {
  return (
    active &&
    shape?.nativeBar === true &&
    (shape.verticalBarEdge === "left" || shape?.verticalBarEdge === "right")
  );
}
