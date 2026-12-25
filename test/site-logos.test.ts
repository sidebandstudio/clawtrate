// The logos on clawtrate.dev: each owner's own file, in a color the owner allows (site/icons.txt).
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const SITE = new URL("../site/", import.meta.url);
const APP = new URL("../packages/ui/src/connections/logos/", import.meta.url);
const read = (path: string, from = SITE) => readFileSync(new URL(path, from), "utf8");
const pages = readdirSync(SITE, { recursive: true, encoding: "utf8" }).filter((path) =>
  path.endsWith(".html"),
);
const css = read("public.css");
/** Each rule whose selector names this class, as "selector { what it says }". */
const rulesFor = (mark: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => new RegExp(`\\.${mark}(?![\\w-])`).test(selector!))
    .map(([rule]) => rule);

/** The marks a stylesheet draws, and the files each may be. */
const MARKS = {
  "i-slack": ["slack"],
  "i-claude": ["claude"],
  "i-discord": ["discord-white", "discord-blurple"],
  "i-github": ["github-white", "github-black"],
  "copilot-mark": ["github-white", "github-black"],
  "codex-mark": ["openai-white", "openai-black"],
  "opencode-mark": ["opencode-dark", "opencode-light"],
};

it("#5871: each service's logo on the website is its owner's own file, never drawn or colored here", () => {
  for (const [mark, files] of Object.entries(MARKS)) {
    const rules = rulesFor(mark).join("\n");
    expect(rules, mark).not.toMatch(/(?<![\w-])(color|fill|filter|opacity|mask[\w-]*):/);
    const [, name] = /background-image: (?:var\((--\w+)\)|url)/.exec(rules)!;
    const urls = name ? css.matchAll(new RegExp(`${name}: url\\("([^"]+)"\\)`, "g")) : [];
    const shown = name ? [...urls].map(([, url]) => url) : [/url\("([^"]+)"\)/.exec(rules)![1]];
    expect(shown, mark).toEqual(files.map((file) => `assets/logos/${file}.svg`));
    // An empty element, so nothing but the file is seen.
    for (const page of pages)
      for (const [tag] of read(page).matchAll(
        new RegExp(`<[^>]*[" ]${mark}[" ][^>]*>(?:</\\w+\\s*>)?`, "g"),
      ))
        expect(tag, page).toMatch(/^<span class="[^"]+" aria-hidden="true"><\/span\s*>$/);
  }
  // The ones shown as pictures keep their own colors too.
  for (const mark of [
    "claude-mark",
    "kiro-mark",
    "gemini-mark",
    "gmail-mark",
    "googlecalendar-mark",
  ])
    expect(rulesFor(mark).join("\n"), mark).not.toMatch(/filter|opacity/);
});

it("#5871: Slack, Discord, Gmail and Google Calendar are the files the app shows, and each mark has its owner's colors", () => {
  for (const [ours, theirs] of [
    ["slack", "slack"],
    ["discord-blurple", "discord"],
    ["gmail", "gmail"],
    ["calendar", "calendar"],
  ])
    expect(read(`assets/logos/${ours}.svg`), ours).toBe(read(`${theirs}.svg`, APP));
  const colors = (file: string) => [
    ...new Set(
      [...read(`assets/logos/${file}.svg`).matchAll(/fill(?:="|: ?)([#\w]+)/g)]
        .map(([, color]) => color!.toLowerCase())
        .filter((color) => color !== "none"),
    ),
  ];
  expect(colors("discord-white")).toEqual(["#fff"]);
  expect(colors("discord-blurple")).toEqual(["#5865f2"]);
  expect(colors("github-white")).toEqual(["white"]);
  expect(colors("openai-white")).toEqual(["white"]);
  expect(colors("openai-black")).toEqual(["black"]);
  expect(colors("claude")).toEqual(["#d97757"]);
  expect(colors("kiro")).toContain("#9046ff");
});
