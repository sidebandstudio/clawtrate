// Apps in the main pane (#6634): the library, and one app open in it, with what is done to either.
import {
  gatewayStamp,
  listedBots,
  type AppDetail,
  type AppSummary,
  type Bot,
  type ClawtrateState,
} from "@clawtrate/core";
import {
  createRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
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
import { folded } from "../menu-rows.ts";
import { RailDialog, RailNoticeLine, useActionRunner, type DialogSpec } from "../RailActions.tsx";
import { startsChats } from "../whose.ts";
import { AppAccessSheet } from "./AppAccessSheet.tsx";
import { AppHistory, type HistoryPage } from "./AppHistory.tsx";
import { AppLookSheet } from "./AppLookSheet.tsx";
import { AppPage, type AppPreview } from "./AppPage.tsx";
import { AppSurface } from "./AppSurface.tsx";
import { AppTile } from "./AppTile.tsx";
import { APPS_HOME, keptApps, type AppsNav } from "./nav.ts";
import { NewApp, type AppRequest, type SetAppRequest } from "./NewApp.tsx";
import { APP_WORDS, APPS_EMPTY, deleteBody, deleteTitle, NEW_APP } from "./words.ts";
import { pendingAppWrites } from "./open-apps.ts";
import "./apps.css";

/** With this many apps the library has a search. */
const FIND_FROM = 9;

const chatHasFocus = () =>
  typeof document !== "undefined" &&
  document.getElementById("app-chat")?.contains(document.activeElement);

export function AppsView({
  request,
  onRequest,
  state,
  nav: visit,
  resting = false,
  onEdited,
  covered = false,
  under = false,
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
  request: AppRequest | null;
  onRequest: SetAppRequest;
  state: ClawtrateState;
  nav: AppsNav | null;
  resting?: boolean;
  onEdited?: (holds: boolean) => void;
  /** Settings or the sidebar covers the pane while this visit stays open. */
  covered?: boolean;
  /** The chat lies over the app. */
  under?: boolean;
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
  const shown = visit !== null;
  const nav = visit ?? APPS_HOME;
  const bridge = useBridge();
  const [announcer, announce] = useAnnouncer();
  const runner = useActionRunner(announce);
  const [unsaved, setUnsaved] = useState(0);
  const [preview, setPreview] = useState<AppPreview | null>(null);
  const [action, setAction] = useState<
    | { kind: "history"; page: HistoryPage; app: string | null }
    | { kind: "menu"; app: string; trigger: HTMLElement; left: number; top: number }
    | { kind: "access" | "look" | "delete"; app: string; trigger: HTMLElement }
    | null
  >(null);
  const [hasRemoved, setHasRemoved] = useState(false);
  const [making, setMaking] = useState(false);
  const [query, setQuery] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  // A late answer from a visit that ended must never close a newer visit.
  const viewRef = useMemo(() => (shown ? createRef<HTMLElement>() : null), [shown]);

  const stamp = gatewayStamp(state.connection);
  const all = state.apps ?? [];
  const kept = shown ? keptApps(all) : [];
  const app = nav.app === null ? null : (all.find((each) => each.id === nav.app) ?? null);
  const botOf = (each: AppSummary) => state.bots.find((bot) => bot.id === each.botId);
  const manages = interactive && state.connection.canManage;
  const makers =
    shown && interactive
      ? listedBots(state).filter((bot) => startsChats(state.connection, bot))
      : [];

  // Opened, the page's title has the keyboard; back in the library, the app that was open.
  const was = useRef<string | null>(null);
  useEffect(() => {
    const row = was.current && viewRef?.current?.querySelector(`[data-app="${was.current}"]`);
    was.current = nav.app;
    ((nav.app === null && (row as HTMLElement | null)) || heading.current)?.focus();
  }, [nav.app, viewRef]);

  // Check while the chat is still in the document. Removing it leaves focus on the body.
  const fromChat = !nav.chat && app?.botId === "" && chatHasFocus();
  useLayoutEffect(() => {
    if (fromChat) heading.current?.focus();
  }, [fromChat]);

  useEffect(() => {
    setAction(null);
    setPreview(null);
    if (!shown) return;
    // Gone while the person writes in the chat beside it: they go on typing there.
    if (nav.app && !app && !chatHasFocus()) heading.current?.focus();
  }, [shown, nav.app, app?.id]);

  useEffect(() => {
    if (shown) return;
    setMaking(false);
    setQuery("");
    setHasRemoved(false);
    runner.dismiss();
  }, [shown, runner.dismiss]);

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
  const selected = action && all.find((each) => each.id === action.app);
  if (state.apps && action?.app && !selected) setAction(null);
  const history = action?.kind === "history" ? action.page : null;
  const menu = action?.kind === "menu" ? action : null;
  const deleting = action?.kind === "delete" ? selected : null;
  const [detail, setDetail] = useState<AppDetail | null>();
  const { gatewayId, target } = stamp;
  const deletingId = deleting?.id;
  useEffect(() => {
    if (!deletingId) {
      setDetail(undefined);
      return;
    }
    let shown = true;
    bridge.invoke({ type: "readApp", appId: deletingId, stamp: { gatewayId, target } }).then(
      (next) => {
        if (shown) setDetail(next);
      },
      () => {
        if (shown) setDetail(null);
      },
    );
    return () => void (shown = false);
  }, [bridge, deletingId, deleting?.changed, gatewayId, target]);

  const remove = (each: AppSummary, returnTo: HTMLElement): DialogSpec => {
    const count =
      detail?.changed !== each.changed
        ? null
        : detail.values === undefined
          ? detail.recordCount
          : "page";
    return {
      title: deleteTitle(each.name),
      body: <p>{deleteBody(count)}</p>,
      confirm: { label: "Delete", tone: "danger" },
      returnTo,
      onConfirm: async () => {
        await bridge.invoke({ type: "removeApp", appId: each.id, stamp });
        if (!viewRef?.current) return;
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
    };
  };

  const entries = (each: AppSummary, trigger: HTMLElement): MenuEntry[] => {
    const item = (label: string, icon: ReactNode, act: () => void, tone?: "danger"): MenuEntry => ({
      kind: "item",
      label,
      icon,
      ...(tone && { tone }),
      onSelect: () => {
        trigger.focus();
        setAction(null);
        act();
      },
    });
    const show = (kind: "access" | "look" | "delete") => () =>
      setAction({ kind, app: each.id, trigger });
    const past = (page: HistoryPage) => () => {
      const engine = gatewayId ?? state.connection.saved?.engineId;
      if (page === "Export" && engine) setUnsaved(pendingAppWrites(engine, each.id));
      setAction({ kind: "history", app: each.id, page });
    };
    const open = app !== null;
    return [
      ...(interactive && (!open || narrow)
        ? [item(each.pinnedAt === null ? "Pin" : "Unpin", <PinIcon />, () => pin(each))]
        : []),
      ...(open
        ? [
            item("Designs…", <PaletteIcon />, past("Designs")),
            item("What changed…", <HistoryIcon />, past("What changed")),
            ...(preview ? [] : [item("Export…", <DownloadIcon />, past("Export"))]),
          ]
        : []),
      ...(manages ? [item(`${APP_WORDS.rename}…`, <EditIcon />, show("look"))] : []),
      ...(open || !each.botId
        ? []
        : [item(APP_WORDS.openChat, <ChatIcon />, () => onChat(each, false))]),
      ...(manages
        ? [
            ...(open ? [item(`${APP_WORDS.access}…`, <PeopleIcon />, show("access"))] : []),
            item("Delete…", <TrashIcon />, show("delete"), "danger"),
          ]
        : []),
    ];
  };
  const openMenu = (each: AppSummary, trigger: HTMLElement, at?: MouseEvent) => {
    if (menu && !at) return setAction(null);
    const rect = trigger.getBoundingClientRect();
    setAction({
      kind: "menu",
      app: each.id,
      trigger,
      left: at ? at.clientX : rect.right - 220,
      top: at ? at.clientY : rect.bottom + 6,
    });
  };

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
  const deletedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shown || nav.app || history || !state.apps || state.connection.status !== "connected")
      return;
    let here = true;
    bridge.invoke({ type: "listRemovedApps", stamp: { gatewayId, target } }).then(
      (removed) => {
        if (!here) return;
        if (!removed.length && deletedButton.current === document.activeElement)
          heading.current?.focus();
        setHasRemoved(removed.length > 0);
      },
      () => {
        if (here) setHasRemoved(true);
      },
    );
    return () => void (here = false);
  }, [bridge, gatewayId, target, shown, nav.app, history, state.apps, state.connection.status]);
  const recentlyDeleted = hasRemoved && (
    <button
      ref={deletedButton}
      type="button"
      className="button a-deleted"
      data-variant="quiet"
      onClick={() => {
        runner.dismiss();
        setAction({ kind: "history", app: null, page: "Recently deleted" });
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
      onClick={() => {
        if (!request)
          onRequest({
            chosen:
              makers.find((bot) => bot.id === openBot)?.id ??
              makers.find((bot) => bot.isDefault)?.id ??
              makers[0]!.id,
            asked: "",
          });
        setMaking(true);
      }}
    >
      <PlusIcon />
      {NEW_APP.title}
    </button>
  );

  const pages = (
    <AppPages
      key="pages"
      all={all}
      resting={resting}
      onEdited={onEdited}
      connection={state.connection}
      current={covered ? null : app}
      under={under}
      heading={nav.chat ? undefined : heading}
      preview={preview !== null}
      onUnsaved={setUnsaved}
    />
  );
  if (!shown) return <main>{pages}</main>;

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
        covered={covered}
        connected={state.connection.status === "connected"}
        onPreview={setPreview}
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
                const words = folded(query.trim());
                return folded(`${each.name}\n${botOf(each)?.name ?? ""}`).includes(words);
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
      {pages}
      {announcer}
      {menu && selected && (
        <Menu
          label={selected.name}
          className="rail-menu r-menu"
          style={{ left: menu.left, top: menu.top }}
          trigger={menu.trigger}
          entries={entries(selected, menu.trigger)}
          fitWindow
          onClose={(refocus) => {
            if (refocus) menu.trigger.focus();
            setAction(null);
          }}
        />
      )}
      {history && (history === "Recently deleted" ? nav.app === null : app) && (
        <AppHistory
          page={history}
          unsaved={unsaved}
          appId={nav.app}
          version={app?.version}
          stamp={stamp}
          interactive={interactive && !preview}
          manages={manages}
          phone={phone}
          onPreview={(n) => {
            setAction(null);
            setPreview({ n, proposed: false });
          }}
          onClose={() => setAction(null)}
        />
      )}
      {action?.kind === "delete" && deleting && detail !== undefined && (
        <RailDialog spec={remove(deleting, action.trigger)} onClose={() => setAction(null)} />
      )}
      {action?.kind === "access" && selected && (
        <AppAccessSheet
          app={selected}
          bots={state.bots}
          stamp={stamp}
          onClose={() => setAction(null)}
        />
      )}
      {action?.kind === "look" && selected && (
        <AppLookSheet
          app={selected}
          onSave={(next) =>
            bridge.invoke({ type: "renameApp", appId: selected.id, ...next, stamp })
          }
          onClose={() => setAction(null)}
        />
      )}
      {making && request && (
        <NewApp
          bots={makers}
          request={request}
          onRequest={onRequest}
          onClose={() => setMaking(false)}
          onMade={(botId, key) => {
            if (!viewRef?.current) return;
            setMaking(false);
            onRequest(null);
            onMade(botId, key);
          }}
        />
      )}
    </main>
  );
}

/** Keep unfinished forms and the two most recent other apps. Moving an iframe would reload it. */
function AppPages({
  all,
  resting,
  onEdited,
  connection,
  current,
  under,
  heading,
  preview,
  onUnsaved,
}: {
  all: readonly AppSummary[];
  resting: boolean;
  onEdited: ((holds: boolean) => void) | undefined;
  connection: ClawtrateState["connection"];
  current: AppSummary | null;
  under: boolean;
  heading: RefObject<HTMLHeadingElement | null> | undefined;
  preview: boolean;
  onUnsaved: (count: number) => void;
}) {
  const [recent, setRecent] = useState<AppSummary[]>([]);
  const [edited, setEdited] = useState<string[]>([]);
  const [resets, setResets] = useState(new Map<string, number>());
  const candidates = recent.flatMap((old) => {
    const app = all.find(({ id }) => id === old.id);
    if (!app || app.id === current?.id || (app.version !== old.version && !edited.includes(app.id)))
      return [];
    return [app];
  });
  // A preview must not reopen the hidden app after its access was reduced.
  if (current && (!preview || recent.some(({ id }) => id === current.id)))
    candidates.unshift(current);
  const unedited = resting ? [] : candidates.filter(({ id }) => !edited.includes(id)).slice(0, 2);
  const pages = candidates.filter((app) => edited.includes(app.id) || unedited.includes(app));
  if (pages.length !== recent.length || pages.some((app, i) => app !== recent[i])) setRecent(pages);
  const holds = pages.some(({ id }) => edited.includes(id));
  const report = useEffectEvent(() => onEdited?.(holds));
  useLayoutEffect(() => report(), [holds, all, connection]);
  return pages
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map((app) => {
      const here = current?.id === app.id;
      const hidden = !here || preview;
      return (
        <div key={app.id} className="a-surface" hidden={hidden} inert={hidden}>
          <WatchAccess
            app={app}
            connection={connection}
            resting={resting}
            onReduced={(returning) => {
              if (hidden) setRecent((list) => list.filter(({ id }) => id !== app.id));
              // It may have been opened again while the read on return was in flight.
              else if (returning)
                setResets((old) => new Map(old).set(app.id, (old.get(app.id) ?? 0) + 1));
            }}
          />
          <AppSurface
            key={resets.get(app.id)}
            app={app}
            resting={hidden}
            under={under}
            fallbackFocus={heading}
            onUnsaved={here ? onUnsaved : undefined}
            onEdited={(value) =>
              setEdited((ids) => {
                if (ids.includes(app.id) === value) return ids;
                return value ? [...ids, app.id] : ids.filter((id) => id !== app.id);
              })
            }
          />
        </div>
      );
    });
}

// Saving a value also advances updatedAt, and a record can arrive with an access change.
// Keep only the grants from each read. A reconnect retries an interrupted read.
function WatchAccess({
  app: { id, updatedAt, changed },
  connection: { gatewayId, target, status },
  resting,
  onReduced,
}: {
  app: AppSummary;
  connection: ClawtrateState["connection"];
  resting: boolean;
  onReduced: (returning: boolean) => void;
}) {
  const bridge = useBridge();
  const reduced = useEffectEvent(onReduced);
  const recheck = useRef(false);
  const last = useRef<Pick<AppDetail, "updatedAt" | "changed" | "access"> | null>(null);
  useEffect(() => {
    if (status !== "connected") {
      // Removing a bot can remove its grant without changing the app's own timestamp.
      if (resting) recheck.current = true;
      return;
    }
    const before = last.current;
    if (!recheck.current && before?.updatedAt === updatedAt && before.changed === changed) return;
    let live = true;
    bridge.invoke({ type: "readApp", appId: id, stamp: { gatewayId, target } }).then(
      ({ access }) => {
        if (!live) return;
        const returning = recheck.current;
        recheck.current = false;
        last.current = { updatedAt, changed, access };
        if (
          before?.access.some(({ botId, level }) => {
            const now = access.find((each) => each.botId === botId);
            return !now || (level === "change" && now.level === "read");
          })
        )
          reduced(returning);
      },
      () => {},
    );
    return () => void (live = false);
  }, [bridge, id, updatedAt, changed, gatewayId, target, status, resting]);
  return null;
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
