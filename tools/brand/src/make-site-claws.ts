// Writes the website's Claws: every `<svg class="claw-art" data-choice="…">` in
// site/index.html and site/docs/index.html gets its resting pose, drawn from the
// shared avatar spec by the same code the pages use for the poses they act out
// (site/claw-draw.js, with the spec copy site/creatures.js). A page's markup names
// each Claw:
//
//   data-choice="clawling/dome/pair/even/green"   family, its parts in picker order, colour
//   data-wear="beanie"                            one of the spec's eight accessories
//   data-gaze="0.6 0.2" data-blink="800"          where it looks and when it first blinks
//
//   node tools/brand/src/make-site-claws.ts && pnpm exec prettier --write site/index.html site/docs/index.html
//
// Run `pnpm brand:creatures` first when the spec changed. The site never runs this.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PAGES = ["site/index.html", "site/docs/index.html"];

type Draw = {
  choiceOf: (text: string, wear?: string) => unknown;
  poseSvg: (choice: unknown, pose: string, gaze: number[], blink: number) => string;
};

function loadDraw(): Draw {
  const window: Record<string, unknown> = {};
  for (const file of ["site/creatures.js", "site/claw-draw.js"])
    new Function("window", readFileSync(join(ROOT, file), "utf8"))(window);
  return window.ClawDraw as Draw;
}

const attr = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? undefined;

export function siteClaws(html: string, draw: Draw = loadDraw()): string {
  return html.replace(
    /(<svg\b[^>]*\bdata-choice="[^"]*"[^>]*>)[\s\S]*?(<\/svg>)/g,
    (_, open: string, close: string) => {
      const choice = draw.choiceOf(attr(open, "data-choice")!, attr(open, "data-wear"));
      const gaze = (attr(open, "data-gaze") ?? "0 0").split(/\s+/).map(Number);
      const blink = Number(attr(open, "data-blink") ?? 0);
      return open + draw.poseSvg(choice, "idle", gaze, blink) + close;
    },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const page of PAGES) {
    writeFileSync(join(ROOT, page), siteClaws(readFileSync(join(ROOT, page), "utf8")));
    console.log(`wrote ${page}`);
  }
}
