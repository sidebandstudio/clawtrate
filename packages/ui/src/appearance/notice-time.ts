// How long Settings › Appearance's notice stays, unheld (#3360). Hovered or focused it stays; let
// go, its whole time starts again.

/** An ordinary notice: what was just done, with Undo after a delete. */
export const NOTICE_MS = 4_500;

/**
 * A refused Undo's notice: twice an ordinary one, to read why and make room for it (open another
 * theme's menu and delete it).
 */
export const REFUSED_NOTICE_MS = 10_000;
