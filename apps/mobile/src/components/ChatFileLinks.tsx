import type { TranscriptItem } from "@clawtrate/core";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Alert } from "react-native";
import { FileLinksContext, fileReference } from "../file-links.ts";
import { useRuntime } from "../runtime.ts";
import { handedOverFiles, type BotAttachment } from "../transcript.ts";
import type { FileOpening } from "./MessageFiles.tsx";
import { usePreview } from "./usePreview.ts";

/** Keeps a reply's link to a file of the chat open while the file's card is off screen. */
export function ChatFileLinks({
  taskKey,
  items,
  opening: { drawnOn, canLoad, onOpen },
}: {
  taskKey: string;
  items: readonly TranscriptItem[];
  opening: FileOpening;
}) {
  const { engine } = useRuntime();
  const links = useContext(FileLinksContext);
  const { error, open } = usePreview(taskKey, drawnOn, onOpen);
  const { gatewayId } = drawnOn;
  const files = useMemo(() => {
    const found = new Map<string, BotAttachment>();
    if (!engine || !canLoad || gatewayId === null) return found;
    for (const file of items.flatMap(handedOverFiles))
      if (file.artifactId !== null)
        found.set(fileReference(gatewayId, taskKey, file.artifactId), file);
    return found;
  }, [engine, canLoad, gatewayId, taskKey, items]);
  const now = useRef({ files, open });
  useLayoutEffect(() => {
    now.current = { files, open };
  });
  // Every reply that can be selected is read again when the links change, so not for each new row.
  const references = [...files.keys()].join("\n");
  useEffect(() => {
    const opens = references.split("\n").filter(Boolean);
    links?.hold(
      new Map(
        opens.map((reference) => [
          reference,
          () => now.current.open(now.current.files.get(reference)!),
        ]),
      ),
    );
  }, [links, references]);
  // Its card, which would say so, is off screen.
  useEffect(() => {
    if (error) Alert.alert(error.note);
  }, [error]);
  return null;
}
