// A copyable command as it is drawn: it wraps only between words, never at a hyphen or inside a
// word, unless one word alone is longer than the line (docs/design/standard.md, rule 25). Each word
// is a box of its own that doesn't break; the spaces between them stay plain text, so a selection
// reads the command exactly. Copy copies the command's own string, never what is drawn.
import { Fragment } from "react";

export function CommandText({ command }: { command: string }) {
  return (
    <>
      {command.split(" ").map((word, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="command-word">{word}</span>
        </Fragment>
      ))}
    </>
  );
}
