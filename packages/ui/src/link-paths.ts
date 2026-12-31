// Where a link that opens nothing in the app goes, in words: a file's path, an email address or a
// phone number, for the chat, its Copy and the iPhone.

export const FILE_LINK = "clawtrate://file/";
const PATH = /^(?:file:|sandbox:|[a-z]:[/\\]|(?:~|\.\.?)?[/\\])/i;
const FILE_WITH_LINE = /^[^/?#:]+?\.[a-z0-9]{1,16}:\d+(?:-\d+)?(?:[?#].*)?$/i;
const LINE_ANCHOR = /^#L(\d+)(?:-L?(\d+))?$/i;
/** Read from the last space on: from each "?" in turn, a long run of them takes seconds. */
const TRAILING_QUERY_FRAGMENT = /^((?:[^]*\s)?[^\s?#]*)(?:\?[^\s#]*)?(?:#(\S*))?$/;

const lineOf = (fragment: string): string => {
  const match = LINE_ANCHOR.exec(fragment);
  return match ? (match[2] ? `:${match[1]}-${match[2]}` : `:${match[1]}`) : "";
};

function stripFileScheme(url: string): string {
  if (/^file:\/\/\/(?=[a-z]:[/\\])/i.test(url)) return url.slice("file:///".length);
  if (/^file:\/\/localhost(?=\/)/i.test(url)) return url.slice("file://localhost".length);
  if (/^file:\/\//i.test(url)) return url.slice("file://".length);
  if (/^file:/i.test(url)) return url.slice("file:".length);
  return url;
}

/** A machine path, or a relative file such as report.docx or out/report.docx. */
export function isFileLink(url: string): boolean {
  if (url.startsWith(FILE_LINK) || PATH.test(url) || FILE_WITH_LINE.test(url)) return true;
  if (/^(?:[#?]|[a-z][\w+.-]*:)/i.test(url)) return false;
  return /(?:[/\\]|\.[a-z0-9]{1,16}$)/i.test(url.split(/[?#]/, 1)[0]!);
}

/**
 * The path shown beside an unhanded file link's label: `file://` stripped, any `?…` query and any
 * non-line `#…` fragment dropped, and `#L42` / `#L42-L50` written as `:42` / `:42-50`. Empty for
 * an internal `clawtrate://file/` reference.
 */
export function fileLinkPath(url: string): string {
  if (url.startsWith(FILE_LINK)) return "";
  const stripped = stripFileScheme(url);
  const hash = stripped.indexOf("#");
  const beforeHash = hash === -1 ? stripped : stripped.slice(0, hash);
  const line = hash === -1 ? "" : lineOf(stripped.slice(hash));
  const query = beforeHash.indexOf("?");
  const base = query === -1 ? beforeHash : beforeHash.slice(0, query);
  if (!base) return "";
  try {
    return decodeURI(base) + line;
  } catch {
    return base + line;
  }
}

/** Whether a link's label already is the path or ends with it. */
export function labelHasPath(label: string, path: string): boolean {
  if (!path) return true;
  const clean = stripFileScheme(label.trim()).replace(
    TRAILING_QUERY_FRAGMENT,
    (_, words: string, fragment?: string) => words + (fragment ? lineOf(`#${fragment}`) : ""),
  );
  if (!clean) return false;
  const candidates = path.startsWith("./") ? [path, path.slice(2)] : [path];
  return candidates.some((candidate) => {
    if (!candidate) return false;
    if (clean === candidate) return true;
    if (!clean.endsWith(candidate)) return false;
    const before = clean[clean.length - candidate.length - 1]!;
    return !/[\w.-]/.test(before);
  });
}

/**
 * What stands after the words of a link that isn't to the web, so where it goes can be read and
 * copied: a file's path, an email address or a phone number. Null when the words say it already, and for an
 * address the chat shows nothing of.
 */
export function addressBeside(url: string, label: string): string | null {
  if (isFileLink(url)) {
    const path = fileLinkPath(url);
    return labelHasPath(label, path) ? null : path;
  }
  if (/^tel:/i.test(url)) {
    const number = url.slice("tel:".length);
    const digits = (text: string) => text.replace(/\D/g, "");
    // However the words space it, and also where they leave out the country's code.
    return digits(label).length > 5 && digits(number).endsWith(digits(label)) ? null : number;
  }
  if (!/^(?:mailto|ircs?|xmpp):/i.test(url)) return null;
  const address = url.replace(/^mailto:/i, "");
  return address === label.replace(/^mailto:/i, "") ? null : address;
}
