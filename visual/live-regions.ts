// What the page's live regions say, for specs that check a screen reader hears a line once, or
// not at all. A region's words are recorded each time they change, and only then: a change
// elsewhere on the page records nothing, and the same words said again after the region was
// cleared are recorded again.
import type { Page } from "@playwright/test";

/** Records, from now on, each change of a live region's words. */
export async function watchLiveRegions(page: Page): Promise<void> {
  await page.evaluate(() => {
    const LIVE = '[aria-live], [role="status"], [role="alert"], [role="log"]';
    const said: string[] = [];
    const last = new WeakMap<Element, string>();
    for (const region of document.querySelectorAll(LIVE))
      last.set(region, region.textContent ?? "");
    (window as unknown as { said: string[] }).said = said;
    new MutationObserver((changes) => {
      const touched = new Set<Element>();
      for (const change of changes) {
        const at = change.target instanceof Element ? change.target : change.target.parentElement;
        const region = at?.closest(LIVE);
        if (region) touched.add(region);
        // A region drawn whole, with its words, at once.
        for (const node of change.addedNodes)
          if (node instanceof Element)
            for (const each of [node, ...node.querySelectorAll(LIVE)])
              if (each.matches(LIVE)) touched.add(each);
      }
      for (const region of touched) {
        const words = region.textContent ?? "";
        if (words === (last.get(region) ?? "")) continue;
        last.set(region, words);
        if (words.trim() !== "") said.push(words);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

/** Every line the live regions said since `watchLiveRegions`, in order. */
export const spokenLines = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { said: string[] }).said);
