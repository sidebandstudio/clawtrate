import { useClawtrateState } from "../bridge.tsx";

/** For a helper, wait for the exact task to identify its bot on this engine. */
export function WaitingChat({
  botId,
  taskKey,
  onOpenTask,
}: {
  botId: string | null;
  taskKey: string;
  onOpenTask: (botId: string, key: string) => void;
}) {
  const { bots, tasksByBot } = useClawtrateState();
  const helper =
    botId === null
      ? bots.find((bot) => tasksByBot[bot.id]?.some((task) => task.key === taskKey))
      : undefined;
  const owner = botId ?? helper?.id;
  const label = helper ? `Open ${helper.name}'s chat` : owner ? "Open chat" : "Chat unavailable";
  return (
    <button
      type="button"
      className={helper ? "button r-helper-chat" : "button"}
      title={helper ? label : undefined}
      data-size="sm"
      data-variant="primary"
      disabled={!owner}
      onClick={() => owner && onOpenTask(owner, taskKey)}
    >
      {helper ? <span>{label}</span> : label}
    </button>
  );
}
