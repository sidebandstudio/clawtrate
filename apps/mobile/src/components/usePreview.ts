import type { ChatFile } from "@clawtrate/core";
import { useContext, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, type Pressable } from "react-native";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { readFailedTitle } from "../../../../packages/ui/src/bots/knowledge-words.ts";
import { stampTime } from "../../../../packages/ui/src/format.ts";
import { readBotFile } from "../bot-files.ts";
import { watchMachine } from "../engine.ts";
import { ChatInFrontContext } from "../file-links.ts";
import { PREVIEW_WORDS } from "../host/preview.ts";
import { createViewer } from "../host/share.ts";
import { BOT_FILE_WORDS as W } from "../presentation/bot-files.ts";
import { samePreviewConnection } from "../presentation/document-previews.ts";
import { useRuntime } from "../runtime.ts";
import type { Attachment } from "../task-files.ts";

/**
 * Opening a row's files: beside the chat when `onOpen` is given, else read through core and shown
 * in the native preview, saying why when it can't be.
 */
export function usePreview(
  taskKey: string,
  drawnOn: ShownStamp,
  onOpen: ((file: Attachment) => void) | undefined,
) {
  const { send, client, previews, redact, handedFile } = useRuntime();
  // A row that has left the screen reads nothing more and opens no sheet. It is marked gone in
  // the commit that removes it (a layout effect's cleanup runs then, not after paint), and that
  // reaches a share waiting to be presented at once (`host/share.ts`).
  const inFront = useContext(ChatInFrontContext);
  const viewer = useRef(createViewer());
  useLayoutEffect(() => {
    if (!inFront) return;
    if (viewer.current.gone()) viewer.current = createViewer();
    const shown = viewer.current;
    return () => shown.leave();
  }, [inFront]);
  const active = useRef<ReturnType<typeof createViewer> | null>(null);
  const [reading, setReading] = useState(false);
  // Covered by another chat or Task details, a read under way opens nothing over it.
  useLayoutEffect(() => {
    if (inFront) return;
    active.current?.leave();
    active.current = null;
    setReading(false);
  }, [inFront]);
  const opener = useRef<ComponentRef<typeof Pressable>>(null);
  const [error, setError] = useState<{ note: string; retry: boolean } | null>(null);

  const open = (
    file: ChatFile,
    options?: {
      onTooLarge?: () => void;
      focusOnClose?: () => ComponentRef<typeof Pressable> | undefined;
    },
  ) => {
    const { artifactId, name } = file;
    if (!inFront || artifactId === null || active.current) return;
    if (onOpen)
      return onOpen({
        source: "attachment",
        artifactId,
        drawnOn,
        name,
        size: file.sizeBytes,
        mimeType: file.mimeType,
        ...(file.sentAt === undefined ? {} : { sentAt: file.sentAt }),
      });
    const row = viewer.current;
    const shown = createViewer();
    active.current = shown;
    const stopRow = row.whenGone(shown.leave);
    const source = { getState: client.store.get, subscribe: watchMachine(client.store) };
    const connection = source.getState().connection;
    const stopConnection = source.subscribe((state) => {
      if (!samePreviewConnection(connection, state.connection)) shown.leave();
    });
    const fail = (note: string, retry: boolean) => {
      if (shown.gone()) return;
      setError({ note, retry });
      AccessibilityInfo.announceForAccessibility(note);
    };
    setReading(true);
    setError(null);
    AccessibilityInfo.announceForAccessibility(W.reading);
    void readBotFile(send, source, drawnOn, taskKey, artifactId, shown.gone)
      .then(async (read) => {
        if (!read || shown.gone()) return;
        if (read.status === "too-large") {
          options?.onTooLarge?.();
          return fail(handedFile ? W.tooLargeToOpen : W.tooLarge, false);
        }
        if (read.status === "failed")
          return fail(redact(`${readFailedTitle(name)} ${read.message}`), read.retryable);
        const time = file.sentAt === undefined ? null : `Sent ${stampTime(file.sentAt)}`;
        const end = await previews.open(name, read.bytes, shown, time);
        if (end !== "closed") fail(PREVIEW_WORDS[end], end !== "unsupported");
        else if (!shown.gone()) {
          const target = options?.focusOnClose?.() ?? opener.current;
          if (target) AccessibilityInfo.sendAccessibilityEvent(target, "focus");
        }
      })
      .catch(() => fail(PREVIEW_WORDS.failed, true))
      .finally(() => {
        stopRow();
        stopConnection();
        if (active.current !== shown) return;
        active.current = null;
        if (!row.gone()) setReading(false);
      });
  };
  return { viewer, inFront, active, reading, opener, error, setError, open };
}
