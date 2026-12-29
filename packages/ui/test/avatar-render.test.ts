// The desktop and web renderer of the creatures (Avatar.tsx): every family in
// every state, with the state ring's host and badge kept, a working creature
// at its laptop, and a bot's own picture still in a circle. The sizes are checked in the browser
// (visual/avatars.visual.spec.ts).
import {
  AVATAR_MOTIONS,
  avatarScene,
  avatarVariation,
  pictureWithChoice,
  type AvatarChoice,
  type Bot,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { avatarKeyframes, Creature, Presence, type FaceState } from "../src/Avatar.tsx";
import { AvatarPicker } from "../src/bots/AvatarPicker.tsx";

type Instance = {
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Instance; update(element: unknown): void };
  act(work: () => void): void;
};

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";

const FAMILIES: AvatarChoice[] = [
  { family: "clawling", body: "dome", eyes: "pair", claws: "fiddler", color: "blue" },
  { family: "shellfolk", shell: "spotted", color: "pink" },
  { family: "lantern", body: "bell", lure: "wave", eyes: "one", color: "lime" },
];
const STATES: FaceState[] = [
  "idle",
  "thinking",
  "working",
  "waiting",
  "blocked",
  "failed",
  "done",
  "stopped",
];

function bot(avatarUrl: string | null, id = "atlas"): Bot {
  return { id, name: "Atlas", emoji: null, avatarUrl, theme: null, model: null, isDefault: false };
}

const render = (b: Bot, state: FaceState, badge: "failed" | null = null) =>
  renderToStaticMarkup(createElement(Presence, { bot: b, state, badge }));

