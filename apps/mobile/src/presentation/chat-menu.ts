import { botMainConversationKey, tasksUnderBot, type Task } from "@clawtrate/core";

export type ChatMenuRow = {
  id:
    | "tasks"
    | "details"
    | "home"
    | "back"
    | `app-${string}`
    | `visit:${string}`
    | `bot:${string}`
    | `task:${string}`
    | `message:${string}`
    | `react:${string}`
    | `attach:${string}`;
  subtitle?: string;
  title: string;
  symbol: string;
  destructive?: true;
  disabled?: true;
  /** A submenu, its rows chosen by their own ids. */
  rows?: ChatMenuRow[];
};

export type ChatMenu = { offer: number; title?: string; rows: ChatMenuRow[] };
export type ChatMenuChoice = { offer: number; id: ChatMenuRow["id"] };

export function chatMenuRows(
  taskCount: number | null,
  details: boolean,
  redact: (text: string) => string,
  /** There are more than `taskCount`, still to come. */
  loading = false,
): ChatMenuRow[] {
  const rows: ChatMenuRow[] = [];
  if (taskCount !== null)
    rows.push({
      ...{ id: "tasks", symbol: "list.bullet" },
      title: redact(loading ? "Other tasks" : `Other tasks (${taskCount})`),
    });
  if (details) rows.push({ id: "details", title: redact("Task details"), symbol: "info.circle" });
  return rows;
}

/** Every task of the bot but the one open in this chat, the main conversation among them. */
export function otherTaskCount(botId: string, tasks: readonly Task[], openKey: string): number {
  const keys = [
    botMainConversationKey(botId, tasks),
    ...tasksUnderBot(tasks).map((each) => each.key),
  ];
  return keys.filter((key) => key !== openKey).length;
}

export type MenuActions = { menu: ChatMenu; choose: (choice: ChatMenuChoice) => void };
