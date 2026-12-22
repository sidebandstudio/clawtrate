// The sites a bot's reply links (#4314): for each web link its words draw, the host the browser
// would go to, named as an address bar names it. Read from the address alone: nothing is fetched
// or looked up, and the link's words never name the site.

/** The most sites one reply names in cards. A reply linking more is a list of sources. */
export const MAX_LINK_SITES = 3;

/** The longest name a card shows whole, about a phone's width; a longer one drops its first parts. */
const MAX_SHOWN = 46;

/** A web link as a reply draws it: its address, and the words it is drawn with. */
export type DrawnLink = { href: string; words: string };

export type LinkSite = {
  /** The first link to this site that gets a card, exactly as its words draw it. */
  href: string;
  /** The site in ASCII, with its port: one card for each. */
  key: string;
  /** The site's whole name, with its port. */
  full: string;
  /** What the card shows: the whole name, or its last parts after "…." when it is long. */
  shown: string;
};

/**
 * The cards of a reply's web links, in their order, one for each site. A link whose words
 * already show its site gets none: the card would say the same again. In a reply linking more
 * than `MAX_LINK_SITES` sites only a link whose words name another site than its own gets one.
 */
export function sitesOf(links: readonly DrawnLink[]): LinkSite[] {
  const all = links.flatMap(({ href, words }) => {
    const site = siteOf(href);
    return site ? [{ site, words: words.trim().toLowerCase() }] : [];
  });
  const many = new Set(all.map(({ site }) => site.key)).size > MAX_LINK_SITES;
  const cards = new Map<string, LinkSite>();
  for (const { site, words } of all)
    if (!showsSite(words, site) && !cards.has(site.key) && (!many || namesAnother(words, site)))
      cards.set(site.key, site);
  return [...cards.values()];
}

/**
 * Whether a link's words show its site themselves: they start with it, after `http://` or
 * `https://` at most, and there it ends or the address goes on. A site at an unusual port is shown
 * with that port; the usual one may stand there or not.
 */
function showsSite(words: string, site: LinkSite): boolean {
  const start = words.replace(/^https?:\/\//, "");
  if (!start.startsWith(site.full) || /\p{Bidi_Control}/u.test(words)) return false;
  let rest = start.slice(site.full.length);
  const usual = /^https:/i.test(site.href) ? ":443" : ":80";
  if (!/:\d+$/.test(site.full) && rest.startsWith(usual)) rest = rest.slice(usual.length);
  return rest === "" || /^[/?#]/.test(rest);
}

/**
 * Whether a link's words hold a site's name or an IP address that is neither its own nor a name
 * its own is part of, read as they look: without characters that don't show, and with the signs
 * drawn as a dot as dots.
 */
function namesAnother(words: string, site: LinkSite): boolean {
  const own = site.full.replace(/:\d+$/, "");
  const text = words.replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/[。．｡․]/g, ".");
  for (const address of text.match(/\[[\da-f:.]+\]/g) ?? []) {
    const named = siteOf(`http://${address}`);
    if (named !== null && named.full !== own) return true;
  }
  return text.split(/[^\p{L}\p{N}.-]+/u).some((word) => {
    const labels = word.split(".").filter((label) => label !== "" && label !== "www");
    const name = labels.join(".");
    return (
      labels.length > 1 &&
      (/^\p{L}[\p{L}\p{N}-]+$/u.test(labels.at(-1)!) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name)) &&
      own !== name &&
      !own.endsWith(`.${name}`)
    );
  });
}

/**
 * The site a link goes to: an `http` or `https` address's host as the URL parser reads it, after
 * any user name and password, lower case, without one final dot, with a port other than the
 * scheme's own. Null for any other address.
 */
export function siteOf(href: string): LinkSite | null {
  if (!/^https?:\/\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.$/, "");
  if (host === "") return null;
  const port = url.port === "" ? "" : `:${url.port}`;
  const name = shownHost(host);
  return { href, key: host + port, full: name + port, shown: endOf(name) + port };
}

/**
 * A host in ASCII as it is shown: each `xn--` label in its own letters, unless one of them could
 * be taken for something else (`readable`); then the whole host stays in ASCII.
 */
function shownHost(host: string): string {
  const labels = host.split(".");
  // Under an ending in other letters, a name of letters that look Latin is that language's own.
  const latinEnd = !labels.at(-1)!.startsWith("xn--");
  const shown: string[] = [];
  for (const label of labels) {
    const letters = label.startsWith("xn--") ? decodePunycode(label.slice(4)) : label;
    if (letters === null) return host;
    if (letters !== label && (!readable(letters) || (latinEnd && LOOKS_LATIN.test(letters))))
      return host;
    shown.push(letters);
  }
  return shown.join(".");
}

