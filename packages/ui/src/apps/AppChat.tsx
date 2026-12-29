import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import { useClawtrateSelector } from "../bridge.tsx";
import { modalOver } from "../bots/on-top.ts";
import { CloseIcon } from "../icons.tsx";
import { OpenAppContext } from "./AppCard.tsx";
import { AppTile } from "./AppTile.tsx";
import { useElementWidth } from "../layout.ts";
import { PANEL_DEFAULT, panelWidthAfterKey, panelWidthWords } from "../panel-width.ts";
import { DragEdge, EDGE_WIDTHS } from "../RailEdge.tsx";

export function AppChatEdge({
  mainRef,
  shellRef,
  over,
  onClose,
}: {
  mainRef: RefObject<HTMLElement | null>;
  shellRef: RefObject<HTMLElement | null>;
  over: boolean;
  onClose: () => void;
}) {
  const main = useElementWidth(mainRef);
  const [kept, setKept] = useState<number | null>(null);
  useLayoutEffect(() => {
    const pane = mainRef.current;
    if (!pane || kept === null) return;
    pane.style.setProperty("--app-chat-width", `${kept}px`);
    return () => {
      pane.style.removeProperty("--app-chat-width");
    };
  }, [kept, mainRef]);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!over) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat)
        return;
      if (event.key === "Escape" && !shellRef.current?.inert && !modalOver()) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [over, shellRef]);

  if (over)
    return (
      <button
        type="button"
        className="drawer-scrim app-chat-scrim"
        aria-label="Close chat"
        tabIndex={-1}
        onClick={onClose}
      />
    );
  if (main === null) return null;
  const widest = Math.max(340, Math.floor(main - 400));
  const fit = (width: number) => Math.max(340, Math.min(widest, Math.round(width)));
  const width = fit(kept ?? PANEL_DEFAULT);
  return (
    <div className="app-chat-edge">
      <DragEdge
        side="start"
        variable={EDGE_WIDTHS.panel.live}
        width={width}
        min={340}
        max={widest}
        words={panelWidthWords}
        widthAt={fit}
        afterKey={(now, key, shift) => panelWidthAfterKey(now, key, shift, widest, 340)}
        shellRef={shellRef}
        controls="app-chat"
        label="Chat width"
        className="panel-edge"
        testId="panel-edge"
        onChange={setKept}
      />
    </div>
  );
}

export function AppTag({ id, onRemove }: { id: string; onRemove?: () => void }) {
  const open = useContext(OpenAppContext);
  const app = useClawtrateSelector((state) => state.apps?.find((each) => each.id === id));
  if (onRemove)
    return (
      <ul className="chips composer-tokens" aria-label="App">
        <li className="chip" data-kind="app">
          {app && <AppTile icon={app.icon} tint={app.tint} />}
          <b>{app?.name ?? "App unavailable"}</b>
          <button
            type="button"
            className="chip-remove"
            aria-label={`Remove ${app?.name ?? "app"}`}
            onClick={onRemove}
          >
            <CloseIcon />
          </button>
        </li>
      </ul>
    );
  return app && open ? (
    <button
      type="button"
      className="button a-message-app"
      data-size="sm"
      title={app.name}
      onClick={() => open(id)}
    >
      <AppTile icon={app.icon} tint={app.tint} />
      <span>{app.name}</span>
    </button>
  ) : null;
}
