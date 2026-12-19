// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in straight quotes, neither a link.
// A bot's own lines (one it made, its own rename) are notes with their buttons (`MadeLine`,
// `OwnRenameLine`); a skill it learned is a tool row with Undo (`SkillLine`).
import type { EngineLine as Line } from "@clawtrate/core";
import { OwnRenameLine } from "./bots/NameLine.tsx";
import { MadeLine } from "./bots/NewBotLine.tsx";
import { SkillLine } from "./bots/SkillLine.tsx";
import { engineLineWords, freshStartWords } from "./engine-lines.ts";

export function EngineLine({ line, bot }: { line: Line; bot: string }) {
  if (line.kind === "bot-made") return <MadeLine line={line} maker={bot} />;
  if (line.kind === "bot-renamed") return <OwnRenameLine line={line} />;
  if (line.kind === "skill-learned") return <SkillLine line={line} />;
  // Where a conversation brought over ends: not a message, so it has no actions of its own.
  if (line.kind === "fresh-start") {
    const words = freshStartWords(line.product, line.at, bot);
    return (
      <p className="fresh-start" data-testid="fresh-start">
        <span>{words.title}</span>
        <small>{words.line}</small>
      </p>
    );
  }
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
