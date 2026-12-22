import { useState, type ReactNode } from "react";
import { ChevronIcon } from "./icons.tsx";

/**
 * One of Clawtrate's own lines under a run, whatever Show commands says: its words, opening to what
 * it holds, such as a skill note and its undo (F-560) or a memory change and its Forget or Undo
 * (#3888). `children` is given whether the line is open, so a body can wait to be drawn.
 */
export function OwnLine({
  words,
  testId,
  children,
}: {
  words: string;
  testId: string;
  children: (open: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="run-line skill-note-line"
      data-testid={testId}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line" aria-label={words}>
        <span className="run-skill">{words}</span>
        <ChevronIcon className="chevron" />
      </summary>
      {children(open)}
    </details>
  );
}
