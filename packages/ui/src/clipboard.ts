// Copying has to work where the preview is actually used: plain http from
// another machine, which is not a secure context, so `navigator.clipboard`
// is missing there.

export type CopyResult = "copied" | "manual";

function copyWithSelection(text: string): boolean {
  // Selecting moves focus to the helper; it goes back after, so a keyboard user stays on the button.
  const before = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (before instanceof HTMLElement) before.focus();
  }
}

/** A copy of both forms through the page's own copy event, where the async clipboard isn't. */
function copyWithEvent(text: string, html: string): boolean {
  if (typeof document === "undefined") return false;
  // Copied only if this listener put both forms: a copy the page wasn't given leaves nothing.
  let put = false;
  const take = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", html);
    event.preventDefault();
    event.stopImmediatePropagation();
    put = true;
  };
  document.addEventListener("copy", take, { capture: true });
  try {
    return document.execCommand("copy") && put;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", take, { capture: true });
  }
}

/**
 * Copy text, falling back to a selection copy; "manual" means the user must press the shortcut.
 * With `html`, its clean form goes beside it (`rich-copy.ts`), and a pasting app that reads HTML
 * keeps the text's form; without it, only the text, exactly as ever.
 */
export async function copyText(text: string, html?: string | null): Promise<CopyResult> {
  if (html != null) {
    // The copy event's own data first: it lands at once, as the plain copy does, and needs no
    // secure context; the async clipboard where the page may not copy so.
    if (copyWithEvent(text, html)) return "copied";
    if (
      globalThis.isSecureContext &&
      navigator.clipboard?.write &&
      typeof ClipboardItem !== "undefined"
    ) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([text], { type: "text/plain" }),
            "text/html": new Blob([html], { type: "text/html" }),
          }),
        ]);
        return "copied";
      } catch {
        // Permission denied or document not focused; the plain text alone, below.
      }
    }
  }
  if (globalThis.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return "copied";
    } catch {
      // Permission denied or document not focused; try the fallback.
    }
  }
  return copyWithSelection(text) ? "copied" : "manual";
}

/** Select an element's text so the user can copy it with the keyboard. */
export function selectContents(element: Element): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
