import { useSyncExternalStore } from "react";
import { useBridge } from "../../bridge.tsx";
import { RailNoticeLine } from "../../RailActions.tsx";
import { designerSession } from "./session.ts";

/** The window keeps this result until the person sees it, even if the window was in back. */
export function StudioNotice({ open }: { open(): void }) {
  const session = designerSession(useBridge());
  const result = useSyncExternalStore(session.subscribe, session.notice, session.notice);
  if (!result) return null;
  return (
    <RailNoticeLine
      studio
      notice={{
        text: result.text,
        tone: result.target ? "info" : "danger",
        action: {
          label: "Open",
          onSelect() {
            session.openNotice();
            open();
          },
        },
        ...(result.undo ? { second: { label: "Undo", undo: true, onSelect: result.undo } } : {}),
      }}
      dismiss={session.dismiss}
    />
  );
}
