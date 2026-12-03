// The words of a diagram written in Markdown (F-639).

/** "Alice, Bob and the shop". */
const listed = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const MERMAID_WORDS = {
  /** While the worker draws it. */
  drawing: "Drawing the diagram…",
  /** The disclosure that shows a drawn diagram's source. */
  source: "Source",
  /** The picture's tooltip and the control beside Source: each opens it in the picture viewer. */
  openLarger: "Open larger",
  /** The control's full name, which diagram it opens: its visible words first. */
  openLargerName: (label: string) => `Open larger: ${label}`,
  /** The picture's text, for a screen reader and the larger view. */
  sequenceLabel: (title: string | null, participants: string[]): string =>
    title
      ? `Sequence diagram: ${title}`
      : `Sequence diagram between ${listed(participants.slice(0, 6))}${participants.length > 6 ? " and others" : ""}`,
  pieLabel: (title: string | null, slices: string[]): string =>
    title
      ? `Pie chart: ${title}`
      : `Pie chart of ${listed(slices.slice(0, 5))}${slices.length > 5 ? " and others" : ""}`,
  /** How a pie's slices are read by keyboard, and what each says. */
  pieKeys: "Arrow keys go through its slices.",
  pieSlice: (at: number, count: number, label: string, value: string, share: string) =>
    `Slice ${at + 1} of ${count}: ${label}, ${value}, ${share}`,
  pieTable: { label: "Slice", value: "Value", share: "Share" },
  flowchartLabel: (title: string | null, nodes: string[]): string =>
    title
      ? `Flowchart: ${title}`
      : `Flowchart of ${listed(nodes.slice(0, 5))}${nodes.length > 5 ? " and others" : ""}`,
  /** Why a block shows its source instead of a picture: one sentence for each reason. */
  why: {
    kind: "This kind of diagram isn't drawn here, so its source is shown.",
    parse: (line: number | null) =>
      line === null
        ? "This diagram couldn't be read, so its source is shown."
        : `This diagram couldn't be read at line ${line}, so its source is shown.`,
    bound: "This diagram is larger than the preview draws, so its source is shown.",
    layout: "This diagram is too tangled to draw well here, so its source is shown.",
    many: "This has more diagrams than the preview draws, so this one's source is shown.",
    deadline: "This diagram took too long to draw, so its source is shown.",
    failed: "This diagram couldn't be drawn here, so its source is shown.",
  },
};
