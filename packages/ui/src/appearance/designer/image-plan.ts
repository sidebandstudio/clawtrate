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
  | { kind: "paint"; source: "references" | "none"; replace?: string; line: string }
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
  const base = references && request.base === "illustration" ? undefined : request.base;
  const local = typeof base === "object";
  const on = preference === "yes" && (!local || request.replace === base.wallpaper);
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
    ...(local ? { replace: base.wallpaper } : {}),
    line:
      PLAN +
      (local ? " This replaces your local wallpaper." : "") +
      (references ? " Reference previews go to OpenAI." : ""),
  };
}

/** Attribution is local to this theme and these pixels. An import, even of the same
 * picture, gets a fresh id and never inherits permission to share it for editing. */
const GENERATED = "studio.generated";
function generated() {
  try {
    const list: unknown = JSON.parse(readPreference(GENERATED) ?? "[]");
    return Array.isArray(list)
      ? list.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}
export const wasGenerated = (id: string, wallpaper: string) =>
  generated().includes(id + ":" + wallpaper);
export function rememberGeneration(id: string, wallpaper: string) {
  const key = id + ":" + wallpaper;
  writePreference(
    GENERATED,
    JSON.stringify([key, ...generated().filter((entry) => entry !== key)].slice(0, 256)),
  );
}
