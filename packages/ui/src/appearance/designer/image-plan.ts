import { readPreference, writePreference } from "../../preferences.ts";

const KEY = "studio.imageGeneration";
export type ImagePreference = "yes" | "no";

export function imagePreference(): ImagePreference | undefined {
  const value = readPreference(KEY);
  return value === "yes" || value === "no" ? value : undefined;
}

export function rememberImages(choice: ImagePreference) {
  writePreference(KEY, choice);
}

export type ImagePlan =
  | { kind: "paint"; source: "references" | "none"; line: string }
  | { kind: "revise"; source: "illustration"; line: string }
  | { kind: "preserve" | "vector"; source: "none"; line: string };

type ImageRequest = {
  extended: boolean;
  available: boolean;
  model: string;
  preference: ImagePreference | undefined;
  references: number;
  /** New has no base. Only a locally recorded generation can be an illustration. */
  base?: "vector" | "illustration" | { wallpaper: string };
  /** A separate, temporary Yes for this exact local wallpaper. Never persisted. */
  replace?: string;
};

const PLAN = "GPT Image uses your ChatGPT plan.";

/** One decision for the disclosure and the request. An imported or picked wallpaper is
 * never an input, even if the person chose to replace it with new artwork. */
export function imagePlan(request: ImageRequest): ImagePlan | undefined {
  if (!request.extended || !request.available) return;
  const { references, preference, model } = request;
  const base = references ? undefined : request.base;
  const local = typeof base === "object";
  const on = local
    ? request.replace === base.wallpaper && preference === "yes"
    : preference
      ? preference === "yes"
      : base !== "vector";
  if (!on) {
    return local || base === "illustration"
      ? { kind: "preserve", source: "none", line: "Keeps the current image. No image request." }
      : { kind: "vector", source: "none", line: `Only ${model} will design the theme.` };
  }
  if (base === "illustration") {
    return {
      kind: "revise",
      source: "illustration",
      line: PLAN + " Artwork edits share this illustration with OpenAI.",
    };
  }
  return {
    kind: "paint",
    source: references ? "references" : "none",
    line:
      PLAN +
      (references
        ? " Reference previews go to OpenAI."
        : local
          ? " This replaces your local wallpaper."
          : ""),
  };
}
