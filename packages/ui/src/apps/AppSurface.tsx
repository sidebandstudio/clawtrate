import type { AppSummary } from "@clawtrate/core";

/** Stands in for slice 2's surface until it is merged. */
export function AppSurface({ app, trial }: { app: AppSummary; trial?: number | undefined }) {
  return (
    <div data-testid="app-surface" data-trial={trial}>
      {app.name}
    </div>
  );
}
