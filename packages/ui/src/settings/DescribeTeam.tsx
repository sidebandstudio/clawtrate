// Describe a team, on Settings' Bot teams page: which bot is asked and what the team should do. Its
// button only opens that bot's chat with the sentence written, unsent; the bot proposes the team
// there, on a card (`bots/TeamProposal.tsx`).
import type { Bot } from "@clawtrate/core";
import { useId, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { Dialog } from "../bots/Dialog.tsx";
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
  bots,
  asked,
  onClose,
  onAsk,
  onFresh,
  opening,
  problem,
}: {
  /** The bots that can propose a team. */
  bots: readonly Bot[];
  /** The one the person was with last. */
  asked: string;
  onClose: () => void;
  /** Opens that bot's chat with the description, empty where none was given. */
  onFresh: ((bot: Bot, goal: string) => void) | null;
  opening: boolean;
  problem: string | null;
  onAsk: (botId: string, goal: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [chosen, setChosen] = useState(() => bots.find((each) => each.id === asked));
  const [goal, setGoal] = useState("");
  const bot = bots.find((each) => each.id === chosen?.id && each.createdAt === chosen?.createdAt);
  return (
    <Dialog kind="copy" labelledBy={`${id}-title`} onClose={onClose} testId="describe-team-sheet">
      <form
        className="b-sheet sp-team-sheet sp-describe-sheet"
        onSubmit={(event) => {
          event.preventDefault();
          if (bot && !opening) onAsk(bot.id, goal.trim());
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
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body sp-team-describe">
          <SettingsRow icon={bot && <Avatar bot={bot} />} title={W.ask} line={W.askLine}>
            <Select
              label={W.ask}
              labelShown={false}
              value={bot?.id ?? ""}
              none="Choose a bot"
              disabled={opening || bots.length === 0}
              choices={bots.map((each) => ({ value: each.id, label: each.name }))}
              onChoose={(value) => setChosen(bots.find((each) => each.id === value))}
              testId="describe-team-bot"
            />
          </SettingsRow>
          <label className="b-field">
            <span>{W.goal}</span>
            <textarea
              ref={field}
              className="input b-job"
              data-b-focus=""
              disabled={opening}
              rows={4}
              value={goal}
              maxLength={MAX_CHARS}
              placeholder={W.hint}
              onChange={(event) => setGoal(event.target.value)}
            />
          </label>
          <div className="sp-team-examples">
            {W.examples.map(([name, words]) => (
              <button
                key={name}
                disabled={opening}
                type="button"
                className="button"
                data-size="sm"
                onClick={() => {
                  setGoal(words);
                  field.current?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {!bot ? (
            <p role="alert">
              {bots.length
                ? "That bot is no longer available. Choose another bot."
                : "No bot here can start a chat. Check the computer and your access."}
            </p>
          ) : problem ? (
            <p role="alert">{problem}</p>
          ) : (
            onFresh && (
              <p>
                After a bot reads Google in a chat, ask for a team in a new chat. Nothing is sent
                until you send it.
              </p>
            )
          )}
        </div>
        <footer className="b-foot">
          <div className="b-actions">
            <button type="button" className="button" onClick={onClose}>
              {W.cancel}
            </button>
            {onFresh && (
              <button
                type="button"
                className="button"
                data-testid="describe-new-chat"
                disabled={!bot || opening}
                onClick={() => bot && onFresh(bot, goal.trim())}
              >
                {opening ? "Opening…" : "Open a new chat"}
              </button>
            )}
            <button
              type="submit"
              className="button"
              data-variant="primary"
              disabled={!bot || opening}
            >
              {W.open}
            </button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
