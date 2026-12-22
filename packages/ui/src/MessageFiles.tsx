// Saving a message's files from its menu (#4313): the messages of the conversation drawn now that
// carry files, what a press on Save does, and the line under them that says how it ended.

import type { TranscriptItem } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBridge } from "./bridge.tsx";
import { filesNow, saveMessageFiles, STILL_SAVING, type MessageFiles } from "./message-files.ts";
import { shownStamp } from "./stamp.ts";

type Saving = {
  /** The messages with files, by the id of their bubble's message (`MessageFiles.key`). */
  byMessage: ReadonlyMap<string, MessageFiles>;
  /** The same, by the item that carried the last of their files. */
  byLast: ReadonlyMap<string, MessageFiles>;
  save(message: MessageFiles): void;
};
const SavingContext = createContext<Saving | null>(null);
/** How the last save of each message's files ended, by its key. */
const EndsContext = createContext<ReadonlyMap<string, string>>(new Map());

export function MessageFilesProvider({
  taskKey,
  items,
  messages,
  announce,
  children,
}: {
  taskKey: string;
  items: readonly TranscriptItem[];
  /** The conversation's messages with files (`messageFiles`). */
  messages: readonly MessageFiles[];
  announce: (text: string) => void;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const [ends, setEnds] = useState<ReadonlyMap<string, string>>(new Map());
  /** The files being saved now, by id. */
  const running = useRef(new Set<string>());
  // The connection these messages were drawn from: files are read only while the host has it.
  const shown = useMemo(() => {
    void items;
    return shownStamp(bridge.getState().connection);
  }, [bridge, items]);
  const save = useCallback(
    (message: MessageFiles) => {
      const say = (words: string | null) => {
        setEnds((all) => {
          const next = new Map(all);
          if (words === null) next.delete(message.key);
          else next.set(message.key, words);
          return next;
        });
        if (words !== null) announce(words);
      };
      const files = filesNow(message.files, items);
      const ids = files.flatMap((file) => file.artifactId ?? []);
      if (ids.some((id) => running.current.has(id))) return say(STILL_SAVING);
      say(null);
      for (const id of ids) running.current.add(id);
      void saveMessageFiles(bridge, taskKey, files, shown)
        .then(say)
        .finally(() => {
          for (const id of ids) running.current.delete(id);
        });
    },
    [bridge, taskKey, items, shown, announce],
  );
  const saving = useMemo(
    () => ({
      byMessage: new Map(messages.map((message) => [message.key, message])),
      byLast: new Map(messages.map((message) => [message.last, message])),
      save,
    }),
    [messages, save],
  );
  return (
    <SavingContext.Provider value={saving}>
      <EndsContext.Provider value={ends}>{children}</EndsContext.Provider>
    </SavingContext.Provider>
  );
}

/** The files a message's menu saves, and the press that does; null where it has none. */
export function useMessageFiles(key: string): { count: number; save: () => void } | null {
  const saving = useContext(SavingContext);
  const message = saving?.byMessage.get(key);
  const save = saving?.save;
  return useMemo(
    () => (message && save ? { count: message.files.length, save: () => save(message) } : null),
    [message, save],
  );
}

/** Under the last of a message's files: how the save its menu made ended. */
export function FilesSaved({ itemId }: { itemId: string }) {
  const message = useContext(SavingContext)?.byLast.get(itemId);
  const words = useContext(EndsContext).get(message?.key ?? "");
  if (!words) return null;
  return (
    <p className="msg-caption" data-testid="files-saved">
      {words}
    </p>
  );
}
