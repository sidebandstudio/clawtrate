// The note a gateway puts after a text it cut, which a cut reply's words end with.

/**
 * What the gateway puts after a text it cut to `maxChars` (OpenClaw 2026.10.6 and 2026.11.10,
 * `truncateChatHistoryText`), on a row it flags `truncated`.
 */
export const GATEWAY_CUT_NOTE = "\n...(truncated)...";
