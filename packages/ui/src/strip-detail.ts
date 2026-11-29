// The gateway's own message behind the status strip's "Gateway's message" disclosure
// (`DiscoveryState.detail`), as the strip shows it. Pure, so the desktop's strip and the
// iPhone's share it.

/** The most of the gateway's message the strip shows. */
export const DETAIL_SHOWN_CHARS = 600;

/** The gateway's message as plain text: no control characters, spaces collapsed, bounded. */
export function detailText(detail: string): string {
  const plain = detail
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plain.length > DETAIL_SHOWN_CHARS
    ? `${plain.slice(0, DETAIL_SHOWN_CHARS - 1).trimEnd()}…`
    : plain;
}
