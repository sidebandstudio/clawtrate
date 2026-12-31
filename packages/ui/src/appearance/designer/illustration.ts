import type { AgentAskEnd, ClawtrateBridge } from "@clawtrate/core";
import type { Theme } from "../themes.ts";
import type { Askable, Choice } from "./choices.ts";
import type { DesignedTheme, ThemeDesignerHost } from "./host.ts";
import { INVALID_LAYOUT, readArtwork } from "./answer.ts";
import { normalizeArtwork } from "./picture.ts";
import type { ImagePlan } from "./image-plan.ts";

export type Painter = { subscription: string; model: string; effort?: string };
export type ArtworkChoice = Painter & {
  edit?: string;
  references: boolean;
  /** Only the displayed theme and local picture covered by a separate Yes. */
  replace?: { target: string; wallpaper: string };
};
export type ArtworkProgress = { theme: DesignedTheme; line: string };

/** Use a selected Codex subscription itself. A different designer can use only the
 * default Codex subscription. Never switch plans in response to an error. */
export function painterFor(choices: Askable[], picked: Choice): Painter | undefined {
  const selected = choices.find((row) => row.subscription === picked.subscription);
  if (selected?.illustration)
    return {
      subscription: picked.subscription,
      model: picked.model,
      ...(picked.effort ? { effort: picked.effort } : {}),
    };
  if (selected?.recipient === "Codex") return;
  const painter = choices.find((row) => row.illustration && row.subscription === "codex");
  if (painter) return { subscription: painter.subscription, model: painter.models[0]!.id };
}

export function artworkChoice(
  painter: Painter | undefined,
  plan: ImagePlan | undefined,
  id?: string,
  target?: string,
): ArtworkChoice | undefined {
  if (!painter || !plan) return;
  if (plan.kind === "paint") {
    const paint = { ...painter, references: plan.source === "references" };
    if (!plan.replace) return paint;
    if (target && plan.replace === id) return { ...paint, replace: { target, wallpaper: id } };
  }
  if (plan.kind === "revise" && id) return { ...painter, edit: id, references: false };
}

const FAILED =
  "GPT Image couldn’t finish the artwork. Your current theme and prompt are unchanged.";
const SETUP = "Studio couldn’t verify the ChatGPT connection for images. Your theme is unchanged.";
const NO_PLAN = "GPT Image isn’t available on this plan. Set Use GPT Image Gen to No to continue.";
const LIMIT = "Your ChatGPT image allowance is used up. Try later or set Use GPT Image Gen to No.";
const EMPTY =
  "ChatGPT didn’t return an illustration. Your draft is here. Try again or set Use GPT Image Gen to No.";

export function imageFailure(end: Extract<AgentAskEnd, { refused: string }>) {
  switch (end.kind) {
    case "image-access":
      return NO_PLAN;
    case "image-setup":
    case "unsupported":
    case "home-changed":
      return SETUP;
    case "signed-out":
    case "no-subscription":
      return "GPT Image needs a paid ChatGPT plan. Your draft is here.";
    case "image-limit":
    case "usage-limit":
      return LIMIT;
    case "image-empty":
      return EMPTY;
    default:
      return FAILED;
  }
}

export async function illustrateTheme(
  bridge: Pick<ClawtrateBridge, "invoke">,
  host: ThemeDesignerHost,
  request: ArtworkChoice,
  answer: unknown,
  current: DesignedTheme | undefined,
  source: Theme | undefined,
  previews: string[],
  active: () => boolean,
  progress: (at: ArtworkProgress) => void,
): Promise<{ theme: DesignedTheme } | { refused: string; signIn?: string }> {
  const design = readArtwork(answer, request.edit ? "revise" : "paint");
  if (!design || !host.prepareArtwork) return { refused: INVALID_LAYOUT };
  const { change, scene, look, layout, imageBrief } = design;
  const theme: DesignedTheme = {
    change,
    name: current?.name ?? design.name,
    light: change === "art" && current ? current.light : design.light,
    dark: change === "art" && current ? current.dark : design.dark,
    artwork: change === "art" ? { scene, layout } : { scene, look, layout },
  };
  if (change === "ui") return { theme };
  const stage = (line: string) => progress({ theme, line });
  try {
    stage(request.edit || request.references ? "Editing artwork" : "Creating artwork");
    const images = request.edit
      ? [await host.illustrationPreview!(request.edit, source)]
      : request.references
        ? previews
        : [];
    if (!active() || (request.references && images.length === 0)) return { refused: SETUP };
    const end = await bridge.invoke({
      type: "askAgent",
      illustration: true,
      wait: "long",
      prompt: imageBrief,
      subscription: request.subscription,
      model: request.model,
      ...(request.effort ? { effort: request.effort } : {}),
      ...(images.length ? { images } : {}),
    });
    if ("refused" in end)
      return {
        refused: imageFailure(end),
        ...((end.kind === "signed-out" || end.kind === "no-subscription") && {
          signIn: request.subscription,
        }),
      };
    if (!active()) return { refused: FAILED };
    stage("Checking artwork");
    const url = await normalizeArtwork(end.answer);
    if (!active()) return { refused: FAILED };
    stage("Checking theme contrast");
    try {
      const picture = await host.prepareArtwork(
        theme,
        url,
        active,
        () => stage("Saving artwork"),
        source,
      );
      return { theme: { ...theme, artwork: { ...theme.artwork, ...picture } } };
    } catch (error) {
      return { refused: error instanceof Error ? error.message : FAILED };
    }
  } catch {
    return { refused: FAILED };
  }
}
