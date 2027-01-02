// The logos on clawtrate.dev (site/icons.txt): each service's is its owner's own file, in a color the owner allows,
// and each agent program's is the one the app draws.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AGENT_LOGOS } from "../packages/ui/src/agent-logos.ts";

const SITE = new URL("../site/", import.meta.url);
const UI = new URL("../packages/ui/src/", import.meta.url);
const read = (path: string, from = SITE) => readFileSync(new URL(path, from), "utf8");
const logo = (file: string) => read(`assets/logos/${file}.svg`);
const pages = readdirSync(SITE, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".html"))
  .map((path) => read(path))
  .join("\n");
const rules = [...read("public.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
  ([, selector, says]) => ({
    selector: selector!.replace(/\/\*.*?\*\//gs, "").trim(),
    says: says!,
  }),
);
const all = (text: string, what: RegExp) => [...text.matchAll(what)].map(([, found]) => found!);
/** A file's outlines. The same path can be written with or without its spaces. */
const tight = (paths: string[]) => paths.map((d) => d.replace(/[\s,]/g, ""));
const outlines = (svg: string) => tight(all(svg, /\bd="([^"]+)"/g));

it("#5871: Slack, Discord and GitHub stand on the website as their owners' own files, for the background behind them", () => {
  for (const mark of ["slack", "discord", "github"]) {
    // An empty element, so nothing but the file is seen.
    const tags = all(pages, new RegExp(`(<[^>]*[" ]i-${mark}[" ][^>]*>(?:</\\w+\\s*>)?)`, "g"));
    expect(tags.length, mark).toBeGreaterThan(0);
    for (const tag of tags)
      expect(tag).toMatch(/^<span class="[^"]+" aria-hidden="true"><\/span\s*>$/);
  }
  const shown = (mark: string) =>
    rules.filter(({ selector }) => selector === `.i-${mark}`).map(({ says }) => says.trim());
  expect(shown("slack")).toEqual([`background-image: url("assets/logos/slack.svg");`]);
  expect(shown("discord")).toEqual(["background-image: var(--discord);"]);
  expect(shown("github")).toEqual(["background-image: var(--github);"]);
  const darkInBoth = [":root", ".channel-ui", ".channels", ".out-link"].join();
  expect(
    rules
      .filter(({ says }) => /--(discord|github):/.test(says))
      .map(({ selector, says }) => [
        selector.replace(/\s/g, ""),
        ...all(says, /--(?:discord|github): url\("assets\/logos\/([\w-]+)\.svg"\);/g),
      ]),
  ).toEqual([
    [darkInBoth, "discord-white", "github-white"],
    [`[data-theme="light"]`, "discord-blurple", "github-black"],
    // Paper, and a light high-contrast mode; then a dark one.
    [darkInBoth, "discord-blurple", "github-black"],
    [":root", "discord-white", "github-white"],
  ]);
});

it("#5871: the services' logos keep their owners' colors, and are the files the app shows", () => {
  for (const [ours, theirs] of [
    ["slack", "slack"],
    ["discord-blurple", "discord"],
    ["gmail", "gmail"],
    ["calendar", "calendar"],
  ])
    expect(logo(ours!), ours).toBe(read(`connections/logos/${theirs}.svg`, UI));
  const colors = (file: string) =>
    all(logo(file).replace(/<clipPath.*?<\/clipPath>/gs, ""), /fill(?:="|:)([#\w]+)/g).filter(
      (color) => color !== "none",
    );
  expect(colors("discord-blurple")).toEqual(["#5865f2"]);
  expect(colors("discord-white")).toEqual(["#fff"]);
  expect(colors("github-black")).toEqual(["black"]);
  expect(colors("github-white")).toEqual(["white"]);
  for (const [one, other] of [
    ["discord-blurple", "discord-white"],
    ["github-black", "github-white"],
  ])
    expect(outlines(logo(one!)), one).toEqual(outlines(logo(other!)));
  const painted = rules.filter(
    ({ selector, says }) =>
      /\.(ico|mark-img|i-(slack|discord|github)|(gmail|googlecalendar)-mark)(?![\w-])/.test(
        selector,
      ) && /(?<![\w-])(filter|opacity|mask[\w-]*|mix-blend-mode):/.test(says),
  );
  expect(painted).toEqual([]);
});

it("#5871: each logo shown as a picture is its own file, and the agent programs' have the outlines the app draws", () => {
  const FILES: Record<string, string> = {
    gmail: "gmail.svg",
    googlecalendar: "calendar.svg",
    claudecode: "claude-code.svg",
    codex: "codex.svg",
    gemini: "gemini.png",
    opencode: "opencode.svg",
    kiro: "kiro.svg",
    copilot: "github-copilot.svg",
    pi: "pi.svg",
    antigravity: "antigravity.svg",
    "antigravity-white": "antigravity-white.svg",
  };
  for (const [mark, file] of Object.entries(FILES)) {
    const shown = all(pages, new RegExp(`mark-img ${mark}-mark"\\s+src="[^"]*logos/([^"]+)"`, "g"));
    expect([...new Set(shown)], mark).toEqual([file]);
  }
  const drawn = (key: keyof typeof AGENT_LOGOS) =>
    tight(AGENT_LOGOS[key].shapes.flatMap((shape) => (shape.type === "path" ? [shape.d] : [])));
  expect(outlines(logo("claude-code"))).toEqual(drawn("claude-code"));
  expect(outlines(logo("codex"))).toEqual(outlines(read("assets/codex-color.svg", UI)));
  expect(outlines(logo("opencode"))).toEqual(drawn("opencode"));
  expect(outlines(logo("kiro"))).toEqual(drawn("kiro"));
  expect(outlines(logo("github-copilot"))).toEqual(drawn("copilot"));
  expect(outlines(logo("pi"))).toEqual(drawn("pi"));
  expect(outlines(logo("antigravity"))).toEqual(drawn("antigravity"));
});

it("#6986: pi stands on the website as its own file, its three blocks in the colors the app draws them, unchanged by any theme", () => {
  const fills = (svg: string) => all(svg, /fill="([#\w]+)"/g);
  const shapes = AGENT_LOGOS.pi.shapes.flatMap((shape) => (shape.type === "path" ? [shape] : []));
  expect(fills(logo("pi"))).toEqual(shapes.map((shape) => shape.fill));
  expect(logo("pi")).toMatch(/viewBox="0 0 560 560"/);
  // Its colors are its own in both themes: no rule recolors it.
  expect(rules.filter(({ selector }) => /\bpi-mark\b/.test(selector))).toEqual([]);
  expect(all(pages, /(mark-img pi-mark")/g).length).toBeGreaterThan(0);
});

it("#6989: Antigravity stands on the website as Google's own near-black and white files, one for each theme, unchanged", () => {
  // Google's press kit gives the one-color mark in these two colors alone; the white one's numbers
  // differ from the near-black one's in their last digit, so each is compared to the other loosely.
  const fills = (file: string) => all(logo(file), /fill="([#\w]+)"/g);
  expect(fills("antigravity")).toEqual(["none", "#121317"]);
  expect(fills("antigravity-white")).toEqual(["none", "white"]);
  const numbers = (file: string) =>
    all(logo(file), /\bd="([^"]+)"/g)
      .join()
      .match(/-?[\d.]+/g)!
      .map(Number);
  const dark = numbers("antigravity-white");
  expect(numbers("antigravity").map((n, i) => Math.abs(n - dark[i]!) < 0.002)).not.toContain(false);
  for (const file of ["antigravity", "antigravity-white"])
    expect(logo(file)).toMatch(/^<svg width="207" height="207" viewBox="0 0 207 207"/);
  // On each page the two stand side by side, and the theme shows one: no filter recolors either.
  const pairs = all(
    pages,
    /(mark-img antigravity-mark"[^>]*>\s*<img\s+class="mark-img antigravity-white-mark")/g,
  );
  expect(pairs.length).toBe(all(pages, /(mark-img antigravity-mark")/g).length);
  expect(pairs.length).toBeGreaterThan(0);
  const said = (selector: string) =>
    rules
      .filter((rule) => rule.selector.replace(/\s+/g, " ") === selector)
      .map((rule) => rule.says.trim());
  expect(
    said(`.antigravity-mark,\n[data-theme="light"] .antigravity-white-mark`.replace(/\s+/g, " ")),
  ).toEqual(["display: none;"]);
  expect(said(`[data-theme="light"] .antigravity-mark`)).toEqual(["display: block;"]);
  expect(
    rules.filter(
      ({ selector, says }) =>
        /antigravity/.test(selector) && !/^display: (none|block);$/.test(says.trim()),
    ),
  ).toEqual([]);
});
