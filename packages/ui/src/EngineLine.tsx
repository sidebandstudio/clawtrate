// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in straight quotes, neither a link.
// A bot's own lines (one it made, its own rename) are notes with their buttons (`MadeLine`,
// `OwnRenameLine`).
import type { EngineLine as Line } from "@clawtrate/core";
import { OwnRenameLine } from "./bots/NameLine.tsx";
import { MadeLine } from "./bots/NewBotLine.tsx";
import { engineLineWords } from "./engine-lines.ts";

export function EngineLine({ line, bot }: { line: Line; bot: string }) {
  if (line.kind === "bot-made") return <MadeLine line={line} maker={bot} />;
  if (line.kind === "bot-renamed") return <OwnRenameLine line={line} />;
  const words = engineLineWords(line, bot);
  if (words === null) return null;
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {words.before}
      {words.path !== null && <code>{words.path}</code>}
      {words.after}
    </p>
  );
}
