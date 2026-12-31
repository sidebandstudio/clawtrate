// Settings › Advanced: Show thinking and Show commands, both off by default and kept on this device
// (conversation.md, 7.11), and the credits and licenses one level down.

import { useRef, type ReactNode } from "react";
import { DOCS_URL } from "../help-prompt.ts";
import { CommandIcon, HelpIcon, WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { NOT_KEPT } from "../notify.ts";
import { useShowCommands, useShowThinking, type SwitchSave } from "../preferences.ts";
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
  const commands = useShowCommands();
  const thinking = useShowThinking();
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
            choice={thinking}
            announce={announce}
            saved={(on) => (on ? "Thinking shown" : "Thinking hidden")}
          />
          <SwitchRow
            id="show-commands"
            icon={<CommandIcon />}
            label="Show commands"
            line="See the commands behind a bot's actions."
            note="When on, each action shows as a card with its command or call, in the chat and in the Computer tab."
            choice={commands}
            announce={announce}
            saved={(on) => (on ? "Commands shown" : "Commands hidden")}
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

function saveProblem(on: boolean, save: SwitchSave): string | null {
  if (save === "unknown")
    return `Couldn't check what's saved on this device. It's ${on ? "on" : "off"} in this window.`;
  if (save === "failed")
    return `${NOT_KEPT} ${on ? "On in this window, off next time." : "Off in this window, on next time."}`;
  return null;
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
  choice: [on, choose, save],
  announce,
  saved,
}: {
  id: string;
  icon: ReactNode;
  label: string;
  line: string;
  note: string;
  choice: ReturnType<typeof useShowCommands>;
  announce: (text: string) => void;
  saved: (on: boolean) => string;
}) {
  const control = useRef<HTMLButtonElement>(null);
  const problem = saveProblem(on, save);
  const apply = (next: boolean) => {
    const why = saveProblem(next, choose(next));
    announce(why ? `${label}. ${why}` : saved(next));
    if (!why && next === on) control.current?.focus();
  };
  return (
    <>
      <SettingsRow
        icon={icon}
        title={<span id={`${id}-label`}>{label}</span>}
        info={
          <>
            {problem && <WarnIcon className="b-notify-warn" />}
            <InfoTip id={`${id}-note`} about={label} />
          </>
        }
        line={problem ? <span id={`${id}-problem`}>{problem}</span> : line}
        beside={
          problem && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-labelledby={`${id}-retry ${id}-label`}
              id={`${id}-retry`}
              onClick={() => apply(on)}
            >
              Try again
            </button>
          )
        }
      >
        <button
          ref={control}
          type="button"
          className="b-switch"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={problem ? `${id}-problem ${id}-note` : `${id}-note`}
          data-testid={id}
          onClick={() => apply(!on)}
        />
      </SettingsRow>
      <InfoCard id={`${id}-note`}>{note}</InfoCard>
    </>
  );
}
