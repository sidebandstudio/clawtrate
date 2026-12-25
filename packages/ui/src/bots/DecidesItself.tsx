import { DECIDES_WORDS } from "./decides-itself.ts";
import { Confirm } from "./Dialog.tsx";
import { ASK_FIRST_LABEL } from "./words.ts";
import { agentWord } from "./works-on-words.ts";

/** In the place of a bot's Ask before changes, on an agent that decides that by itself. */
export function DecidesItselfRow({ agent }: { agent: string }) {
  return (
    <div className="facts b-notify b-fast" data-testid="bot-decides-itself">
      <div>
        <span className="b-fast-text">
          <span>{ASK_FIRST_LABEL}</span>
          <span className="b-fast-line">{DECIDES_WORDS.row(agentWord(agent))}</span>
        </span>
      </div>
    </div>
  );
}

/** Asked before a bot that asks first changes to `agent`, which decides that by itself. */
export function DecidesItselfConfirm({
  bot,
  agent,
  subscription,
  busy = false,
  onChange,
  onCancel,
}: {
  bot: string;
  agent: string;
  /** What the button calls where it goes. */
  subscription: string;
  busy?: boolean;
  onChange: () => void;
  onCancel: () => void;
}) {
  return (
    <Confirm
      title={DECIDES_WORDS.title(bot, agentWord(agent))}
      text={DECIDES_WORDS.text(agentWord(agent))}
      action={DECIDES_WORDS.change(subscription)}
      plain
      busy={busy}
      onAction={onChange}
      onCancel={onCancel}
    />
  );
}
