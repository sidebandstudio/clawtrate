// The website, llms.txt and the README name an agent only while a released build offers it
// (`RELEASED` in `packages/engine/src/wire/frames.ts`): whoever switches one on puts it on the pages.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AGENTS, KNOWN_AGENTS } from "../packages/engine/src/wire/frames.ts";
import { ENGINE_AGENT_NAMES } from "../packages/ui/src/bots/words.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const PAGES = readdirSync(new URL("site/", ROOT), { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".html"))
  .map((path) => `site/${path}`);

it("#5467: the website and the README name only the agents a released build offers", () => {
  expect(PAGES.length).toBeGreaterThan(8);
  const unoffered = KNOWN_AGENTS.filter((agent) => !AGENTS.includes(agent));
  for (const path of [...PAGES, "site/llms.txt", "README.md"]) {
    // A name can break over two lines of the source.
    const words = read(path).replaceAll(/\s+/g, " ");
    for (const agent of unoffered)
      expect(words.includes(ENGINE_AGENT_NAMES[agent]!), `${path} names ${agent}`).toBe(false);
  }
  // Those offered are there, so that a name that changed doesn't slip through.
  for (const agent of AGENTS)
    for (const path of ["site/index.html", "site/integrations/index.html", "README.md"])
      expect(read(path), path).toContain(ENGINE_AGENT_NAMES[agent]!);
});

it("#5467: a link to any agent's panel on the integrations page leads somewhere", () => {
  const page = read("site/integrations/index.html");
  for (const agent of KNOWN_AGENTS) expect(page).toContain(`id="provider-${agent}"`);
});
