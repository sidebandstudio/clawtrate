/** The most of the gateway's own words kept for one check. */
export const MAX_HELP_WORDS_CHARS = 300;

/** What the gateway's mask keeps of a stretch it hides: its first and last characters. */
const MASK_KEEPS_START = 6;
const MASK_KEEPS_END = 4;

/**
 * `text` with each of `secrets` replaced by `mark`, whole and as the gateway shortens it. The
 * gateway's redaction keeps only the first 6 and last 4 characters of a stretch that looks like
 * a vendor key, around "…" (`maskToken`, OpenClaw 2026.10.6), and that stretch can start inside
 * a credential or run past its end (#1944). So a piece of a secret's start just before an "…"
 * goes, and a piece of its end just after it; the "…" goes too when it stands inside the secret,
 * between the two, and stays otherwise, as it may mark where an excerpt was cut. Every match is
 * found in `text` as given, and matches that overlap or touch become one `mark`, so taking out
 * one secret, whole or a piece, never hides another. `more`: other [start, end) spans of `text`
 * to take out with them.
 */
export function scrubHeld(
  text: string,
  secrets: readonly string[],
  mark: string,
  more: readonly (readonly [number, number])[] = [],
): string {
  const spans = [...more, ...heldSpans(text, secrets)];
  if (spans.length === 0) return text;
  let out = "";
  let end = -1;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0]))
    if (from > end) {
      out += text.slice(Math.max(end, 0), from) + mark;
      end = to;
    } else end = Math.max(end, to);
  return out + text.slice(Math.max(end, 0));
}

/** The [start, end) spans of `text` that `scrubHeld` takes out for `secrets`. */
export function heldSpans(text: string, secrets: readonly string[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + 1)) {
      spans.push([at, at + secret.length]);
    }
  }
  if (secrets.length > 0) {
    for (let at = text.indexOf("…"); at >= 0; at = text.indexOf("…", at + 1))
      for (const secret of secrets) {
        let head = Math.min(at, secret.length - 1);
        while (head >= MASK_KEEPS_START && !text.endsWith(secret.slice(0, head), at)) head -= 1;
        let tail = secret.length - 1;
        while (tail >= MASK_KEEPS_END && !text.startsWith(secret.slice(-tail), at + 1)) tail -= 1;
        if (head >= MASK_KEEPS_START && tail >= MASK_KEEPS_END)
          spans.push([at - head, at + 1 + tail]);
        else if (head >= MASK_KEEPS_START) spans.push([at - head, at]);
        else if (tail >= MASK_KEEPS_END) spans.push([at + 1, at + 1 + tail]);
      }
  }
  return spans;
}

/**
 * Text the gateway sent, made safe to show behind the information button: control characters
 * and runs of space folded, anything that looks like a credential or a token (a known key
 * prefix, what follows `token`, `key`, `secret`, `password` or `authorization` and a colon or
 * an equals sign, a long run of letters and digits), a URL's sign-in part and a home folder taken
 * out, then cut. Null when
 * nothing is left. `secrets`: the credentials the client holds, taken out first.
 *
 * `addresses`, for words that leave this device (the AI troubleshooting prompt): also every
 * address and private name, `known` first (the gateway's address, its name on this device, its
 * and this device's ids), then IP addresses, emails, a URL's host, and a host name with a private
 * suffix or a common top-level domain. Loopback stays recognisable as such.
 */
export function gatewayWords(
  text: string | null | undefined,
  secrets: readonly string[] = [],
  addresses?: { known: readonly string[] },
): string | null {
  if (typeof text !== "string") return null;
  let out = scrubHeld(
    text,
    secrets.filter((secret) => secret.length >= 8),
    "[removed]",
  );
  if (addresses) out = withoutAddresses(out, addresses.known);
  out = out
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\/\/[^\s/@]+@/g, "//")
    .replace(/(?:\/Users|\/home|\/var\/home)\/[^\s/"'`]+/g, "~")
    .replace(/\/root(?=\/|\b)/g, "~")
    .replace(/[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s\\"'`]+/gi, "~")
    .replace(/\b(bearer|basic)\s+\S+/gi, "$1 [removed]")
    // A quoted value goes whole, spaces and all, to its closing quote (or to the end when it has
    // none); an unquoted one to the next space or separator.
    .replace(
      /\b((?:api[-_ ]?)?(?:token|key|secret|password|passwd|authorization|auth|credential)s?)(["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?|[^\s"',;]+)/gi,
      "$1$2[removed]",
    )
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{6,}/g, "[removed]")
    .replace(/[A-Za-z0-9+_=.-]{24,}/g, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
  if (!out) return null;
  const chars = Array.from(out);
  return chars.length > MAX_HELP_WORDS_CHARS
    ? `${chars.slice(0, MAX_HELP_WORDS_CHARS - 1).join("")}…`
    : out;
}

const LOOPBACK = "[loopback address]";
const ADDRESS = "[address]";
const isLoopback = (host: string) =>
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i.test(host);
const PRIVATE_SUFFIX = "local|lan|internal|intranet|home|corp|localdomain|home\\.arpa|ts\\.net";
const COMMON_TLD =
  "com|net|org|io|dev|ai|co|cloud|me|info|xyz|tech|site|online|us|uk|de|fr|ca|au|nl|eu|jp|in|biz";
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `gatewayWords`'s `addresses` pass: see there. */
function withoutAddresses(text: string, known: readonly string[]): string {
  let out = text;
  for (const name of [...known].sort((a, b) => b.length - a.length)) {
    // Loopback is no one's: the rules below keep it recognisable.
    if (name.trim().length < 3 || isLoopback(name)) continue;
    out = out.replace(new RegExp(`(?<![\\w-])${escaped(name)}(?![\\w-])`, "gi"), ADDRESS);
  }
  return (
    out
      .replace(/[^\s@<>"'`()[\]]+@[^\s@<>"'`()[\]]+\.[A-Za-z]{2,}/g, "[email]")
      .replace(
        /\b([a-z][a-z0-9+.-]*:\/\/)(\[[^\]\s]*\]|[^\s/?#:"'`]+)/gi,
        (_, scheme: string, host: string) => `${scheme}${isLoopback(host) ? LOOPBACK : ADDRESS}`,
      )
      .replace(/\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]/g, (host) =>
        isLoopback(host) ? LOOPBACK : ADDRESS,
      )
      // An IPv6 address: hex and colons with a "::" or at least three colons, so a time stays.
      .replace(/(?<![\w:.])[0-9A-Fa-f]*:[0-9A-Fa-f:]*:[0-9A-Fa-f]*(?![\w:])/g, (run) =>
        /[0-9A-Fa-f]/.test(run) && (run.includes("::") || run.split(":").length > 3)
          ? isLoopback(run)
            ? LOOPBACK
            : ADDRESS
          : run,
      )
      .replace(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?!\w|\.\d)/g, (host) =>
        isLoopback(host) ? LOOPBACK : ADDRESS,
      )
      .replace(/\blocalhost\b/gi, LOOPBACK)
      .replace(
        new RegExp(
          `\\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9-]+)*\\.(?:${PRIVATE_SUFFIX}|${COMMON_TLD})\\b`,
          "gi",
        ),
        ADDRESS,
      )
  );
}
