import type { AppSummary, GatewayStamp } from "@clawtrate/core";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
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
  const trial = trying !== null && trying === proposed ? trying : undefined;
  const settle = (use: boolean) =>
    void run(use ? "use the new design" : "discard the new design", async () => {
      try {
        await bridge.invoke({
          ...(use && (trial ?? proposed) === proposed && { proposalOnly: true as const }),
          type: use ? "useAppVersion" : "setAsideAppVersion",
          appId: id,
          n: proposed!,
          stamp,
        });
      } catch (failure) {
        if (
          failure instanceof Error &&
          failure.message.endsWith("That version isn't waiting for an answer.")
        ) {
          setRefused(proposed);
          heading.current?.focus();
        }
        throw failure;
      }
      heading.current?.focus();
      announce(use ? "Using the new design" : "Discarded the new design");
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
        {(manages || (interactive && narrow)) && (
          <button
            type="button"
            className="icon-button"
            aria-label={`More for ${app.name}`}
            title="More"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => onMenu(event.currentTarget)}
          >
            <MoreIcon />
          </button>
        )}
      </header>
      {notice}
      {proposed !== null && (
        <div className="a-offer" data-trial={trial !== undefined || undefined}>
          <p role="status">{trial === undefined ? APP_WORDS.proposed : APP_WORDS.previewing}</p>
          <div>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => setTrying(trial === undefined ? proposed : null)}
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
                  onClick={() => settle(true)}
                >
                  {APP_WORDS.use}
                </button>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-variant="quiet"
                  onClick={() => settle(false)}
                >
                  {APP_WORDS.discard}
                </button>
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
