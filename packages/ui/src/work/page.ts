// A page a bot hands over (an HTML file), made into the document its frame draws
// (docs/design/work-pane.md, "Drawing a bot's HTML"). The page is untrusted. It is
// parsed with `DOMParser`, whose document has no window: it runs no script and
// loads nothing. Then everything that runs, loads, navigates, submits or downloads
// is taken out, and the frame's own policy goes first in its head. This cleaning
// is one lock of several, not the only one: the frame is `sandbox=""` (`PageFrame`),
// the app's page refuses every framed address (`frame-src 'none'`), and the
// desktop app refuses every request a framed page makes.

/**
 * The framed document's own policy: nothing from anywhere, only what the document
 * holds (its inline styles, and pictures, media and fonts as `data:` addresses).
 */
export const PAGE_POLICY =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/**
 * The most work the cleaning of one page's styles may take: characters looked at, over all its
 * `style` attributes and elements (2 MiB of them, twice the most of a page that is drawn). Each
 * character is looked at once, so a page of a size that is drawn stays well inside it; one that
 * spends it is not drawn, and says so.
 */
export const MAX_PAGE_CLEAN_WORK = 2_097_152;

/** Elements taken out whole: each runs, loads, frames or redirects. */
const REMOVED = [
  "script",
  // A template's content is a tree of its own that the cleaning's selectors don't reach, and a
  // declarative shadow root would put it in the page: taken out, content and all.
  "template",
  "base",
  "meta[http-equiv]",
  "link",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "fencedframe",
  // SVG's animations can set an address after the cleaning has looked.
  "animate",
  "set",
  "animateMotion",
  "animateTransform",
].join(",");

/** Attributes whose value is an address. Kept only for a `data:` address or a fragment. */
const ADDRESSES = new Set([
  "src",
  "href",
  "xlink:href",
  "action",
  "formaction",
  "poster",
  "data",
  "background",
  "cite",
  "longdesc",
  "lowsrc",
  "dynsrc",
  "manifest",
  "codebase",
  "archive",
  "usemap",
  "itemtype",
]);

/** Attributes taken out whatever their value: each names more than one address, or acts. */
const DROPPED = new Set(["srcset", "imagesrcset", "ping", "download", "target", "formtarget"]);

/** The work left for one page's cleaning: each character looked at takes one. */
export type Meter = { left: number };

/** Thrown when a page's cleaning has spent its work: the page is not drawn. */
class WorkSpent extends Error {}

/** Whether `text` has `word` at `at`, any case. */
const at = (text: string, index: number, word: string) =>
  text.length - index >= word.length &&
  text.slice(index, index + word.length).toLowerCase() === word;

/**
 * A style with every `@import` and every `url()` that isn't a `data:` address taken out (a
 * `url()` becomes `none`), in one pass: each character is looked at once and never again. A
 * `url(` that never closes takes the rest of the style with it; an `@import` takes everything
 * to its `;`. Escaped forms (`u\rl(`) are the frame policy's to refuse, not this.
 */
export function cleanStyle(css: string, meter: Meter): string {
  let out = "";
  let from = 0;
  let index = 0;
  const spend = (count: number) => {
    meter.left -= count;
    if (meter.left < 0) throw new WorkSpent();
  };
  while (index < css.length) {
    spend(1);
    const char = css.charCodeAt(index);
    // Only "@" and "u"/"U" can start what is taken out; anything else is passed over.
    if (char === 64 && at(css, index, "@import")) {
      out += css.slice(from, index);
      let end = index + 7;
      while (end < css.length && css.charCodeAt(end) !== 59) end++;
      spend(end - index);
      index = from = Math.min(end + 1, css.length);
      continue;
    }
    if ((char === 117 || char === 85) && at(css, index, "url(")) {
      out += css.slice(from, index);
      let end = index + 4;
      while (end < css.length && css.charCodeAt(end) !== 41) end++;
      spend(end - index);
      const inside = css
        .slice(index + 4, end)
        .trim()
        .replace(/^['"]/, "")
        .trimStart();
      out +=
        end < css.length && inside.toLowerCase().startsWith("data:")
          ? css.slice(index, end + 1)
          : "none";
      index = from = Math.min(end + 1, css.length);
      continue;
    }
    index++;
  }
  return out + css.slice(from);
}

const keptAddress = (value: string) => {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith("data:") || trimmed.startsWith("#");
};

/** A page made ready for its frame, or why it isn't drawn. */
export type PreparedPage =
  | { status: "ready"; srcdoc: string }
  /** Its styles spent `MAX_PAGE_CLEAN_WORK`. */
  | { status: "too-much-work" }
  /** Anything else that went wrong: this device can't draw it. */
  | { status: "failed" };

/**
 * The document a frame draws for a page: the page as `DOMParser` read it, cleaned, with
 * `PAGE_POLICY` first in its head. A link keeps its words and loses its address. It never
 * throws: whatever goes wrong ends here, as a page that isn't drawn.
 */
export function pageDocument(html: string, work = MAX_PAGE_CLEAN_WORK): PreparedPage {
  try {
    return { status: "ready", srcdoc: cleaned(html, { left: work }) };
  } catch (error) {
    return { status: error instanceof WorkSpent ? "too-much-work" : "failed" };
  }
}

function cleaned(html: string, meter: Meter): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of doc.querySelectorAll(REMOVED)) element.remove();
  // A form submits nowhere: its fields stay, in a box that is not a form.
  for (const form of doc.querySelectorAll("form")) {
    const box = doc.createElement("div");
    for (const name of ["id", "class", "style", "lang", "dir"]) {
      const value = form.getAttribute(name);
      if (value !== null) box.setAttribute(name, value);
    }
    // One at a time: a page may have more children than one call can take.
    while (form.firstChild) box.appendChild(form.firstChild);
    form.replaceWith(box);
  }
  for (const element of doc.querySelectorAll("*")) {
    const isLink = element.localName === "a" || element.localName === "area";
    for (const { name, value } of [...element.attributes]) {
      const lower = name.toLowerCase();
      if (
        lower.startsWith("on") ||
        DROPPED.has(lower) ||
        (isLink && (lower === "href" || lower === "xlink:href")) ||
        (ADDRESSES.has(lower) && !keptAddress(value))
      )
        element.removeAttribute(name);
      else if (lower === "style") element.setAttribute(name, cleanStyle(value, meter));
    }
  }
  for (const style of doc.querySelectorAll("style"))
    style.textContent = cleanStyle(style.textContent ?? "", meter);
  const policy = doc.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", PAGE_POLICY);
  doc.head.prepend(policy);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
