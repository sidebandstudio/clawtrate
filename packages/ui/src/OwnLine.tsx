import { useState, type ReactNode } from "react";
import { ChevronIcon } from "./icons.tsx";

/**
 * One of Clawtrate's own lines under a run, whatever Show commands says: its words, opening to what
 * it holds, such as a skill note and its undo (F-560) or a memory change and its Forget or Undo
 * (#3888). `children` is given whether the line is open, so a body can wait to be drawn. `wraps`: in
 * a narrow window its words go on to another row, where another line's end in an ellipsis. `holds`
 * false: there is nothing to open to, so it is its words alone (#6711).
 */
export function OwnLine({
  words,
  testId,
  wraps = false,
  holds = true,
  children,
}: {
  words: string;
  testId: string;
  wraps?: boolean;
  holds?: boolean;
  children: (open: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!holds)
    return (
      <p
        className="event-line skill-note-line"
        data-testid={testId}
        data-wraps={wraps || undefined}
      >
        <span className="run-skill">{words}</span>
      </p>
    );
  return (
    <details
      className="run-line skill-note-line"
      data-testid={testId}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="event-line" aria-label={words} data-wraps={wraps || undefined}>
        <span className="run-skill">{words}</span>
        <ChevronIcon className="chevron" />
      </summary>
      {children(open)}
    </details>
  );
}
