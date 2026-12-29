import type { AppSummary, ChatFile, GatewayStamp } from "@clawtrate/core";
import { createContext, useContext, useState } from "react";
import { isMembers } from "../access.ts";
import { shallowEqual, useBridge, useClawtrateSelector } from "../bridge.tsx";
import { useLiveFrame } from "../work/live-frame.ts";
import { useOnScreen } from "../work/PageFrame.tsx";
import { AppSurface } from "./AppSurface.tsx";
import { AppTile } from "./AppTile.tsx";
import { APP_WORDS } from "./words.ts";

/** Opens an app in Apps. Given by the window that has a place for it. */
export const OpenAppContext = createContext<((appId: string) => void) | null>(null);

export const BesideAppContext = createContext<string | null>(null);

/** What a save says of itself, and the save: one at a time. */
export function useSaving(): [string | null, boolean, (work: () => Promise<unknown>) => void] {
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return [
    note,
    saving,
    (work) => {
      if (saving) return;
      setSaving(true);
      setNote(null);
      work()
        .catch((error: unknown) =>
          setNote(`Couldn’t save it. ${error instanceof Error ? error.message : String(error)}`),
        )
        .finally(() => setSaving(false));
    },
  ];
}

/**
 * An app a bot made, live in the chat it was made in. On an engine whose version has no apps, one
 * made before keeps its name and says so.
 */
export function AppCard({ file }: { file: ChatFile }) {
  const { app, known, off } = useClawtrateSelector(
    ({ apps, connection }) => ({
      app: apps?.find(({ id }) => id === file.app),
      known: apps !== undefined,
      off: connection.status === "connected" && connection.apps !== true,
    }),
    shallowEqual,
  );
  // Back on an engine without apps, the list from before stays until the next one comes.
  if (app && !off) return <LiveCard app={app} />;
  if (!known && !off) return null;
  return (
    <div className="app-card" data-testid="app-card">
      <div className="app-card-head">
        <span className="app-card-name">{file.name.replace(/\.html?$/i, "")}</span>
        <span className="app-card-note">{off ? "Not available in this version" : "Removed"}</span>
      </div>
    </div>
  );
}

function LiveCard({ app }: { app: AppSummary }) {
  const bridge = useBridge();
  const openApp = useContext(OpenAppContext);
  const beside = useContext(BesideAppContext) === app.id;
  const { mayKeep, member, ...stamp } = useClawtrateSelector(
    ({ connection }) => ({
      mayKeep: connection.status === "connected" && connection.canManage,
      member: connection.status === "connected" && isMembers(connection),
      gatewayId: connection.gatewayId,
      target: connection.target,
    }),
    shallowEqual,
  );
  const [visible, watch] = useOnScreen<HTMLDivElement>();
  const live = useLiveFrame(visible, false, true);
  // The view a preview starts with (`preview_page`), until the page says how tall it is.
  const [height, setHeight] = useState(720);
  const [note, saving, save] = useSaving();
  return (
    <div
      className="app-card"
      data-testid="app-card"
      data-beside={beside || undefined}
      role="group"
      aria-label={app.name}
    >
      <div className="app-card-head">
        <AppTile icon={app.icon} tint={app.tint} />
        <span className="app-card-name">{app.name}</span>
        {!beside && (
          <span className="app-card-note" role="status">
            {note ?? (app.saved && !openApp ? "In Apps" : null)}
          </span>
        )}
        {!beside && !app.saved && mayKeep && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            aria-disabled={saving || undefined}
            onClick={() =>
              save(() =>
                bridge.invoke({ type: "saveApp", appId: app.id, stamp: stamp as GatewayStamp }),
              )
            }
          >
            Save to Apps
          </button>
        )}
        {!beside && app.saved && openApp && (
          <button type="button" className="button" data-size="sm" onClick={() => openApp(app.id)}>
            Open in Apps
          </button>
        )}
      </div>
      {!beside && !app.saved && member && <p className="app-card-who">{APP_WORDS.whoSaves}</p>}
      {/* Keep a mounted frame and its unfinished edits when the chat moves beside the app. */}
      <div className="app-card-page" ref={watch} hidden={beside}>
        {live ? (
          <AppSurface app={app} height={height} onHeight={setHeight} />
        ) : (
          <div className="interactive-content" style={{ height }}>
            <span className="interactive-wait">Loading…</span>
          </div>
        )}
      </div>
    </div>
  );
}
