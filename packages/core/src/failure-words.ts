// Words a refused or failed action says, which screens show and compare against.

/** Why forgetting a gateway was refused: another viewer chose a different one meanwhile. */
export const GATEWAY_CHANGED_MESSAGE = "The selected gateway changed. Choose again.";
/** What an open task says when its live updates couldn't be started, after the tries again. */
export const LIVE_UPDATES_NOT_STARTED = "Live updates for this task couldn't be started.";
/** Why a write stamped on an earlier connection target is not sent (`requireSameGateway`). */
export const CONNECTION_CHANGED =
  "The connection changed since this screen was read, so nothing was sent. Look again, then try again.";
/** Why a client with `adminOnRequest` asks for admin only at a protected address. */
export const ADMIN_NEEDS_PROTECTED = "Admin access needs an encrypted address.";
