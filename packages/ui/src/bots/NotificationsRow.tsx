// A bot's Notifications switch (docs/design/notifications.md, sections 5 and 6): on for every bot,
// kept on this device. Shown only where the host shows system notifications (the desktop app).
// The system's answer, when it has them off for Clawtrate, is a mark beside the name and words
// behind the "i".

import type { NotificationsSnapshot } from "@clawtrate/core";
import { useState } from "react";
import { useBridge } from "../bridge.tsx";
import { WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { notificationsNote, useNotificationsSnapshot } from "../notify.ts";

export function NotificationsSwitch({
  botId,
  snapshot,
  error,
  onToggle,
}: {
  botId: string;
  snapshot: NotificationsSnapshot;
  error: string | null;
  onToggle: (on: boolean) => void;
}) {
  const on = !snapshot.off.includes(botId);
  const systemOff = snapshot.system === "off";
  return (
    <>
      <h3 className="b-tabgroup">Notifications</h3>
      <div className="facts b-notify" data-testid="bot-notifications">
        <div>
          <span className="b-notify-name">
            <span id="bot-notify-label">Notifications</span>
            {systemOff && <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />}
            <InfoTip id="bot-notify-note" about="Notifications" />
          </span>
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={on}
            aria-labelledby="bot-notify-label"
            aria-describedby="bot-notify-note"
            onClick={() => onToggle(!on)}
          />
        </div>
      </div>
      <InfoCard id="bot-notify-note">{notificationsNote(snapshot)}</InfoCard>
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function NotificationsRow({
  botId,
  name,
  announce,
}: {
  botId: string;
  name: string;
  announce: (text: string) => void;
}) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const [error, setError] = useState<{ botId: string; text: string } | null>(null);
  if (!host || !snapshot) return null;
  return (
    <NotificationsSwitch
      botId={botId}
      snapshot={snapshot}
      error={error?.botId === botId ? error.text : null}
      onToggle={(on) => {
        setError(null);
        void host.setBot(botId, on).then(
          () => announce(on ? `Notifications on for ${name}` : `Notifications off for ${name}`),
          (failure: unknown) =>
            setError({
              botId,
              text: `Couldn't keep this: ${failure instanceof Error ? failure.message : String(failure)}`,
            }),
        );
      }}
    />
  );
}
