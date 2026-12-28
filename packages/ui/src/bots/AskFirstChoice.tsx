// Whether a bot about to be made asks before changes: New bot's and first setup's choice, which
// start on "Let it work without asking", and the one of a bot from a file where its agent can't ask
// yet. There "Ask me first" stays in sight, turned off, and a bot from a file has nothing chosen.
import { Segments } from "../appearance/Segments.tsx";
import { ASK_FIRST_CHOICES, ASK_FIRST_LABEL } from "./words.ts";

type Asks = (typeof ASK_FIRST_CHOICES)[number]["id"];

export function AskFirstChoice({
  value,
  notYet,
  free = null,
  why,
  disabled,
  onChoose,
}: {
  value: Asks | undefined;
  /** Its agent can't ask before changes yet. */
  notYet: boolean;
  /** What working without asking means, while that is chosen. */
  free?: string | null;
  /** Why it can't, or what to do first; null for nothing. */
  why: string | null;
  disabled: boolean;
  onChoose: (value: Asks) => void;
}) {
  return (
    <>
      <h4 className="b-group">{ASK_FIRST_LABEL}</h4>
      <Segments
        className="b-ask-first"
        label={ASK_FIRST_LABEL}
        choices={ASK_FIRST_CHOICES.map((each) => ({ ...each, off: notYet && each.id === "ask" }))}
        value={notYet && value !== "full" ? null : (value ?? "ask")}
        onChoose={onChoose}
        disabled={disabled}
      />
      {free !== null && <p className="b-hint">{free}</p>}
      {why !== null && (
        <p className="b-hint" role="status">
          {why}
        </p>
      )}
    </>
  );
}
