import { APP_ID } from "./identity.ts";
import { runUpdatePowerShell } from "./private-update-directory.ts";

// Electron 45.7 uses the notification id as the toast tag and "Notifications" as the default group.
// Its static Notification.remove works only on macOS. Ask Windows once for the whole removal.
export function removeWindowsToasts(tags: string[]): void {
  void runUpdatePowerShell(
    `$history = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]::History
foreach ($tag in $env:CLAWTRATE_TOAST_TAGS.Split(',')) {
  $history.Remove($tag, 'Notifications', $env:CLAWTRATE_APP_ID)
}`,
    { CLAWTRATE_APP_ID: APP_ID, CLAWTRATE_TOAST_TAGS: tags.join(",") },
    5000,
  ).catch(() => {
    // The ordinary close still applies if Windows doesn't allow access to history.
  });
}
