// First-run setup's last step, once the first bot exists: where the bot works. The one choice
// that exists today, this Mac, is preselected; Set up starts its set-up (this-mac.ts in core:
// macOS's two prompts, then the node pairs), and Skip leaves it for the Computer row. The choices
// are a list so a second one can join it without the step being drawn again.

import type { ClawtrateBridge } from "@clawtrate/core";
import { useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon } from "../icons.tsx";
import { Dialog } from "../bots/Dialog.tsx";

type Choice = { id: "this-mac"; name: string; line: (bot: string) => string };

const CHOICES: Choice[] = [
  {
    id: "this-mac",
    name: "This Mac",
    line: (bot) => `${bot} will see your screen and use your mouse and keyboard, on your own Mac.`,
  },
];

/**
 * Whether a key may press "Set up", the button that consents: only a press begun while the offer
 * is open. A repeating key, such as a Return held from "Create bot", and the release of one
 * whose press came before the offer opened, never do.
 */
export function consentKey(
  event: { type: "keydown" | "keyup"; key: string; repeat: boolean },
  pressedHere: Set<string>,
): boolean {
  if (event.type === "keydown") {
    if (event.repeat) return false;
    pressedHere.add(event.key);
    return true;
  }
  return pressedHere.delete(event.key);
}

export function BotComputer({
  bridge,
  bot,
  onClose,
}: {
  bridge: ClawtrateBridge;
  /** The first bot's name, once the state has it. */
  bot: string | null;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<Choice["id"]>("this-mac");
  /** The keys pressed down on "Set up" since the offer opened. */
  const pressedHere = useRef(new Set<string>());
  const guarded = (event: KeyboardEvent<HTMLButtonElement>) => {
    const type = event.type === "keydown" ? "keydown" : "keyup";
    if (!consentKey({ type, key: event.key, repeat: event.repeat }, pressedHere.current))
      event.preventDefault();
  };
  const setUp = () => {
    if (chosen === "this-mac") void bridge.send({ type: "desktopSetUp" }).catch(() => {});
    onClose();
  };
  return (
    <Dialog kind="confirm" labelledBy="bot-computer-title" onClose={onClose} testId="bot-computer">
      <div className="b-confirm">
        <h2 id="bot-computer-title">Where {bot ?? "your bot"} works</h2>
        <ul className="b-choices" role="radiogroup" aria-labelledby="bot-computer-title">
          {CHOICES.map((choice) => (
            <li key={choice.id}>
              <button
                type="button"
                className="b-choice"
                role="radio"
                aria-checked={chosen === choice.id}
                // The offer opens on the chosen place, never on the button that consents.
                {...(chosen === choice.id ? { "data-b-focus": "" } : {})}
                onClick={() => setChosen(choice.id)}
              >
                <span className="b-choice-text">
                  <span className="b-choice-title">{choice.name}</span>
                </span>
                <CheckIcon className="b-tick" />
              </button>
            </li>
          ))}
        </ul>
        {/* What the chosen place means, in full: said before macOS asks for its permissions. */}
        <p>{CHOICES.find((choice) => choice.id === chosen)!.line(bot ?? "Your bot")}</p>
        <div className="b-actions">
          <button type="button" className="button" data-variant="quiet" onClick={onClose}>
            Skip
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            onKeyDown={guarded}
            onKeyUp={guarded}
            onClick={setUp}
          >
            Set up
          </button>
        </div>
      </div>
    </Dialog>
  );
}
