// A file opened from Files (`Reader.tsx`) drawn as the same file handed over is (F-637): a table
// file as a table, JSON laid out, an SVG as a picture and a page in its fence. The kind is decided,
// bounded and drawn by the handed-over reader's own code (`contentPhase`, `ArtifactBodyView`),
// from the text the gateway's file readers already sent: nothing more is read, and nothing here
// gets more reach than the same file handed over. Markdown and other text stay the reader's own.
// A PDF the reader sent whole (the engine sends one for Save) is drawn by the same PDF viewer,
// within the same size a handed-over file is opened at.

import { MAX_CHAT_FILE_BYTES } from "@clawtrate/core";
import { kindOf, type ArtifactBody } from "./artifact.ts";
import { ArtifactBodyView, contentPhase, hasViews, type ArtifactPhase } from "./ArtifactReader.tsx";
import type { Shown, Unshown } from "./content.ts";
import { findScope, workspaceScope, type FindScope } from "./reader-find.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** The handed-over kinds a file opened from Files is drawn as. */
const DRAWN = new Set<ArtifactBody>(["table", "json", "svg", "html"]);

function textPhase(name: string, shown: Shown | null): Content | null {
  if (shown?.kind !== "text" || shown.text === null) return null;
  const phase = contentPhase({ name, mimeType: shown.mimeType }, shown.mimeType, shown.data);
  return phase.status === "content" ? phase : null;
}

/** How the handed-over reader would draw `shown`, when it is one of those kinds; null otherwise. */
export function drawnKind(name: string, shown: Shown | null): Content | null {
  const phase = textPhase(name, shown);
  return phase && DRAWN.has(phase.body) ? phase : null;
}

/** Why a drawing or JSON that `drawnKind` finds no preview for shows its source; null for none. */
export function sourceWhy(name: string, shown: Shown | null): string | null {
  const kind = shown && kindOf(name, shown.mimeType);
  return kind === "svg" || kind === "json" ? (textPhase(name, shown)?.why ?? null) : null;
}

/**
 * How the handed-over reader would draw a file the reader sent whole but draws nothing of, when it
 * is a PDF within the size a handed-over file is opened at; null otherwise.
 */
export function drawnPdf(name: string, file: Unshown | null): Content | null {
  const data = file?.data;
  if (!file || !data || data.length > MAX_CHAT_FILE_BYTES) return null;
  const phase = contentPhase({ name, mimeType: file.facts.mimeType }, file.facts.mimeType, data);
  return phase.status === "content" && phase.body === "pdf" ? phase : null;
}

/** Whether it has a Preview beside its Source, as handed over. */
export const hasPreview = (drawn: Content | null): boolean => drawn !== null && hasViews(drawn);

/**
 * Find and Wrap lines for what the view draws: on a kind's Preview, as the handed-over reader
 * offers them there (none on a table, a picture or a page); otherwise as for any file opened from
 * Files, whose Source is the whole text.
 */
export function kindScope(
  drawn: Content | null,
  shown: Shown | null,
  view: string | null,
  name: string,
): FindScope | null {
  if (drawn && view === "preview") return findScope(drawn, "preview", name);
  return workspaceScope(shown, view, name);
}

/**
 * The kind's Preview, or its Source under the sentence that says why there is no Preview (JSON
 * nested too deep). `onCannotDraw`: this device couldn't draw the drawing.
 */
export function WorkspaceKind({
  phase,
  name,
  view,
  wrap,
  onCannotDraw,
}: {
  phase: Content;
  name: string;
  view: string | null;
  wrap: boolean;
  onCannotDraw: () => void;
}) {
  return (
    <ArtifactBodyView
      phase={phase}
      name={name}
      view={view === "preview" ? "preview" : "source"}
      wrap={wrap}
      onCannotDraw={onCannotDraw}
    />
  );
}