describe("the creature renderer", () => {
  it("draws a bot without a picture as its own Clawling", () => {
    const html = render(bot(null), "idle");
    expect(html).toContain('data-family="clawling"');
    expect(html).toContain('data-kind="character"');
    expect(html).not.toContain("<img");
  });

  for (const choice of FAMILIES)
    it(`draws ${choice.family} in every state, with its motions and its still pose`, () => {
      const kept = bot(pictureWithChoice(PNG, choice));
      for (const state of STATES) {
        const html = render(kept, state, state === "failed" ? "failed" : null);
        const pose = state === "failed" ? "blocked" : state === "stopped" ? "idle" : state;
        expect(html).toContain(`data-family="${choice.family}"`);
        expect(html).toContain(`data-state="${pose}"`);
        // Named with the state it shows, and the badge beside it.
        expect(html).toContain(
          `aria-label="Atlas, ${state === "waiting" ? "waiting for you" : state}"`,
        );
        expect(html.includes('class="glyph"')).toBe(state === "failed");
        expect(html.includes("data-muted")).toBe(pose === "blocked");
        expect(html).not.toContain("<img");
        // Each motion the scene names is played, and nothing else.
        const named = new Set<string>();
        const visit = (shape: { motion?: string; kind: string; children?: unknown[] }) => {
          if (shape.motion) named.add(shape.motion);
          for (const child of (shape.children ?? []) as (typeof shape)[]) visit(child);
        };
        visit(avatarScene(choice, pose, avatarVariation("atlas")).root);
        const played = new Set([...html.matchAll(/animation:av-([a-z-]+) /g)].map((m) => m[1]));
        expect(played).toEqual(named);
        // Each eye's lid is clipped to its own white, in this avatar's own clip paths.
        for (const [, id] of html.matchAll(/clip-path="url\(#([^)]+)\)"/g))
          expect(html).toContain(`<clipPath id="${id}">`);
      }
    });

  it("marks only fine detail to drop at small sizes, and holds a knocking claw raised", () => {
    const waving = render(bot(pictureWithChoice(PNG, FAMILIES[0]!)), "waiting");
    // The knocking claw holds where its knock ends, without a still pose of its own.
    expect(waving).toMatch(/style="[^"]*rotate:-37deg;[^"]*animation:av-knock [^"]* 1 both"/);
    for (const [, part] of waving.matchAll(/class="av-fine"[^>]*data-part="([a-z]+)"/g))
      expect(["mouth", "glint", "pattern"]).toContain(part);
    expect(waving).toMatch(/class="av-fine"[^>]*data-part="mouth"/);
  });

  it("keeps a bot's own picture in a circle, with the ring's state", () => {
    const html = render(bot(PNG), "thinking");
    expect(html).toContain(`<img src="${PNG}"`);
    expect(html).toContain('data-kind="image"');
    expect(html).not.toContain("<svg");
  });

  it("F-020: seats a working creature at its laptop, set down once and never held off screen", () => {
    for (const choice of FAMILIES) {
      const html = render(bot(pictureWithChoice(PNG, choice)), "working");
      expect(html).toContain('data-kind="character"');
      expect(html).toMatch(
        /<g style="[^"]*animation:av-set-down 400ms [^"]* 0ms 1 both" data-part="desk"/,
      );
      expect(html).toMatch(/<g style="[^"]*animation:av-hinge [^"]* 1 both" data-part="lid"/);
      // The screen's light, from its own gradient.
      expect(html).toMatch(/<linearGradient id="av[^"]*-light"/);
      expect(html).toMatch(/fill="url\(#av[^"]*-light\)"/);
      // The loops stop where nobody sees them; a motion that plays once is left to finish.
      expect(html).toMatch(
        /animation:av-typing [^"]* infinite" data-part="creature" data-motion-part/,
      );
      expect(html).not.toMatch(/1 both" data-part="[a-z]+" data-motion-part/);
      for (const [, part] of html.matchAll(/class="av-fine"[^>]*data-part="([a-z]+)"/g))
        expect(["mouth", "glint", "pattern", "shine", "keystroke", "sparks"]).toContain(part);
    }
  });

  it("F-020: puts the laptop away as working ends, and the next pose waits for it", () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { getElementById: () => ({}) });
    try {
      const choice = FAMILIES[0]!;
      const creature = (state: FaceState) => createElement(Creature, { choice, state });
      let mounted!: ReturnType<typeof create>;
      act(() => {
        mounted = create(creature("working"));
      });
      const part = (name: string) =>
        mounted.root.findAll(
          (node) => node.props["data-part"] === name && node.props.style !== undefined,
        );
      const playing = (name: string) =>
        part(name).map((node) => String((node.props.style as { animation?: string }).animation));
      expect(playing("desk")[0]).toMatch(/^av-set-down /);
      act(() => mounted.update(creature("done")));
      expect(playing("desk")[0]).toMatch(/^av-stow /);
      expect(playing("lid")[0]).toMatch(/^av-shut /);
      expect(playing("creature")[0]).toMatch(/^av-hop 770ms .* 110ms 1 both$/);
      // It stays put away, so the hop already playing keeps its start.
      act(() => vi.advanceTimersByTime(AVATAR_MOTIONS.stow.duration));
      expect(playing("creature")[0]).toMatch(/ 110ms 1 both$/);
      // Any other change of state has no laptop to put away.
      act(() => mounted.update(creature("thinking")));
      expect(part("desk")).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("turns every motion of the spec into CSS keyframes", () => {
    const css = avatarKeyframes();
    for (const name of Object.keys(AVATAR_MOTIONS)) expect(css).toContain(`@keyframes av-${name}{`);
    expect(css).toContain("15%{translate: 0px 0px;scale: 1.1 0.84}");
    // A value a keyframe leaves out is left out of it, so CSS runs it on from either side.
    expect(css).toContain(
      "@keyframes av-set-down{0%{translate: 0px 2px;scale: 0.75;opacity: 0}25%{opacity: 1}",
    );
    expect(css).toContain("93.5%{translate: 0px 6.7px}");
  });
});

it("#7781: a picture's heading and choices say color and gray, as the rest of the app", () => {
  const html = renderToStaticMarkup(
    createElement(AvatarPicker, {
      draft: { choice: FAMILIES[0]!, upload: null },
      onChange: () => {},
    }),
  );
  expect(html).toMatch(/id="b-color-label"[^>]*>Color</);
  expect(html).toContain('aria-label="Gray"');
  expect(html).not.toMatch(/Colour|Grey/);
});
