// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in straight quotes, neither a link.
// A bot's own lines (one it made, its own rename) are notes with their buttons (`MadeLine`,
// `OwnRenameLine`).
import type { EngineLine as Line } from "@clawtrate/core";
import type { ReactNode } from "react";
import { OwnRenameLine } from "./bots/NameLine.tsx";
import { MadeLine } from "./bots/NewBotLine.tsx";

type Quiet = Exclude<Line, { kind: "bot-made" | "bot-renamed" }>;

/** The words of each quiet line; `bot` is the task's bot's name. */
function wordsOf(line: Quiet, bot: string): ReactNode {
  switch (line.kind) {
    case "skill-left": {
      const path = <code>{line.path}</code>;
      if (line.reason === "place")
        return (
          <>
            {bot}'s skills couldn't be set up in {path}.
          </>
        );
      const what = line.name === null ? "A skill isn't" : `The skill "${line.name}" isn't`;
      return (
        <>
          {what} set up: something at {path} is in the way. It was left as it is.
        </>
      );
    }
    case "skills-left":
      return `${line.count} more couldn't be set up.`;
  }
}

export function EngineLine({ line, bot }: { line: Line; bot: string }) {
  if (line.kind === "bot-made") return <MadeLine line={line} maker={bot} />;
  if (line.kind === "bot-renamed") return <OwnRenameLine line={line} />;
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {wordsOf(line, bot)}
    </p>
  );
}
