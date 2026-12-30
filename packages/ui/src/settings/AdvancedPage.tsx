// Settings › Advanced: Show thinking and Show commands, both off by default and kept on this device
// (conversation.md, 7.11), and the credits and licenses one level down.

import type { ReactNode } from "react";
import { DOCS_URL } from "../help-prompt.ts";
import { CommandIcon, HelpIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { useShowCommands, useShowThinking } from "../preferences.ts";
import { CLAWTRATE_HELP } from "../settings-meta.ts";
import { BookIcon, BrainIcon } from "./page-icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";

/** The words of this page that no other screen says. */
export const ADVANCED_PAGE_WORDS = {
  insideRun: "Inside a run",
  about: "About Clawtrate",
} as const;

export function AdvancedPage({
  announce,
  onOpenCredits,
}: {
  announce: (text: string) => void;
  /** Opens Credits and licenses, one level down. */
  onOpenCredits: () => void;
}) {
  const [commands, setCommands] = useShowCommands();
  const [thinking, setThinking] = useShowThinking();
  return (
    <SettingsPage>
      <SettingsGroup heading={ADVANCED_PAGE_WORDS.insideRun}>
        <SettingsCard>
          <SwitchRow
            id="show-thinking"
            icon={<BrainIcon />}
            label="Show thinking"
            line="A bot's reasoning, when its model shares it."
            note="Shows a bot's reasoning: Thought lines in the conversation, and its thinking while it works."
            on={thinking}
            onToggle={() => {
              setThinking(!thinking);
              announce(thinking ? "Thinking hidden" : "Thinking shown");
            }}
          />
          <SwitchRow
            id="show-commands"
            icon={<CommandIcon />}
            label="Show commands"
            line="See the commands behind a bot's actions."
            note="When on, each action shows as a card with its command or call, in the chat and in the Computer tab."
            on={commands}
            onToggle={() => {
              setCommands(!commands);
              announce(commands ? "Commands hidden" : "Commands shown");
            }}
          />
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup heading={ADVANCED_PAGE_WORDS.about}>
        <SettingsCard>
          <SettingsRow icon={<HelpIcon />} title={CLAWTRATE_HELP.title}>
            <a
              className="sp-guide"
              data-testid={CLAWTRATE_HELP.row}
              href={DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {CLAWTRATE_HELP.link}
            </a>
          </SettingsRow>
          <SettingsOpenRow
            icon={<BookIcon />}
            title="Credits and licenses"
            page="credits"
            testId="credits-open"
            onOpen={onOpenCredits}
          />
        </SettingsCard>
      </SettingsGroup>
    </SettingsPage>
  );
}

/**
 * A row with a switch kept on this device, off by default, that changes what the conversation or
 * the lists show. It applies at once; its explanation is behind its "i". The switch keeps the ids
 * it had: named by `<id>-label`, described by `<id>-note`.
 */
function SwitchRow({
  id,
  icon,
  label,
  line,
  note,
  on,
  onToggle,
}: {
  id: string;
  icon: ReactNode;
  label: string;
  line: string;
  note: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <SettingsRow
        icon={icon}
        title={<span id={`${id}-label`}>{label}</span>}
        info={<InfoTip id={`${id}-note`} about={label} />}
        line={line}
      >
        <button
          type="button"
          className="b-switch"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-note`}
          data-testid={id}
          onClick={onToggle}
        />
      </SettingsRow>
      <InfoCard id={`${id}-note`}>{note}</InfoCard>
    </>
  );
}
