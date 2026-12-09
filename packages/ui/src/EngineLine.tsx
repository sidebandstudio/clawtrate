// A line the engine wrote in a task (`engineLine`), drawn in place from its fields: a quiet
// centred line that wraps, a path in the code face, a name in straight quotes, neither a link.
import type { EngineLine as Line } from "@clawtrate/core";
import type { ReactNode } from "react";

/** The words of each line; `bot` is the task's bot's name. */
function wordsOf(line: Line, bot: string): ReactNode {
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
  return (
    <p className="event-line engine-line" data-side="center" data-testid="engine-line">
      {wordsOf(line, bot)}
    </p>
  );
}
