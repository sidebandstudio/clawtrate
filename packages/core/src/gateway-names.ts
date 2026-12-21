// Names the person gives gateways on this device (docs/design/titlebar.md,
// section 4), keyed by the gateway's address and never sent to a gateway.

export const MAX_GATEWAY_NAME_CHARS = 40;
/** The longest address a name can be given to. Real gateway addresses are far shorter. */
export const MAX_NAMED_ADDRESS_CHARS = 2048;

/**
 * The address a name belongs to: scheme, host and port, and path without a
 * trailing slash. `URL` lowercases the host and drops a scheme's default port.
 */
export function gatewayAddress(url: string): string | null {
  try {
    const parsed = new URL(url);
    const address = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
    return address.length <= MAX_NAMED_ADDRESS_CHARS ? address : null;
  } catch {
    return null;
  }
}

/**
 * Text from elsewhere, a gateway or a bot, as one plain line of at most `max` characters: control
 * and format characters (bidirectional overrides and isolates, the zero-width space) and lone
 * surrogates become a space, runs of space one space, trimmed. Empty means none. The zero-width
 * joiner and non-joiner stay, as `bot-names.ts` keeps them: emoji sequences and some scripts need
 * them, and they can't reorder text. At either end of the line they join nothing, so they go. A
 * lone surrogate goes with the control characters: it would escape to six JSON characters, past
 * the two per character the host's worst case allows (`owners.ts`).
 */
export function cleanLine(raw: string, max: number): string {
  const line = edges(
    raw
      .replace(/(?:[\p{Cc}\p{Cs}\u2028\u2029]|(?!\p{Join_Control})\p{Cf})+/gu, " ")
      .replace(/\s+/g, " "),
  );
  return edges([...line].slice(0, max).join(""));
}

/** Without space or joiners at either end: a joiner there joins nothing. */
const edges = (text: string) => text.replace(/^[\s\p{Join_Control}]+|[\s\p{Join_Control}]+$/gu, "");

/** A gateway's name: one line, trimmed, at most `MAX_GATEWAY_NAME_CHARS` characters. Empty means no name. */
export function cleanGatewayName(raw: string): string {
  return cleanLine(raw, MAX_GATEWAY_NAME_CHARS);
}
