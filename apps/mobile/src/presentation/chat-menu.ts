export type ChatMenuRow = {
  id: "tasks" | "details";
  title: string;
  symbol: string;
  destructive?: true;
};

export type ChatMenu = { offer: number; rows: ChatMenuRow[] };
export type ChatMenuChoice = { offer: number; id: ChatMenuRow["id"] };

export function chatMenuRows(
  taskCount: number | null,
  details: boolean,
  redact: (text: string) => string,
): ChatMenuRow[] {
  const rows: ChatMenuRow[] = [];
  if (taskCount !== null)
    rows.push({ id: "tasks", title: redact(`Tasks (${taskCount})`), symbol: "list.bullet" });
  if (details) rows.push({ id: "details", title: redact("Task details"), symbol: "info.circle" });
  return rows;
}
