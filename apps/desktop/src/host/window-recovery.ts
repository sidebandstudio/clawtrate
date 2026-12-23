// A window's session and its unanswered import starts belong to the document. A reload keeps
// the window's contents and id. A navigation within the document keeps the session too.
import { createStartRecovery, type StartRecovery } from "@clawtrate/engine-client";

type DocumentEnd = "did-navigate" | "render-process-gone" | "destroyed";

export type WindowContents = {
  on(event: DocumentEnd, listener: () => void): unknown;
  off(event: DocumentEnd, listener: () => void): unknown;
};

export function windowRecovery(contents: WindowContents, release: () => void): StartRecovery {
  const recovery = createStartRecovery();
  const end = () => {
    contents.off("did-navigate", end);
    contents.off("render-process-gone", end);
    contents.off("destroyed", end);
    recovery.newDocument();
    release();
  };
  contents.on("did-navigate", end);
  contents.on("render-process-gone", end);
  contents.on("destroyed", end);
  return recovery;
}
