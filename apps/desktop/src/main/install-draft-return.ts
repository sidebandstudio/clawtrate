import type { DraftPlaceHost } from "@clawtrate/core";
import { CHAT_UPDATES, observeUpdates } from "./chat-updates.ts";

export async function installDraftReturn(
  directory: string,
  register: (file: DraftPlaceHost) => void,
) {
  return (
    (await observeUpdates(CHAT_UPDATES, async () => {
      const { draftPlaceFile } = await import("./draft-place.ts");
      register(draftPlaceFile(directory));
      return true;
    })) === true
  );
}
