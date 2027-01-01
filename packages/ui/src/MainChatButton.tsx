import { openChatWith, sameStamp, tasksShownHere } from "@clawtrate/core";
import { useContext } from "react";
import { useBridge, useBridgeIfAny, useClawtrateState } from "./bridge.tsx";
import { CardEnvContext, type CardEnv } from "./cards/context.tsx";

const UNAVAILABLE = "The main chat isn’t available here.";

export function OpenMainChat({
  name,
  open,
  inline = false,
}: {
  name: string;
  open: () => void;
  inline?: boolean;
}) {
  return (
    <button
      type="button"
      className={inline ? "link-button" : "button"}
      data-size={inline ? undefined : "sm"}
      data-testid="open-main-chat"
      onClick={open}
    >
      {openChatWith(name)}
    </button>
  );
}

/** The link names no one. Resolve it from this conversation, including when pressed. */
export function ReplyMainChat() {
  const env = useContext(CardEnvContext);
  const bridge = useBridgeIfAny();
  if (!bridge || !env?.connection.engine || env.taskKey !== env.transcript.sessionKey)
    return <>{UNAVAILABLE}</>;
  return <ListedChat env={env} />;
}

function ListedChat({ env }: { env: CardEnv }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { taskKey, bot, openTask, connection } = env;
  if (!bot || !openTask) return <>{UNAVAILABLE}</>;
  const destination = (now: typeof state) => {
    if (
      !now.connection.engine ||
      now.connection.status !== "connected" ||
      !sameStamp(connection, now.connection) ||
      !now.bots.some((each) => each.id === bot.id && each.createdAt === bot.createdAt)
    )
      return;
    const tasks = tasksShownHere(now)[bot.id];
    const here = tasks?.find((each) => each.key === taskKey && each.botId === bot.id);
    if (!here || here.isMain) return;
    const mains = tasks?.filter((each) => each.botId === bot.id && each.isMain);
    return mains?.length === 1 ? mains[0] : undefined;
  };
  const main = destination(state);
  if (!main) return <>{UNAVAILABLE}</>;
  if (main.cantWrite) return <>The main chat is read-only here.</>;
  return (
    <OpenMainChat
      inline
      name={bot.name}
      open={() => {
        const current = destination(bridge.getState());
        if (current?.key === main.key && !current.cantWrite) openTask(bot.id, main.key);
      }}
    />
  );
}
