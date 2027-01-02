import type { DesktopNotifications, NotificationsSnapshot } from "@clawtrate/core";
import { useState } from "react";
import { systemNotificationWarning } from "./notify.ts";

export function SystemNotifications({
  snapshot,
  open,
}: {
  snapshot: NotificationsSnapshot;
  open: DesktopNotifications["openSystem"];
}) {
  const [failed, setFailed] = useState(false);
  // Only macOS and Windows have a page of their own the host can open (`open-system-notifications.ts`).
  const available =
    open !== undefined && (snapshot.platform === "darwin" || snapshot.platform === "win32");
  return (
    <>
      <span>{systemNotificationWarning(snapshot)}</span>{" "}
      {available && (
        <button
          type="button"
          className="button"
          onClick={async () => {
            setFailed(!(await open().catch(() => false)));
          }}
        >
          {snapshot.system === "failed" ? "Open notification settings" : "Turn on"}
        </button>
      )}
      {available && failed && (
        <span role="alert"> Clawtrate couldn't open notification settings on this device.</span>
      )}
    </>
  );
}
