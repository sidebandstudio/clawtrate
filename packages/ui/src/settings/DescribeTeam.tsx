// Describe a team, on Settings' Bot teams page: which bot is asked and what the team should do. Its
// button only opens that bot's chat with the sentence written, unsent; the bot proposes the team
// there, on a card (`bots/TeamProposal.tsx`).
import type { Bot } from "@clawtrate/core";
import { useId, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { recall } from "../bots/memory.ts";
import { useDiscard, useInterruptedSheet } from "../bots/SheetChanges.tsx";
import { Select } from "../bots/parts.tsx";
import { CloseIcon } from "../icons.tsx";
import { SettingsRow } from "./parts.tsx";

export const DESCRIBE_TEAM_WORDS = {
  title: "Describe a team",
  ask: "Ask a bot",
  askLine: "Review its suggested setup before saving.",
  goal: "What should they do together?",
  hint: "Find prospects, check the fit and draft introductions. Don't send anything.",
  /** What each example writes in the field, for the person to change. */
  examples: [
    [
      "Sales outreach",
      "Find prospects, check that each one fits and draft introductions. Don't send anything.",
    ],
    [
      "Release check",
      "Check what still needs testing and write the release notes. Don't publish anything.",
    ],
    ["Real estate", "Find listings, compare nearby sales and bring me the best three."],
  ],
  cancel: "Cancel",
  open: "Open chat",
} as const;
const W = DESCRIBE_TEAM_WORDS;

/** As long as a message stays a sentence or two. */
const MAX_CHARS = 650;

export function DescribeTeam({
  gatewayId,
  bots,
  asked,
  onClose,
  onAsk,
}: {
  gatewayId: string;
  /** The bots that can propose a team. */
  bots: readonly Bot[];
  /** The one the person was with last. */
  asked: string;
  onClose: () => void;
  /** Opens that bot's chat with the description, empty where none was given. */
  onAsk: (botId: string, goal: string) => void;
}) {
  const [exampleOnly, setExampleOnly] = useState(false);
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const key = JSON.stringify(["describe-team", gatewayId]);
  const [copy] = useState(() => recall<{ chosen: string; goal: string }>(key));
  const [chosen, setChosen] = useState(copy?.chosen ?? asked);
  const [goal, setGoal] = useState(copy?.goal ?? "");
  const forget = useInterruptedSheet(key, goal ? { chosen, goal } : null);
  const discard = useDiscard(goal !== "", W.title, () => {
    forget();
    onClose();
  });
  const bot = bots.find((each) => each.id === chosen) ?? bots[0]!;
  const beforeExample = goal && !exampleOnly ? `${goal}\n\n` : "";
  return (
    <Dialog
      kind="copy"
      labelledBy={`${id}-title`}
      onClose={discard.close}
      testId="describe-team-sheet"
    >
      {discard.question}
      <form
        className="b-sheet sp-team-sheet sp-describe-sheet"
        onSubmit={(event) => {
          event.preventDefault();
          onAsk(bot.id, goal.trim());
          forget();
        }}
      >
        <header className="b-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {W.title}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            onClick={discard.close}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body sp-team-describe">
          <SettingsRow icon={<Avatar bot={bot} />} title={W.ask} line={W.askLine}>
            <Select
              label={W.ask}
              labelShown={false}
              value={bot.id}
              choices={bots.map((each) => ({ value: each.id, label: each.name }))}
              onChoose={setChosen}
              testId="describe-team-bot"
            />
          </SettingsRow>
          <label className="b-field">
            <span>{W.goal}</span>
            <textarea
              ref={field}
              className="input b-job"
              data-b-focus=""
              rows={4}
              value={goal}
              maxLength={MAX_CHARS}
              placeholder={W.hint}
              onChange={(event) => {
                setExampleOnly(false);
                setGoal(event.target.value);
              }}
            />
          </label>
          <div className="sp-team-examples">
            {W.examples.map(([name, words]) => (
              <button
                key={name}
                type="button"
                className="button"
                data-size="sm"
                disabled={beforeExample.length + words.length > MAX_CHARS}
                onClick={() => {
                  setExampleOnly(beforeExample === "");
                  setGoal(beforeExample + words);
                  field.current?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        <footer className="b-foot">
          <div className="b-actions">
            <button type="button" className="button" onClick={discard.close}>
              {W.cancel}
            </button>
            <button type="submit" className="button" data-variant="primary">
              {W.open}
            </button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
