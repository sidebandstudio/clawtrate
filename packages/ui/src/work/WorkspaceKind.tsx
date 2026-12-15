// A file opened from Files (`Reader.tsx`) drawn as the same file handed over is (F-637): a table
// file as a table, JSON laid out, an SVG as a picture and a page in its fence. The kind is decided,
// bounded and drawn by the handed-over reader's own code (`contentPhase`, `ArtifactBodyView`),
// from the text the gateway's file readers already sent: nothing more is read, and nothing here
// gets more reach than the same file handed over. Markdown and other text stay the reader's own.

import { useState } from "react";
import { ARTIFACT_WORDS, type ArtifactBody } from "./artifact.ts";
import { ArtifactBodyView, contentPhase, hasViews, type ArtifactPhase } from "./ArtifactReader.tsx";
import type { Shown } from "./content.ts";
import { findScope, workspaceScope, type FindScope } from "./reader-find.ts";

type Content = Extract<ArtifactPhase, { status: "content" }>;

/** The handed-over kinds a file opened from Files is drawn as. */
const DRAWN = new Set<ArtifactBody>(["table", "json", "svg", "html"]);

/** How the handed-over reader would draw `shown`, when it is one of those kinds; null otherwise. */
export function drawnKind(name: string, shown: Shown | null): Content | null {
  if (shown?.kind !== "text" || shown.text === null) return null;
  const phase = contentPhase({ name, mimeType: shown.mimeType }, shown.mimeType, shown.data);
  return phase.status === "content" && DRAWN.has(phase.body) ? phase : null;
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
 * nested too deep). A picture this device can't draw says so, and Source still shows its text.
 */
export function WorkspaceKind({
  phase,
  name,
  view,
  wrap,
}: {
  phase: Content;
  name: string;
  view: string | null;
  wrap: boolean;
}) {
  const [undrawn, setUndrawn] = useState<Content | null>(null);
  if (undrawn === phase)
    return (
      <p className="reader-why">
        {phase.body === "svg" || phase.body === "picture"
          ? ARTIFACT_WORDS.pictureNotDrawn
          : ARTIFACT_WORDS.noPreview}
      </p>
    );
  return (
    <ArtifactBodyView
      phase={phase}
      name={name}
      view={view === "preview" ? "preview" : "source"}
      wrap={wrap}
      onCannotDraw={() => setUndrawn(phase)}
    />
  );
}
