import { painterFor } from "../src/appearance/designer/illustration.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ImageChoice } from "../src/appearance/designer/ImageChoice.tsx";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  imagePlan,
  imagePreference,
  rememberGeneration,
  wasGenerated,
  rememberImages,
} from "../src/appearance/designer/image-plan.ts";

const fresh = {
  extended: true,
  available: true,
  preference: undefined,
  references: 0,
  model: "Studio model",
};
const plan = "GPT Image uses your ChatGPT plan.";
const keep = {
  kind: "preserve",
  source: "none",
  line: "Keeps the current image. No image request.",
};
const vector = { kind: "vector", source: "none", line: "Only Studio model will design the theme." };

describe("Studio's choice of artwork", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("needs both Extended and an engine offering generation, even after Yes", () => {
    expect(imagePlan({ ...fresh, extended: false, preference: "yes" })).toBeUndefined();
    expect(imagePlan({ ...fresh, available: false, preference: "yes" })).toBeUndefined();
  });

  it("starts at No for new themes, references and edits until the person chooses Yes", () => {
    expect(imagePlan(fresh)).toEqual(vector);
    expect(imagePlan({ ...fresh, references: 1 })).toEqual(vector);
    expect(imagePlan({ ...fresh, base: "illustration" })).toEqual(keep);
    expect(imagePlan({ ...fresh, preference: "yes" })).toEqual({
      kind: "paint",
      source: "none",
      line: plan,
    });
    expect(imagePlan({ ...fresh, base: "vector" })).toEqual(vector);
    expect(imagePlan({ ...fresh, base: "vector", preference: "yes" })?.kind).toBe("paint");
  });

  it("names the previews being shared, even when they replace an earlier illustration", () => {
    for (const base of ["illustration", "vector"] as const) {
      expect(imagePlan({ ...fresh, base, references: 4, preference: "yes" })).toEqual({
        kind: "paint",
        source: "references",
        line: plan + " Reference previews go to OpenAI.",
      });
      expect(imagePlan({ ...fresh, base, references: 1, preference: "no" })).toEqual(vector);
    }
  });

  it("a reference does not authorize replacing the local wallpaper", () => {
    const local = {
      ...fresh,
      base: { wallpaper: "local" },
      preference: "yes",
      references: 1,
    } as const;
    expect(imagePlan(local)).toEqual(keep);
    expect(imagePlan({ ...local, replace: "another" })).toEqual(keep);
    expect(imagePlan({ ...local, replace: "local", preference: "no" })).toEqual(keep);
    expect(imagePlan({ ...local, replace: "local" })).toMatchObject({
      kind: "paint",
      source: "references",
      line: "GPT Image uses your ChatGPT plan. This replaces your local wallpaper. Reference previews go to OpenAI.",
    });
  });

  it("only an illustration Studio made can be sent back for editing", () => {
    expect(imagePlan({ ...fresh, base: "illustration", preference: "yes" })).toEqual({
      kind: "revise",
      source: "illustration",
      line: plan + " Artwork edits share this illustration with OpenAI.",
    });
    expect(imagePlan({ ...fresh, base: "illustration", preference: "no" })).toEqual(keep);
  });

  it("requires a new Yes to replace a local wallpaper and never sends it", () => {
    const local = { ...fresh, base: { wallpaper: "local" }, preference: "yes" } as const;
    expect(imagePlan(local)).toEqual(keep);
    expect(imagePlan({ ...local, replace: "another" })).toEqual(keep);
    expect(imagePlan({ ...local, replace: "local", preference: "no" })).toEqual(keep);
    expect(imagePlan({ ...local, replace: "local" })).toEqual({
      kind: "paint",
      source: "none",
      replace: "local",
      line: plan + " This replaces your local wallpaper.",
    });
  });

  it("remembers No for the next design and ignores a damaged preference", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
    });
    expect(imagePreference()).toBeUndefined();
    rememberImages("no");
    expect(imagePlan({ ...fresh, preference: imagePreference() })).toEqual(vector);
    rememberImages("yes");
    expect(imagePreference()).toBe("yes");
    storage.set("clawtrate.studio.imageGeneration", "maybe");
    expect(imagePreference()).toBeUndefined();
  });
});

it("names the Yes and No buttons, shows the actual decision and locks both during a design", () => {
  const view = (base: "illustration" | "vector", busy: boolean) =>
    renderToStaticMarkup(
      createElement(ImageChoice, {
        plan: imagePlan({
          ...fresh,
          base,
          preference: base === "illustration" ? "yes" : undefined,
        })!,
        busy,
        choose() {},
      }),
    );
  const yes = view("illustration", false);
  expect(yes).toContain('role="group" aria-label="Use GPT Image Gen"');
  expect(yes).toContain('aria-pressed="true">Yes</button>');
  expect(yes).toContain('aria-pressed="false">No</button>');
  expect(yes).not.toContain("disabled");
  const no = view("vector", true);
  expect(no).toContain('aria-pressed="true">No</button>');
  expect(no).toContain('aria-pressed="false">Yes</button>');
  expect(no.match(/disabled=/g)).toHaveLength(2);
});

it("does not transfer the right to edit to an imported theme or replacement picture", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  try {
    rememberGeneration("original", "blue");
    expect(wasGenerated("original", "blue")).toBe(true);
    expect(wasGenerated("import", "blue")).toBe(false);
    expect(wasGenerated("original", "red")).toBe(false);
    storage.set("clawtrate.studio.generated", "invalid");
    expect(wasGenerated("original", "blue")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("chooses only an offered plan and never falls back from a selected subscription", () => {
  const codex = {
    name: "Codex",
    recipient: "Codex",
    models: [{ id: "alpha", name: "Alpha" }],
    subscription: "codex",
    illustration: true,
  } as const;
  const work = { ...codex, subscription: "work", models: [...codex.models] };
  const other = {
    name: "Claude Code",
    subscription: "claude",
    models: [{ id: "one", name: "One" }],
  };
  const offered = { ...codex, models: [...codex.models] };
  expect(painterFor([other, work], { subscription: "claude", model: "one" })).toBeUndefined();
  expect(painterFor([other, offered, work], { subscription: "claude", model: "one" })).toEqual({
    subscription: "codex",
    model: "alpha",
  });
  expect(
    painterFor([offered, work], { subscription: "work", model: "alpha", effort: "low" }),
  ).toEqual({ subscription: "work", model: "alpha", effort: "low" });
  const { illustration: _flag, ...old } = work;
  expect(painterFor([offered, old], { subscription: "work", model: "alpha" })).toBeUndefined();
});
