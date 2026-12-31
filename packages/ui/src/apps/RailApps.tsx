import type { AppSummary } from "@clawtrate/core";
import { ShapesIcon } from "../icons.tsx";
import { AppTile } from "./AppTile.tsx";
import { APPS_HOME, railApps, type AppsNav } from "./nav.ts";
import "./rail-apps.css";

/** Apps in the sidebar: the library, and under it the pinned apps and those opened last. */
export function RailApps({
  apps,
  nav,
  pictures,
  onOpen,
}: {
  apps: readonly AppSummary[];
  nav: AppsNav | null;
  /** The sidebar folded to pictures. */
  pictures: boolean;
  onOpen: (nav: AppsNav) => void;
}) {
  const listed = railApps(apps);
  const open = nav?.app ?? null;
  return (
    <div className="rail-apps" role="group" aria-label="Apps">
      <button
        type="button"
        aria-label="Apps"
        title="Apps"
        // An app open that has no row of its own here is somewhere in the library.
        aria-current={
          nav && open === null
            ? "page"
            : open !== null && !listed.some((app) => app.id === open)
              ? "true"
              : undefined
        }
        onClick={() => onOpen(APPS_HOME)}
      >
        <ShapesIcon />
        {!pictures && <span aria-hidden="true">Apps</span>}
      </button>
      {listed.map((app) => (
        <button
          key={app.id}
          type="button"
          className="rail-app"
          aria-label={app.name}
          title={app.name}
          aria-current={app.id === open ? "page" : undefined}
          onClick={() => onOpen({ app: app.id, chat: false })}
        >
          <AppTile icon={app.icon} tint={app.tint} />
          {!pictures && <span aria-hidden="true">{app.name}</span>}
        </button>
      ))}
    </div>
  );
}
