// "Where do I get one?" in the setup code's sheet, unfolded: where the other computer's own Clawtrate
// makes one, then signing in over SSH, which needs no code, and under Other ways the command.
import { ENGINE_PROGRAM } from "./setup/machine-words.ts";
import { ChevronIcon } from "./icons.tsx";
import { OTHER_WORDS } from "./OtherComputer.tsx";

export const WHERE_WORDS = {
  ssh: "You can sign in to it over SSH",
  sshLine: "No code needed. Clawtrate connects for you.",
  connectSsh: "Connect over SSH",
  otherWays: "Other ways",
} as const;

/** `onSsh`: goes on to adding a computer over SSH; none for a code that connects one again. */
export function WhereCode({ onSsh }: { onSsh?: (() => void) | undefined }) {
  return (
    <>
      <div className="facts settings-card other-where" data-testid="other-where">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">{OTHER_WORDS.openThere}</span>
            <small>{OTHER_WORDS.openThereLine}</small>
          </span>
        </div>
        {onSsh && (
          <div className="settings-card-row other-where-ssh">
            <span className="settings-card-text">
              <span className="settings-card-title">{WHERE_WORDS.ssh}</span>
              <small>{WHERE_WORDS.sshLine}</small>
            </span>
            <button type="button" className="button" onClick={onSsh}>
              {WHERE_WORDS.connectSsh}
            </button>
          </div>
        )}
      </div>
      <details className="b-disclosure other-where-ways">
        <summary>
          <ChevronIcon />
          {WHERE_WORDS.otherWays}
        </summary>
        <p className="b-disclosure-body">
          In a terminal there, run <code>{ENGINE_PROGRAM} pair</code> and copy the link it prints.
        </p>
      </details>
    </>
  );
}
