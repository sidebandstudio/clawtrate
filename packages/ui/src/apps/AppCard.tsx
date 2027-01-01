import type { AppSummary, ChatFile, GatewayStamp } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { isMembers } from "../access.ts";
import { Confirm } from "../bots/Dialog.tsx";
import { shallowEqual, useBridge, useClawtrateSelector } from "../bridge.tsx";
import { useLiveFrame } from "../work/live-frame.ts";
import { movesFrames, useKeptPages, usePagePlace } from "../work/KeptPages.tsx";
import { useOnScreen } from "../work/PageFrame.tsx";
import { AppSurface, type KeepAt } from "./AppSurface.tsx";
import { AppTile } from "./AppTile.tsx";
import { APP_WORDS } from "./words.ts";

/**
 * Opens an app in Apps. Given by the window that has a place for it. From the app's own card, with
 * the place of its form, what is unfinished there goes along.
 */
export const OpenAppContext = createContext<((appId: string, form?: string | null) => void) | null>(
  null,
);

export const BesideAppContext = createContext<string | null>(null);

const EditedForms = createContext<RefObject<Set<symbol>> | null>(null);

/** Opening one app leaves the other forms in the chat, including other copies of the same page. */
export function ChatApps({ children }: { children: ReactNode }) {
  const open = useContext(OpenAppContext);
  const edits = useRef(new Set<symbol>());
  const [asking, setAsking] = useState<{ id: string; text: string } | null>(null);
  const keptPages = useKeptPages();
  const openFromChat = useCallback(
    (id: string, form?: string | null) => {
      if (edits.current.size) setAsking({ id, text: LOSES_FORMS });
      else if (form && keptPages && !keptPages.hand(form)) setAsking({ id, text: OTHER_WORDS });
      else open?.(id);
    },
    [open, keptPages],
  );
  return (
    <EditedForms.Provider value={edits}>
      <OpenAppContext.Provider value={open && openFromChat}>{children}</OpenAppContext.Provider>
      {asking && open && (
        <Confirm
          title="Open in Apps?"
          text={asking.text}
          action="Open in Apps"
          cancel="Keep editing"
          onCancel={() => setAsking(null)}
          onAction={() => {
            setAsking(null);
            open(asking.id);
          }}
        />
      )}
    </EditedForms.Provider>
  );
}

const LOSES_FORMS = "You’ll lose any unsaved changes to forms in this chat.";
const OTHER_WORDS =
  "The form in Apps has other unsaved changes. What you typed here stays in this chat.";

/**
 * A frame reports only the flag, and clears it when it goes. One that is put away with its chat
 * loses nothing (KeptPages.tsx): only a browser that can't move a frame has something to ask.
 */
export function useChatFormEdit() {
  const edits = useContext(EditedForms);
  const [key] = useState(() => Symbol());
  return (edited: boolean) => {
    if (edited && !movesFrames()) edits?.current.add(key);
    else edits?.current.delete(key);
  };
}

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
export function AppCard({ file, task }: { file: ChatFile; task?: string }) {
  const { app, known, off } = useClawtrateSelector(
    ({ apps, connection }) => ({
      app: apps?.find(({ id }) => id === file.app),
      known: apps !== undefined,
      off: connection.status === "connected" && connection.apps !== true,
    }),
    shallowEqual,
  );
  // Back on an engine without apps, the list from before stays until the next one comes.
  if (app && !off) return <LiveCard app={app} keep={{ task, file: file.artifactId }} />;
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

function LiveCard({ app, keep }: { app: AppSummary; keep: KeepAt }) {
  const bridge = useBridge();
  const openApp = useContext(OpenAppContext);
  const place = usePagePlace(keep.task, keep.file, app.id);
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
  const [savedHere, setSavedHere] = useState(false);
  const onEdited = useChatFormEdit();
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
            {savedHere && openApp && <span className="visually-hidden">Saved to Apps</span>}
          </span>
        )}
        {!beside && (app.saved ? openApp : mayKeep) && (
          <button
            type="button"
            className="button"
            data-variant={app.saved ? undefined : "primary"}
            data-size="sm"
            aria-disabled={(!app.saved && saving) || undefined}
            onClick={() => {
              if (app.saved) return openApp?.(app.id, place);
              save(async () => {
                await bridge.invoke({
                  type: "saveApp",
                  appId: app.id,
                  stamp: stamp as GatewayStamp,
                });
                setSavedHere(true);
              });
            }}
          >
            {app.saved ? "Open in Apps" : "Save to Apps"}
          </button>
        )}
      </div>
      {!beside && !app.saved && member && <p className="app-card-who">{APP_WORDS.whoSaves}</p>}
      {/* Beside the app the form is there. A frame that can't be moved stays, with its edits. */}
      <div className="app-card-page" ref={watch} hidden={beside}>
        {live && !(beside && movesFrames()) ? (
          <AppSurface
            app={app}
            keep={keep}
            height={height}
            onHeight={setHeight}
            onEdited={onEdited}
          />
        ) : (
          <div className="interactive-content" style={{ height }}>
            <span className="interactive-wait">Loading…</span>
          </div>
        )}
      </div>
    </div>
  );
}
