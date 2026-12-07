// The reader's head when there is little room (#1370): one rule for every kind of file and any
// number of actions. Back, the name, its "i" and the whole-window button never fold, and the name
// keeps a readable width. As room runs out, the actions fold into one "More" menu, least used
// first: Copy, Download, Compare, Outline, Find, then for a PDF the page field (a deck's slide field
// too) and, last, the zoom. A folded page field shows in its row under the pages; folded zoom
// steps are items of the menu.

/** The narrowest the name is cut to before actions fold: about fourteen letters. */
export const NAME_MIN = 120;
/** What never folds besides the name: Back, the "i" and the whole-window button, with the gaps. */
export const HEAD_FIXED = 36 + 28 + 36 + 8;
/** The "More" button, when anything has folded. */
export const MORE_WIDTH = 36;

/** How soon an action folds: the lowest first. An action no list names folds before all of them. */
export const FOLD_ORDER: Readonly<Record<string, number>> = {
  copy: 10,
  download: 20,
  compare: 25,
  outline: 30,
  find: 40,
  page: 80,
  zoom: 90,
};

export type HeadAction = { id: string; width: number };

/**
 * Which actions stay in the head of `width` pixels, in their own order, and which fold into
 * "More": the least used fold first until what is left fits beside the name's minimum and, when
 * anything folded, the More button.
 */
export function foldHead(
  actions: readonly HeadAction[],
  width: number,
): { shown: string[]; folded: string[] } {
  const room = Math.max(0, width - HEAD_FIXED - NAME_MIN);
  const total = actions.reduce((sum, each) => sum + each.width, 0);
  if (total <= room) return { shown: actions.map((each) => each.id), folded: [] };
  const byUse = [...actions].sort((a, b) => (FOLD_ORDER[a.id] ?? 0) - (FOLD_ORDER[b.id] ?? 0));
  const folded = new Set<string>();
  let left = total;
  for (const action of byUse) {
    if (left + MORE_WIDTH <= room) break;
    folded.add(action.id);
    left -= action.width;
  }
  return {
    shown: actions.filter((each) => !folded.has(each.id)).map((each) => each.id),
    folded: byUse.filter((each) => folded.has(each.id)).map((each) => each.id),
  };
}
