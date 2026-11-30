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

/** Elements taken out whole: each runs, loads, frames or redirects. */
const REMOVED = [
  "script",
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

/** In a style: an `@import`, or a `url()` that isn't a `data:` address. Escaped forms are the policy's. */
const STYLE_IMPORT = /@import[^;]*;?/gi;
const STYLE_URL = /url\(\s*(['"]?)(?!\s*data:)[^)]*\)/gi;
const cleanStyle = (css: string) => css.replace(STYLE_IMPORT, "").replace(STYLE_URL, "none");

const keptAddress = (value: string) => {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith("data:") || trimmed.startsWith("#");
};

/**
 * The document a frame draws for a page: the page as `DOMParser` read it, cleaned, with
 * `PAGE_POLICY` first in its head. A link keeps its words and loses its address.
 */
export function pageDocument(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of doc.querySelectorAll(REMOVED)) element.remove();
  // A form submits nowhere: its fields stay, in a box that is not a form.
  for (const form of doc.querySelectorAll("form")) {
    const box = doc.createElement("div");
    for (const name of ["id", "class", "style", "lang", "dir"]) {
      const value = form.getAttribute(name);
      if (value !== null) box.setAttribute(name, value);
    }
    box.append(...form.childNodes);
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
      else if (lower === "style") element.setAttribute(name, cleanStyle(value));
    }
  }
  for (const style of doc.querySelectorAll("style"))
    style.textContent = cleanStyle(style.textContent ?? "");
  const policy = doc.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", PAGE_POLICY);
  doc.head.prepend(policy);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
