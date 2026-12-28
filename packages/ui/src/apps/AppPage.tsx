import type { AppSummary, GatewayStamp } from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useBridge } from "../bridge.tsx";
import { ChatIcon, MoreIcon, PinIcon } from "../icons.tsx";
import { AppSurface } from "./AppSurface.tsx";
import { AppTile } from "./AppTile.tsx";
import { APP_WORDS } from "./words.ts";

/** One app, open: its bar, what waits for the person, and the app to the pane's edges. */
export function AppPage({
  app,
  stamp,
  back,
  heading,
  chat,
  preview,
  connected,
  onEndPreview,
  interactive,
  manages,
  narrow,
  notice,
  run,
  announce,
  onChat,
  onPin,
  onMenu,
  menuOpen,
}: {
  app: AppSummary;
  stamp: GatewayStamp;
  back: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  /** Whether its bot's chat is shown with it. */
  chat: boolean;
  preview: number | null;
  connected: boolean;
  onEndPreview: () => void;
  interactive: boolean;
  manages: boolean;
  narrow: boolean;
  notice: ReactNode;
  run: <T>(what: string, action: () => Promise<T>) => Promise<T | undefined>;
  announce: (text: string) => void;
  onChat: (shown: boolean) => void;
  onPin: () => void;
  onMenu: (trigger: HTMLElement) => void;
  menuOpen: boolean;
}) {
  const bridge = useBridge();
  // Told once an opening, and again to an engine that was away for it.
  const { id } = app;
  const { gatewayId, target } = stamp;
  useEffect(() => {
    if (interactive)
      void bridge
        .invoke({ type: "openedApp", appId: id, stamp: { gatewayId, target } })
        .catch(() => {});
  }, [bridge, id, interactive, gatewayId, target]);

  // The design tried is the one still waiting: settled anywhere, the trial ends with it.
  const [trying, setTrying] = useState<number | null>(null);
  const [refused, setRefused] = useState<number | null>(null);
  const proposed = app.proposed === refused ? null : app.proposed;
  const historical = preview !== null && preview !== app.version;
  const more = useRef<HTMLButtonElement>(null);
  const backFromTrial = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (historical) {
      setTrying(null);
      backFromTrial.current?.focus();
    } else if (preview !== null) {
      onEndPreview();
      more.current?.focus();
    }
  }, [preview, historical]);
  const trial = preview ?? (trying !== null && trying === proposed ? trying : undefined);
  const design = historical ? "this design" : "the new design";
  const settle = (use: boolean) =>
    void run(use ? `use ${design}` : "discard the new design", async () => {
      try {
        await bridge.invoke({
          type: use ? "useAppVersion" : "setAsideAppVersion",
          appId: id,
          n: preview ?? proposed!,
          stamp,
        });
      } catch (failure) {
        if (
          !historical &&
          failure instanceof Error &&
          failure.message.endsWith("That version isn't waiting for an answer.")
        ) {
          setRefused(proposed);
          heading.current?.focus();
        }
        throw failure;
      }
      if (historical) {
        onEndPreview();
        more.current?.focus();
      } else heading.current?.focus();
      announce(use ? `Using ${design}` : "Discarded the new design");
    });

  return (
    <>
      <header className="r-head a-head">
        {back}
        <AppTile icon={app.icon} tint={app.tint} />
        <h1 ref={heading} tabIndex={-1} title={app.name}>
          {app.name}
        </h1>
        <span className="spacer" />
        {interactive && (
          <button
            type="button"
            className={narrow ? "icon-button" : "button"}
            data-size={narrow ? undefined : "sm"}
            aria-label={narrow ? APP_WORDS.edit : undefined}
            title={narrow ? APP_WORDS.edit : undefined}
            aria-pressed={chat}
            data-testid="app-edit"
            onClick={() => onChat(!chat)}
          >
            {narrow ? <ChatIcon /> : APP_WORDS.edit}
          </button>
        )}
        {interactive && !narrow && (
          <button
            type="button"
            className="icon-button"
            aria-label="Pin"
            aria-pressed={app.pinnedAt !== null}
            title={app.pinnedAt === null ? "Pin to the sidebar" : "Unpin"}
            onClick={onPin}
          >
            <PinIcon />
          </button>
        )}

        <button
          type="button"
          className="icon-button"
          ref={more}
          aria-label={`More for ${app.name}`}
          title="More"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => onMenu(event.currentTarget)}
        >
          <MoreIcon />
        </button>
      </header>
      {notice}
      {(historical || proposed !== null) && (
        <div className="a-offer" data-trial={trial !== undefined || undefined}>
          <p role="status">
            {historical
              ? "Previewing a copy. Using this design keeps all your entries."
              : trial === undefined
                ? APP_WORDS.proposed
                : APP_WORDS.previewing}
          </p>
          <div>
            <button
              type="button"
              className="button"
              data-size="sm"
              ref={backFromTrial}
              onClick={() => {
                if (historical) {
                  onEndPreview();
                  more.current?.focus();
                }
                setTrying(trial === undefined ? proposed : null);
              }}
            >
              {trial === undefined ? APP_WORDS.preview : APP_WORDS.stopPreview}
            </button>
            {manages && (
              <>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-variant="primary"
                  disabled={!connected}
                  onClick={() => settle(true)}
                >
                  {historical ? "Use this design" : APP_WORDS.use}
                </button>
                {!historical && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    data-variant="quiet"
                    disabled={!connected}
                    onClick={() => settle(false)}
                  >
                    {APP_WORDS.discard}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {/* The app stays as it is under a design being tried, for going back to it. */}
      <div className="a-surface" hidden={trial !== undefined}>
        <AppSurface app={app} />
      </div>
      {trial !== undefined && (
        <div className="a-surface">
          <AppSurface app={app} trial={trial} />
        </div>
      )}
    </>
  );
}
