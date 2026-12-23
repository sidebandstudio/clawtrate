// The files of a message between bots, on iPhone's Messaged and "Message from" cards. As on the
// desktop (`packages/ui/src/cards/MessageFiles.tsx`), once they were sent each opens and saves as a
// file a bot handed over does; when they never went, they are their names.

import type { MessageFile } from "@clawtrate/core";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import type { Attachment } from "../task-files.ts";
import { BotFiles } from "./BotFiles.tsx";
import { FileNames } from "./FileNames.tsx";

/** What opening a file of the chat takes, as its other files have it. */
export type FileOpening = {
  drawnOn: ShownStamp;
  canLoad: boolean;
  onOpen?: ((file: Attachment) => void) | undefined;
};

export function MessageFiles({
  files,
  taskKey,
  opening,
}: {
  files: readonly MessageFile[] | undefined;
  taskKey: string;
  opening: FileOpening | undefined;
}) {
  if (files === undefined || files.length === 0) return null;
  if (!opening || files.some((file) => file.artifactId === null))
    return <FileNames files={files} />;
  return (
    <BotFiles
      taskKey={taskKey}
      files={files}
      drawnOn={opening.drawnOn}
      canLoad={opening.canLoad}
      onOpen={opening.onOpen}
      onScreen
      fill
    />
  );
}
