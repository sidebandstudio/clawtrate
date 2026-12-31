import { APP_ID } from "./identity.ts";

/** Only the host picks a destination. Windows exposes the list of notification senders. */
export async function openSystemNotifications(
  platform: string,
  open: (url: string) => Promise<void>,
): Promise<boolean> {
  const url =
    platform === "darwin"
      ? `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${APP_ID}`
      : platform === "win32"
        ? "ms-settings:notifications"
        : null;
  if (!url) return false;
  try {
    await open(url);
    return true;
  } catch {
    return false;
  }
}
