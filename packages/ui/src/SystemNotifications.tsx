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
  const available = open && snapshot.platform !== "other";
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
