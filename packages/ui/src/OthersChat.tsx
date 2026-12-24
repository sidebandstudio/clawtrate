import type { ConnectionState, Task } from "@clawtrate/core";
import { useContext, useState } from "react";
import { ChatBar, type InPlace } from "./ClosedChat.tsx";
import { othersChatWords } from "./others-chat-words.ts";
import { useActionRunner } from "./RailActions.tsx";
import { OpenSettings } from "./settings-close.ts";
import { useMarkOffered } from "./setup/mark-offered.ts";
import { OWN_MARK_ROW, OWN_MARK_WORDS } from "./setup/own-mark-words.ts";

/**
 * What stands in the composer's place in a chat that is another person's on an engine they share
 * (`Task.cantWrite`): whose it is, and a chat of one's own with the same bot. On a device that is
 * nobody's yet, that and how to mark it. Either way Stop, while something runs there.
 */
export function OthersChat({
  task,
  connection,
  onNewChat,
  ...inPlace
}: InPlace & {
  task: Task;
  connection: ConnectionState;
  onNewChat: () => Promise<void>;
}) {
  const { bot, onAnnounce } = inPlace;
  const runner = useActionRunner(onAnnounce);
  const openSettings = useContext(OpenSettings);
  const nobodys = task.whose === undefined;
  // Nobody's yet, and it can show the code it is marked with.
  const marks = useMarkOffered(nobodys, connection) && openSettings !== null;
  const [starting, setStarting] = useState(false);
  const start = () => {
    if (starting) return;
    setStarting(true);
    runner.dismiss();
    void runner.run(`start a chat with ${bot}`, onNewChat).finally(() => setStarting(false));
  };
  const offline = connection.status !== "connected";
  return (
    <ChatBar
      {...inPlace}
      runner={runner}
      label="Whose chat this is"
      testId="others-chat"
      words={othersChatWords(task.whose, connection, marks)}
    >
      {/* A device that is nobody's starts no chat either. */}
      {marks && (
        <button
          type="button"
          className="button"
          disabled={offline}
          onClick={() => openSettings("gateway", false, OWN_MARK_ROW)}
        >
          {OWN_MARK_WORDS.makeCode}
        </button>
      )}
      {!nobodys && (
        <button
          type="button"
          className="button"
          disabled={offline}
          aria-disabled={starting || undefined}
          onClick={start}
        >
          New chat
        </button>
      )}
    </ChatBar>
  );
}
