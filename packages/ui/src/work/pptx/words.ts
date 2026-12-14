// The words of a presentation's preview (F-652): one line over the slides for what it doesn't show,
// only what this deck has, and the sentences for a cut deck and one that can't be read.

import type { PptxLeft } from "./pptx.ts";

const LEFT_OUT: Partial<Record<PptxLeft, string>> = {
  animations: "animations and transitions",
  charts: "charts",
  diagrams: "diagrams",
  media: "video and sound",
  objects: "embedded objects",
  fonts: "the fonts it carries",
};

/** "a", "a and b", "a, b and c". */
const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export const PPTX_WORDS = {
  /** What this deck has that its preview doesn't show; null when it shows everything. */
  left(left: PptxLeft[]): string | null {
    const sentences: string[] = [];
    const out = left.flatMap((each) => LEFT_OUT[each] ?? []);
    if (out.length) sentences.push(`This preview leaves out its ${listed(out)}.`);
    if (left.includes("macros")) sentences.push("Its macros never run here.");
    return sentences.length ? sentences.join(" ") : null;
  },
  slidesCut: (shown: number, total: number) =>
    `This preview shows the first ${shown} of ${total} slides; Download gives the whole file.`,
  cut: "Some of this deck is past what the preview draws; Download gives the whole file.",
  unreadable: "This presentation can't be shown here. Download saves it as it is.",
  notes: "Notes",
  /** The slide field's name: it is typed into to go to a slide. */
  slide: "Go to slide",
  /** The strip of slides: its control's and its own name. */
  strip: "Slides",
  showStrip: "Show the slides",
  hideStrip: "Hide the slides",
  picture: "A picture on the slide",
  slideName: (n: number, total: number) => `Slide ${n} of ${total}`,
};
