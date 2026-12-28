// Apps in the main pane (#6634): the library, and one app open in it, with what is done to either.
import {
  gatewayStamp,
  listedBots,
  type AppSummary,
  type Bot,
  type ClawtrateState,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { UNDO } from "../bots/line-words.ts";
import { useAnnouncer } from "../bots/parts.tsx";
import { rowTime } from "../format.ts";
import {
  ShapesIcon,
  BackIcon,
  ChatIcon,
  EditIcon,
  DownloadIcon,
  HistoryIcon,
  PaletteIcon,
  MoreIcon,
  PeopleIcon,
  PinIcon,
  PlusIcon,
  TrashIcon,
} from "../icons.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { RailDialog, RailNoticeLine, useActionRunner, type DialogSpec } from "../RailActions.tsx";
import { startsChats } from "../whose.ts";
import { AppAccessSheet } from "./AppAccessSheet.tsx";
import { AppHistory, type HistoryPage } from "./AppHistory.tsx";
import { AppLookSheet } from "./AppLookSheet.tsx";
import { AppPage } from "./AppPage.tsx";
import { AppTile } from "./AppTile.tsx";
import { APPS_HOME, keptApps, type AppsNav } from "./nav.ts";
import { NewApp } from "./NewApp.tsx";
import { APP_WORDS, APPS_EMPTY, deleteBody, deleteTitle, NEW_APP } from "./words.ts";
import "./apps.css";

/** With this many apps the library has a search. */
const FIND_FROM = 9;

export function AppsView({
  state,
  nav,
  onNav,
  onClose,
  onChat,
  onCloseChat,
  onMade,
  interactive,
  narrow,
  phone,
  openBot,
  strip,
}: {
  state: ClawtrateState;
  nav: AppsNav;
  onNav: (nav: AppsNav) => void;
  onClose: () => void;
  /** Opens the chat about an app: with it, or in its place. */
  onChat: (app: AppSummary, beside: boolean) => void;
  onCloseChat: () => void;
  /** An app was asked for: its task, to be shown. */
  onMade: (botId: string, key: string) => void;
  interactive: boolean;
  narrow: boolean;
  /** One pane at a time, where Back goes to the list of bots. */
  phone: boolean;
  /** The bot of the chat under this, which a new app is asked of first. */
  openBot: string | null;
  /** What the connection is waiting for, while it is. An open app says it itself. */
  strip: ReactNode;
}) {
  const bridge = useBridge();
  const [announcer, announce] = useAnnouncer();
  const runner = useActionRunner(announce);
  const [menu, setMenu] = useState<{
    app: string;
    trigger: HTMLElement;
    left: number;
    top: number;
  } | null>(null);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [access, setAccess] = useState<string | null>(null);
  const [look, setLook] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [making, setMaking] = useState(false);
  // What was typed for a new app stays when its sheet is closed.
  const [asked, setAsked] = useState("");
  const [query, setQuery] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const viewRef = useRef<HTMLElement>(null);

  const stamp = gatewayStamp(state.connection);
  const all = state.apps ?? [];
  const kept = keptApps(all);
  const app = nav.app === null ? null : (all.find((each) => each.id === nav.app) ?? null);
  const botOf = (each: AppSummary) => state.bots.find((bot) => bot.id === each.botId);
  const manages = interactive && state.connection.canManage;
  const makers = interactive
    ? listedBots(state).filter((bot) => startsChats(state.connection, bot))
    : [];

  // Opened, the page's title has the keyboard; back in the library, the app that was open.
  const was = useRef<string | null>(null);
  useEffect(() => {
    const row = was.current && viewRef.current?.querySelector(`[data-app="${was.current}"]`);
    was.current = nav.app;
    ((nav.app === null && (row as HTMLElement | null)) || heading.current)?.focus();
  }, [nav.app]);

  useEffect(() => {
    setHistory(null);
    setPreview(null);
    if (nav.app && !app) heading.current?.focus();
  }, [nav.app, app?.id]);

  const pin = (each: AppSummary) =>
    void runner.run(`${each.pinnedAt === null ? "pin" : "unpin"} ${each.name}`, async () => {
      await bridge.invoke({
        type: "pinApp",
        appId: each.id,
        pinned: each.pinnedAt === null,
        stamp,
      });
      announce(each.pinnedAt === null ? `Pinned ${each.name}` : `Unpinned ${each.name}`);
    });
  const remove = async (each: AppSummary, returnTo: HTMLElement) => {
    const records = await bridge.invoke({ type: "readApp", appId: each.id, stamp }).then(
      (detail) => (detail.values === undefined ? detail.recordCount : ("page" as const)),
      () => null,
    );
    setDialog({
      title: deleteTitle(each.name),
      body: <p>{deleteBody(records)}</p>,
      confirm: { label: "Delete", tone: "danger" },
      returnTo,
      onConfirm: async () => {
        await bridge.invoke({ type: "removeApp", appId: each.id, stamp });
        onNav(APPS_HOME);
        requestAnimationFrame(() => heading.current?.focus());
        runner.show({
          tone: "info",
          text: `Deleted ${each.name}`,
          action: {
            label: UNDO,
            undo: true,
            onSelect: () =>
              void runner.run(`put back ${each.name}`, async () => {
                await bridge.invoke({ type: "restoreApp", appId: each.id, stamp });
                announce(`${each.name} is back`);
              }),
          },
        });
      },
    });
  };

  const entries = (each: AppSummary, trigger: HTMLElement): MenuEntry[] => {
    const item = (label: string, icon: ReactNode, act: () => void, tone?: "danger"): MenuEntry => ({
      kind: "item",
      label,
      icon,
      ...(tone && { tone }),
      onSelect: () => {
        trigger.focus();
        setMenu(null);
        act();
      },
    });
    const open = app !== null;
    return [
      ...(interactive && (!open || narrow)
        ? [item(each.pinnedAt === null ? "Pin" : "Unpin", <PinIcon />, () => pin(each))]
        : []),
      ...(open
        ? [
            item("Designs…", <PaletteIcon />, () => setHistory("Designs")),
            item("What changed…", <HistoryIcon />, () => setHistory("What changed")),
            item("Export…", <DownloadIcon />, () => setHistory("Export")),
          ]
        : []),
      ...(manages ? [item(`${APP_WORDS.rename}…`, <EditIcon />, () => setLook(each.id))] : []),
      ...(open ? [] : [item(APP_WORDS.openChat, <ChatIcon />, () => onChat(each, false))]),
      ...(manages
        ? [
            ...(open
              ? [item(`${APP_WORDS.access}…`, <PeopleIcon />, () => setAccess(each.id))]
              : []),
            item("Delete…", <TrashIcon />, () => void remove(each, trigger), "danger"),
          ]
        : []),
    ];
  };
  const openMenu = (each: AppSummary, trigger: HTMLElement, at?: MouseEvent) => {
    if (menu && !at) return setMenu(null);
    const rect = trigger.getBoundingClientRect();
    setMenu({
      app: each.id,
      trigger,
      left: at ? at.clientX : rect.right - 220,
      top: at ? at.clientY : rect.bottom + 6,
    });
  };
  const ofMenu = menu && all.find((each) => each.id === menu.app);
  const ofLook = look && all.find((each) => each.id === look);
  const ofAccess = access && all.find((each) => each.id === access);

  const back = nav.app === null ? onClose : () => onNav(APPS_HOME);
  const backLabel =
    nav.app !== null ? "Back to apps" : phone ? "Back to bots" : "Back to conversation";
  const backButton = (
    <button
      type="button"
      className="icon-button r-back"
      aria-label={backLabel}
      title={backLabel}
      onClick={back}
    >
      <BackIcon />
    </button>
  );
  const notice = runner.notice && (
    <div className="r-notice-band">
      <RailNoticeLine notice={runner.notice} dismiss={runner.dismiss} onHold={runner.hold} />
    </div>
  );
  const loading = state.apps === undefined;
  const [hasRemoved, setHasRemoved] = useState(false);
  const deletedButton = useRef<HTMLButtonElement>(null);
  const { gatewayId, target } = stamp;
  useEffect(() => {
    if (nav.app || history || !state.apps || state.connection.status !== "connected") return;
    let here = true;
    bridge.invoke({ type: "listRemovedApps", stamp: { gatewayId, target } }).then(
      (removed) => {
        if (!here) return;
        if (!removed.length && deletedButton.current === document.activeElement)
          heading.current?.focus();
        setHasRemoved(removed.length > 0);
      },
      () => {},
    );
    return () => void (here = false);
  }, [bridge, gatewayId, target, nav.app, history, state.apps, state.connection.status]);
  const recentlyDeleted = hasRemoved && (
    <button
      ref={deletedButton}
      type="button"
      className="button a-deleted"
      data-variant="quiet"
      onClick={() => {
        runner.dismiss();
        setHistory("Recently deleted");
      }}
    >
      <TrashIcon /> Recently deleted
    </button>
  );
  const newApp = (
    <button
      type="button"
      className="button"
      data-variant="primary"
      data-testid="new-app"
      onClick={() => setMaking(true)}
    >
      <PlusIcon />
      {NEW_APP.title}
    </button>
  );

  const page =
    app !== null ? (
      <AppPage
        key={app.id}
        app={app}
        stamp={stamp}
        back={backButton}
        heading={heading}
        chat={nav.chat}
        preview={preview}
        connected={state.connection.status === "connected"}
        onEndPreview={() => setPreview(null)}
        interactive={interactive}
        manages={manages}
        narrow={narrow}
        notice={notice}
        run={runner.run}
        announce={announce}
        onChat={(shown) => (shown ? onChat(app, true) : onCloseChat())}
        onPin={() => pin(app)}
        onMenu={(trigger) => openMenu(app, trigger)}
        menuOpen={menu !== null}
      />
    ) : nav.app !== null ? (
      <>
        <header className="r-head">{backButton}</header>
        {strip}
        <div className="a-empty" role="status">
          <h1 ref={heading} tabIndex={-1}>
            {loading ? APP_WORDS.opening : APP_WORDS.gone.title}
          </h1>
          {!loading && (
            <>
              <p>{APP_WORDS.gone.body}</p>
              <button type="button" className="button" onClick={back}>
                {backLabel}
              </button>
            </>
          )}
        </div>
      </>
    ) : (
      <>
        <header className="r-head">
          {backButton}
          <h1 ref={heading} tabIndex={-1}>
            Apps
          </h1>
          <span className="spacer" />
          {makers.length > 0 && kept.length > 0 && newApp}
        </header>
        {strip}
        {kept.length === 0 ? (
          <>
            {notice}
            <div className="a-empty" data-testid="apps-empty">
              {loading ? (
                <p role="status">{APP_WORDS.opening}</p>
              ) : (
                <>
                  <span className="empty-mark">
                    <ShapesIcon />
                  </span>
                  <h2>{APPS_EMPTY.title}</h2>
                  <p>{APPS_EMPTY.body}</p>
                  {makers.length > 0 && newApp}
                  {recentlyDeleted}
                </>
              )}
            </div>
          </>
        ) : (
          <div className="r-body">
            {notice}
            {(kept.length >= FIND_FROM || query !== "") && (
              <input
                className="input a-find"
                type="search"
                aria-label="Search apps"
                placeholder="Search apps"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || query === "") return;
                  event.preventDefault();
                  setQuery("");
                }}
              />
            )}
            <Library
              apps={kept.filter((each) => {
                const words = query.trim().toLowerCase();
                return `${each.name}\n${botOf(each)?.name ?? ""}`.toLowerCase().includes(words);
              })}
              botOf={botOf}
              openMenuOf={menu?.app ?? null}
              onOpen={(each) => onNav({ app: each.id, chat: false })}
              onMenu={openMenu}
            />
            {recentlyDeleted}
          </div>
        )}
      </>
    );

  return (
    <main
      ref={viewRef}
      className="r-view a-view"
      aria-label={app?.name ?? "Apps"}
      data-app-open={nav.app !== null || undefined}
      data-narrow={narrow || undefined}
      data-testid="apps-view"
    >
      {page}
      {announcer}
      {menu && ofMenu && (
        <Menu
          label={ofMenu.name}
          className="rail-menu r-menu"
          style={{ left: menu.left, top: menu.top }}
          trigger={menu.trigger}
          entries={entries(ofMenu, menu.trigger)}
          fitWindow
          onClose={(refocus) => {
            if (refocus) menu.trigger.focus();
            setMenu(null);
          }}
        />
      )}
      {history && (history === "Recently deleted" ? nav.app === null : app) && (
        <AppHistory
          page={history}
          appId={nav.app}
          version={app?.version}
          stamp={stamp}
          interactive={interactive}
          manages={manages}
          phone={phone}
          onPreview={(n) => {
            setHistory(null);
            setPreview(n);
          }}
          onClose={() => setHistory(null)}
        />
      )}
      {dialog && <RailDialog spec={dialog} onClose={() => setDialog(null)} />}
      {ofAccess && (
        <AppAccessSheet
          app={ofAccess}
          bots={state.bots}
          stamp={stamp}
          onClose={() => setAccess(null)}
        />
      )}
      {ofLook && (
        <AppLookSheet
          app={ofLook}
          onSave={(next) => bridge.invoke({ type: "renameApp", appId: ofLook.id, ...next, stamp })}
          onClose={() => setLook(null)}
        />
      )}
      {making && makers.length > 0 && (
        <NewApp
          bots={makers}
          first={openBot}
          asked={asked}
          onAsked={setAsked}
          onClose={() => setMaking(false)}
          onMade={(botId, key) => {
            setMaking(false);
            setAsked("");
            onMade(botId, key);
          }}
        />
      )}
    </main>
  );
}

