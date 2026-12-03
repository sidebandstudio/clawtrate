// The desktop's own lock on a bot's page drawn in a frame (docs/design/work-pane.md,
// "Drawing a bot's HTML"). The app's window has no frames of its own: the only frames in it
// are pages a bot handed over. So the session refuses every request for a frame's document and
// every request a frame makes, whatever its address, before the page's own policy and the
// app page's policy are even asked.

/** What of a request this lock reads: its kind, and the frame that made it. */
export type RequestFrom = {
  resourceType: string;
  /** Electron's requesting frame; null once that frame has gone or navigated away. */
  frame?: { readonly parent: unknown } | null;
};

/** Whether a request is a frame's document, or comes from inside a frame: refused. */
export function fromFramedPage(details: RequestFrom): boolean {
  if (details.resourceType === "subFrame") return true;
  try {
    return details.frame != null && details.frame.parent !== null;
  } catch {
    // A frame that can no longer be read (disposed) can't be told from a framed page.
    return true;
  }
}
