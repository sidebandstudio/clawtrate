// Regenerate the website and GitHub link previews with pnpm brand:cards.
// GitHub uses a separate upload under Settings → Social preview.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const CARD = join(ROOT, "tools/brand/card.html");

export const CARDS = [
  { id: "website", path: "site/social.png", width: 1200, height: 630 },
  { id: "github", path: "assets/brand/social-github.png", width: 1280, height: 640 },
  { id: "mac", path: "site/media/social-mac.png", width: 1200, height: 630 },
  { id: "social-thread", path: "site/media/social-integrations.png", width: 1200, height: 630 },
] as const;

async function main(): Promise<void> {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      reducedMotion: "reduce",
    });
    await page.goto(pathToFileURL(CARD).href);
    await page.waitForFunction("document.fonts.status === 'loaded'");
    await page.evaluate("Promise.all(Array.from(document.images, image => image.decode()))");
    for (const { id, path, width, height } of CARDS) {
      const art = page.locator("#" + id);
      const box = await art.boundingBox();
      if (box?.width !== width || box.height !== height) {
        throw new Error("Unexpected size for " + path);
      }
      await art.screenshot({ path: join(ROOT, path) });
      console.log("wrote " + path);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
