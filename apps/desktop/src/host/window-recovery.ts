// A desktop window's starts of bringing bots over whose answer never came belong to the document
// it shows: a reload, or any other document its top frame commits, keeps the window's session but
// not them, with any start still on its way. A navigation within the document keeps them.
import { createStartRecovery, type StartRecovery } from "@clawtrate/engine-client";

/** What of a window's contents this needs: its top frame's commits, and its end. */
export type WindowContents = {
  on(event: "did-navigate", listener: () => void): unknown;
  off(event: "did-navigate", listener: () => void): unknown;
  once(event: "destroyed", listener: () => void): unknown;
};

export function windowRecovery(contents: WindowContents): StartRecovery {
  const recovery = createStartRecovery();
  const newDocument = () => recovery.newDocument();
  contents.on("did-navigate", newDocument);
  contents.once("destroyed", () => {
    contents.off("did-navigate", newDocument);
    recovery.newDocument();
  });
  return recovery;
}
