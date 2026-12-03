import type { WindowShape } from "./panes.ts";

export type BarItem = {
  id: string;
  symbol: string;
  title: string;
  label?: string;
  hint?: string;
  group: "leading" | "pinned" | "trailing";
  badge?: number;
  enabled: boolean;
};

export type BarAction = BarItem & { press: () => void };

export function barAction(
  id: string,
  symbol: string,
  title: string,
  group: BarItem["group"],
  press: () => void,
  options: Pick<BarItem, "badge" | "label" | "hint"> = {},
): BarAction {
  return { id, symbol, title, group, enabled: true, press, ...options };
}

export function barBack(title: string, press: () => void, id = "back"): BarAction {
  return barAction(id, "chevron.backward", title, "leading", press);
}

export function barTasks(count: number, label: string, press: () => void): BarAction {
  return barAction("conversation-tasks", "list.bullet", "Tasks", "pinned", press, {
    badge: count,
    label,
  });
}

export const TASK_INFO_HINT = "Opens task info";

export function barTaskInfo(
  botName: string,
  redact: (text: string) => string,
  press: () => void,
): BarAction {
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