function Library({
  apps,
  botOf,
  openMenuOf,
  onOpen,
  onMenu,
}: {
  apps: AppSummary[];
  botOf: (app: AppSummary) => Bot | undefined;
  openMenuOf: string | null;
  onOpen: (app: AppSummary) => void;
  onMenu: (app: AppSummary, trigger: HTMLElement, at?: MouseEvent) => void;
}) {
  if (apps.length === 0)
    return (
      <p className="r-hint" role="status">
        No apps match
      </p>
    );
  return (
    <ul className="a-list" aria-label="Apps">
      {apps.map((app) => {
        const bot = botOf(app);
        const changed = rowTime(app.updatedAt);
        const news = app.proposed === null ? changed : APP_WORDS.proposed;
        return (
          <li key={app.id} data-menu-open={openMenuOf === app.id || undefined}>
            <button
              type="button"
              className="a-item"
              data-app={app.id}
              title={app.name}
              aria-label={[
                app.name,
                bot?.name,
                app.proposed === null ? `changed ${changed}` : APP_WORDS.proposed,
                app.pinnedAt !== null && "pinned",
              ]
                .filter(Boolean)
                .join(", ")}
              onClick={() => onOpen(app)}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu(app, event.currentTarget, event);
              }}
            >
              <AppTile icon={app.icon} tint={app.tint} />
              <span className="a-item-text">
                <span className="a-item-name">
                  <span>{app.name}</span>
                  {app.pinnedAt !== null && <PinIcon />}
                </span>
                <span className="a-item-line">
                  {bot && (
                    <>
                      <Avatar bot={bot} />
                      <span className="a-item-bot">{bot.name}</span>
                      <span>·</span>
                    </>
                  )}
                  <span>{news}</span>
                </span>
              </span>
            </button>
            <button
              type="button"
              className="icon-button a-more"
              data-variant="quiet"
              aria-label={`More for ${app.name}`}
              aria-haspopup="menu"
              aria-expanded={openMenuOf === app.id}
              onClick={(event) => onMenu(app, event.currentTarget)}
            >
              <MoreIcon />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
