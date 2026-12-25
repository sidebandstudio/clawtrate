// The logos on clawtrate.dev (site/icons.txt): each service's is its owner's own file, in a color the owner allows,
// and each agent program's is the one the app draws.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AGENT_LOGOS } from "../packages/ui/src/agent-logos.ts";

const SITE = new URL("../site/", import.meta.url);
const UI = new URL("../packages/ui/src/", import.meta.url);
const read = (path: string, from = SITE) => readFileSync(new URL(path, from), "utf8");
const pages = readdirSync(SITE, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".html"))
  .map((path) => read(path));
const css = read("public.css");
/** Each rule whose selector names this class. */
const rulesFor = (mark: string) =>
  [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .filter(([, selector]) => new RegExp(`\\.${mark}(?![\\w-])`).test(selector!))
    .map(([rule]) => rule)
    .join("\n");

it("#5871: Slack, Discord and GitHub stand on the website as their owners' own files, never drawn or colored there", () => {
  for (const [mark, files] of Object.entries({
    "i-slack": ["slack"],
    "i-discord": ["discord-white", "discord-blurple"],
    "i-github": ["github-white", "github-black"],
  })) {
    const rules = rulesFor(mark);
    expect(rules, mark).not.toMatch(/(?<![\w-])(color|fill|filter|opacity|mask[\w-]*):/);
    const [, name] = /background-image: (?:var\((--\w+)\)|url)/.exec(rules)!;
    const from = name ? css.matchAll(new RegExp(`${name}: (.+);`, "g")) : [["", rules]];
    const shown = [...from].map(([, value]) => /url\("([^"]+)"\)/.exec(value!)?.[1]);
    expect(shown, mark).toEqual(files.map((file) => `assets/logos/${file}.svg`));
    // An empty element, so nothing but the file is seen.
    const tags = pages.flatMap((page) =>
      [...page.matchAll(new RegExp(`<[^>]*[" ]${mark}[" ][^>]*>(?:</\\w+\\s*>)?`, "g"))].map(
        String,
      ),
    );
    expect(tags.length, mark).toBeGreaterThan(0);
    for (const tag of tags)
      expect(tag).toMatch(/^<span class="[^"]+" aria-hidden="true"><\/span\s*>$/);
  }
});

it("#5871: Slack, Discord, Gmail and Google Calendar are the files the app shows, and the white and black ones have their owner's color", () => {
  for (const [ours, theirs] of [
    ["slack", "slack"],
    ["discord-blurple", "discord"],
    ["gmail", "gmail"],
    ["calendar", "calendar"],
  ])
    expect(read(`assets/logos/${ours}.svg`), ours).toBe(
      read(`connections/logos/${theirs}.svg`, UI),
    );
  for (const mark of ["gmail", "googlecalendar"])
    expect(rulesFor(`${mark}-mark`), mark).not.toMatch(/filter|opacity/);
  const colors = (file: string) => [
    ...new Set(
      [...read(`assets/logos/${file}.svg`).matchAll(/fill(?:="|: ?)([#\w]+)/g)]
        .map(([, color]) => color!.toLowerCase())
        .filter((color) => color !== "none"),
    ),
  ];
  expect(colors("discord-blurple")).toEqual(["#5865f2"]);
  expect(colors("discord-white")).toEqual(["#fff"]);
  expect(colors("github-white")).toEqual(["white"]);
});

it("#5871: Claude Code, Codex, OpenCode, Kiro and GitHub Copilot have the outlines the app draws", () => {
  // The same path can be written with or without its spaces.
  const outlines = (from: Iterable<string>) => [...from].map((d) => d.replace(/[\s,]/g, ""));
  const inFile = (svg: string) => outlines([...svg.matchAll(/\bd="([^"]+)"/g)].map(([, d]) => d!));
  const drawn = (key: keyof typeof AGENT_LOGOS) =>
    outlines(AGENT_LOGOS[key].shapes.flatMap((shape) => (shape.type === "path" ? [shape.d] : [])));
  const site = (file: string) => inFile(read(`assets/logos/${file}.svg`));
  expect(site("claude-code")).toEqual(drawn("claude-code"));
  expect(site("codex")).toEqual(inFile(read("assets/codex-color.svg", UI)));
  expect(site("opencode")).toEqual(drawn("opencode"));
  expect(site("kiro")).toEqual(drawn("kiro"));
  expect(site("github-copilot")).toEqual(drawn("copilot"));
});
