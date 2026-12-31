import type { DraftPlaceHost } from "@clawtrate/core";
import { ipcRenderer } from "electron";
import { CHAT_UPDATES } from "../main/chat-updates.ts";

/** Only the desktop document's own place, stamped on the same connection as its commands. */
export const draftPlace = CHAT_UPDATES
  ? (origin: () => string | undefined): DraftPlaceHost => ({
      take: () => ipcRenderer.invoke("clawtrate:draft-place:take"),
      save: (place) => ipcRenderer.invoke("clawtrate:draft-place:save", place, origin()),
    })
  : undefined;