/** Cyrillic, Greek and Armenian letters drawn as Latin ones are, with digits and the hyphen. */
const LOOKS_LATIN = /^[-0-9аысԁеԍһіюјӏорԗԛѕԝхуъьҽпгѵѡαικνρυωηοτագզէլհյոսւօ]+$/u;

/** Letters, their marks and digits: no space, no sign drawn as a dot or a slash, no emoji. */
const LETTERS = /^[\p{L}\p{M}\p{N}-]+$/u;

/** What doesn't show, or is drawn onto the letter before it, whatever that letter's script. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Script=Inherited}]/u;

/**
 * Phonetic and historic Latin letters, many drawn as an everyday one or as a sign: "ɡ" as "g", "ꞏ"
 * as a dot. A few everyday spellings, such as a Turkish "ı", are given up with them.
 */
const ODD_LATIN =
  /[\u0131\u0237\u01c0-\u01c3\u0250-\u0258\u025a-\u02af\u1d00-\u1dbf\u2c60-\u2c7f\ua720-\ua7ff\uab30-\uab6f\u{10780}-\u{107bf}\u{1d6a4}\u{1d6a5}\u{1df00}-\u{1dfff}]/u;

/** Scripts a label may be in; a letter in none of them is a script of its own. */
const SCRIPTS = [
  "Latin",
  "Greek",
  "Cyrillic",
  "Armenian",
  "Hebrew",
  "Arabic",
  "Syriac",
  "Thaana",
  "Devanagari",
  "Bengali",
  "Gurmukhi",
  "Gujarati",
  "Oriya",
  "Tamil",
  "Telugu",
  "Kannada",
  "Malayalam",
  "Sinhala",
  "Thai",
  "Lao",
  "Tibetan",
  "Myanmar",
  "Georgian",
  "Hangul",
  "Ethiopic",
  "Khmer",
  "Mongolian",
  "Hiragana",
  "Katakana",
  "Bopomofo",
  "Han",
].map((name) => ({ name, letters: new RegExp(`^\\p{Script_Extensions=${name}}$`, "u") }));

/** Scripts one word is written in together, in Japanese, Chinese and Korean. */
const TOGETHER = [
  ["Han", "Hiragana", "Katakana"],
  ["Han", "Bopomofo"],
  ["Han", "Hangul"],
];

/** Whether a label's letters all show, and are of one script or of scripts written together. */
function readable(label: string): boolean {
  if (!LETTERS.test(label) || HIDDEN.test(label) || ODD_LATIN.test(label)) return false;
  const scripts = new Set<string>();
  for (const letter of label)
    if (!/[-0-9]/.test(letter))
      scripts.add(SCRIPTS.find(({ letters }) => letters.test(letter))?.name ?? letter);
  return (
    scripts.size === 1 ||
    TOGETHER.some((together) => [...scripts].every((script) => together.includes(script)))
  );
}

/**
 * A long name's last parts, after "….": as many whole ones as fit, and never fewer than its
 * registered name (its last two, or three under a country's short second level such as `co.uk`),
 * which wraps when it is longer than the line. The dot says the first part shown is whole.
 */
function endOf(name: string): string {
  if ([...name].length <= MAX_SHOWN) return name;
  const labels = name.split(".");
  const second = labels.at(-2) ?? "";
  let from =
    labels.length -
    (labels.length > 2 && [...second].length <= 3 && [...labels.at(-1)!].length === 2 ? 3 : 2);
  if (from <= 0) return name;
  const cutAt = (at: number) => `….${labels.slice(at).join(".")}`;
  while (from > 1 && [...cutAt(from - 1)].length <= MAX_SHOWN) from--;
  return cutAt(from);
}

// RFC 3492's decoding, for the part of an `xn--` label after its prefix. Null when it isn't valid,
// or when every letter is a plain one, which never needs the prefix.
const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const MOST = 0x7fffffff;

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / 700) : Math.floor(delta / 2);
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + 38));
}

function digitOf(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x16;
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  return BASE;
}

function decodePunycode(input: string): string | null {
  const output: number[] = [];
  const dash = input.lastIndexOf("-");
  const basic = dash < 0 ? 0 : dash;
  for (let j = 0; j < basic; j++) {
    const code = input.charCodeAt(j);
    if (code >= 0x80) return null;
    output.push(code);
  }
  let n = 0x80;
  let bias = 72;
  let i = 0;
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length;) {
    const before = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      if (index >= input.length) return null;
      const digit = digitOf(input.charCodeAt(index++));
      if (digit >= BASE || digit > Math.floor((MOST - i) / w)) return null;
      i += digit * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      if (w > Math.floor(MOST / (BASE - t))) return null;
      w *= BASE - t;
    }
    const length = output.length + 1;
    bias = adapt(i - before, length, before === 0);
    if (Math.floor(i / length) > MOST - n) return null;
    n += Math.floor(i / length);
    i %= length;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    output.splice(i++, 0, n);
  }
  return output.length === basic ? null : String.fromCodePoint(...output);
}
