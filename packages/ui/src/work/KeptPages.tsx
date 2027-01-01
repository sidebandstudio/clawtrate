// A page with something unfinished in it outlives the chat that shows it. The window draws each
// page of a chat from one place above every chat, into a host in the chat's row. As the row goes,
// the host moves to a lot out of sight, and it moves back once the same page is met again: its
// frame never starts over. A page put away writes nothing and hears nothing of its app's records
// (page-records.ts). Only the same page, on the same computer and pairing, gets it back. Apps draws
// it too, once the person opened its app from the chat with something unfinished in it (`hand`).
//
// A frame costs memory, so few are put away. One that has to go, or that can't be shown again as
// the bot made a new version since, leaves what was typed in it, to copy (`KeptWords`).
import {
  Fragment,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { MAX_APP_WRITES, type ClawtrateState } from "@clawtrate/core";
import { shallowEqual, useClawtrateSelector } from "../bridge.tsx";
import { CopyButton } from "../cards/parts.tsx";
import { holdRefused, holdWords, pageEditsHere } from "../unsent-here.ts";
import { PageSurface } from "./InteractivePage.tsx";
import { pageValues, type PageValues } from "./page-values.ts";
import "../apps/surface.css";

/** The most pages put away at once. */
export const MAX_PAGES_PUT_AWAY = 8;

/** An unfinished field: its label, what stands in it, and whether that was picked, or a password. */
export type TypedField = readonly [
  label: string,
  words: string,
  picked: boolean,
  password?: boolean,
];

type PageProps = ComponentProps<typeof PageSurface>;

interface Page {
  id: number;
  host: HTMLDivElement;
  place: string | null;
  version: string;
  /** What its place needs to show this version again. */
  about: unknown;
  /** `drawn`: in a chat or in Apps now. */
  view: { props: PageProps; drawn: boolean };
  /** Its app was opened in Apps from its chat: Apps draws this page while the chat doesn't. */
  handed: boolean;
  /** Drawn in Apps. */
  inApps: boolean;
  edited: boolean;
  /** Null: more than can be told. */
  typed: readonly TypedField[] | null;
  /** Those a new start of the page wouldn't fill in, as the page says. */
  unstored: readonly TypedField[] | null;
  /** What the page had stored when nothing in it was unfinished. */
  stored: PageValues;
  listeners: Set<() => void>;
}

type Where = [string | null, string, string, string, string, string | null];

/** The one place of a page: its computer, engine, pairing, task and file, and its app's id. */
export function usePagePlace(
  task: string | undefined,
  file: string | null | undefined,
  app: string | null = null,
): string | null {
  return useClawtrateSelector(({ botHomeId, connection }) => {
    const engine = connection.gatewayId ?? connection.saved?.engineId;
    if (!engine || !task || !file) return null;
    const where: Where = [botHomeId ?? null, engine, connection.pairingId ?? "", task, file, app];
    return JSON.stringify(where);
  });
}

// All views of an app share the entries that never reached its queue. The form itself
// stays with its own chat and file. Neither key includes the design or the open session.
export function useAppPlace(engine: string | null, pairing: string, app: string) {
  return useClawtrateSelector(
    ({ botHomeId }) => engine && JSON.stringify([botHomeId ?? null, engine, pairing, "", "", app]),
  );
}

function appOf(place: string) {
  const [home, engine, pairing, , , app] = JSON.parse(place) as Where;
  return app && JSON.stringify([home, engine, pairing, "", "", app]);
}

export const MAX_REFUSED_CHARS = 1_000_000;

type Refusal = {
  fields: readonly TypedField[];
  reason: string;
  frame: symbol;
  form: number;
  size: number;
  origin: WeakRef<TypedField> | undefined;
};
const sameField = (a: TypedField, b: TypedField) =>
  a[0] === b[0] &&
  a[2] === b[2] &&
  (a[1].trim() === b[1].trim() || (Number.isFinite(Number(a[1])) && Number(a[1]) === Number(b[1])));
const textOf = (fields: readonly TypedField[]) =>
  fields
    .filter(([, , picked]) => !picked)
    .map(([, words]) => words.trim())
    .sort();

/** The place a page had before it was saved as the app of `place`. */
function asPage(place: string | null): string | null {
  if (place === null) return null;
  const where = JSON.parse(place) as Where;
  return where[5] === null ? null : JSON.stringify([...where.slice(0, 5), null]);
}

type Now = Pick<ClawtrateState, "botHomeId" | "botHomes" | "connection" | "apps">;

/** Whether a page can't be met again: its computer, pairing or app is gone. */
function isGone(place: string, { botHomeId, botHomes, connection, apps }: Now): boolean {
  const [id, engine, pairing, , , app] = JSON.parse(place) as Where;
  const home = botHomes?.find((each) => each.id === id);
  if (id !== null && botHomes && (!home || home.ended || home.replaced)) return true;
  const known = home?.gatewayId ?? home?.engineId;
  if (known && known !== engine) return true;
  if (id !== (botHomeId ?? null)) return false;
  if (connection.status !== "connected" || connection.gatewayId === null) return false;
  if (connection.gatewayId !== engine) return !known;
  // A pairing's id can come after the welcome.
  if (pairing && !connection.pairingId) return false;
  if (pairing !== (connection.pairingId ?? "")) return true;
  return app !== null && apps !== undefined && !apps.some((each) => each.id === app);
}

/** Taking a frame out of the document and putting it back would start it over. */
export const movesFrames = () =>
  typeof Element !== "undefined" && typeof Element.prototype.moveBefore === "function";

function move(host: HTMLElement, to: HTMLElement | null): boolean {
  if (!movesFrames() || !host.isConnected || !to?.isConnected) return false;
  try {
    to.moveBefore(host, null);
  } catch {
    // The browser refused, and left it where it was.
  }
  return host.parentNode === to;
}

const storedBy = ({ view: { props } }: Page): PageValues =>
  props.result === undefined ? (props.app?.values() ?? []) : pageValues(props.result);
const SWITCHED: Record<string, readonly string[]> = {
  On: ["on", "true", "1"],
  Off: ["off", "false", "0"],
};

/** For recovery keep the whole form if anything is missing. For Refresh name the fields at risk. */
export function onlyTyped(
  all: readonly TypedField[],
  before: PageValues,
  now: PageValues,
  refresh?: PageValues,
): readonly TypedField[] {
  const since = now.filter(
    ([key, value]) => !before.some((was) => was[0] === key && was[1] === value),
  );
  // Whole values only: "20" is no part of "1200". A stored choice answers for one field.
  const next = refresh && new Map(refresh);
  const has = ([label, words, picked]: TypedField) => {
    const matches = (value: string) =>
      picked
        ? value === words || SWITCHED[words]?.includes(value)
        : value === words || value.includes(JSON.stringify(words));
    // Two fields can hold the same words. Prefer the field's own name when the page uses it.
    const named = next ? since.findIndex(([key]) => key.toLowerCase() === label.toLowerCase()) : -1;
    if (named >= 0 && !matches(since[named]![1])) return false;
    const at = named >= 0 ? named : since.findIndex(([, value]) => matches(value));
    if (at < 0) return false;
    const [key] = since[at]!;
    if (picked) since.splice(at, 1);
    // Only a key this frame wrote can stand for a field. The same words elsewhere don't count.
    if (!next) return true;
    const value = next.get(key);
    return value !== undefined && matches(value);
  };
  return next ? all.filter((field) => !has(field)) : all.every(has) ? [] : all;
}
const typedOnly = (page: Page) => onlyTyped(page.typed ?? [], page.stored, storedBy(page));

export function createKeptPages(lot: () => HTMLElement | null) {
  let pages: readonly Page[] = [];
  let made = 0;
  let now: Now | null = null;
  const left = new Map<string, { fields: readonly TypedField[]; hold(edited: boolean): void }>();
  const entries = new Map<string, Refusal[]>();
  const limited = new Set<string>();
  const listeners = new Set<() => void>();
  // The unfinished forms Apps opened itself, each by its app.
  const ownForms = new Map<symbol, string>();
  const ownForm = (app: string) => [...ownForms.values()].includes(app);
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };

  function unlisted(place: string, fields: readonly TypedField[]) {
    const app = appOf(place);
    const copies = app ? entries.get(app) : undefined;
    return copies
      ? fields.filter(
          (field) =>
            !copies.some(
              (copy) =>
                copy.origin?.deref() === field ||
                copy.fields.some((each) => sameField(each, field)),
            ),
        )
      : fields;
  }

  function changeEntries(app: string, next: Refusal[], full = false) {
    if (full) limited.add(app);
    else limited.delete(app);
    if (next.length || full) entries.set(app, next);
    else entries.delete(app);
    for (const { place } of pages) if (place && appOf(place) === app) count(place);
    holdRefused(app, next.length);
    tell();
  }

  // A clear starts a new form even if the same words are submitted again.
  // After a restart only the submitted text can identify an accepted copy.
  function entry(
    app: string,
    fields: readonly TypedField[] | null,
    mark = { frame: Symbol(), form: 0 },
    input?: TypedField,
  ) {
    // The app may have added words to this edit. Recognize it until the next keystroke.
    const origin = input && new WeakRef(input);
    const same = (copy: Refusal) => copy.frame === mark.frame && copy.form === mark.form;
    const text = textOf(fields ?? []);
    const copies = entries.get(app);
    const before =
      text.length &&
      (copies?.find(same) ??
        copies?.find(
          (copy) =>
            copy.frame !== mark.frame &&
            JSON.stringify(textOf(copy.fields)) === JSON.stringify(text),
        ));
    return (reason: string | undefined) => {
      const current = entries.get(app) ?? [];
      if (reason === undefined) {
        if (before && current.includes(before))
          changeEntries(
            app,
            current.filter((copy) => copy !== before),
          );
      } else if (fields?.length !== 0 && !(now && isGone(app, now))) {
        const others = current.filter((copy) => !same(copy));
        const size =
          fields?.reduce((sum, [label, words]) => sum + label.length + words.length, 0) ?? 0;
        const total = others.reduce((sum, copy) => sum + copy.size, size);
        if (!fields || others.length >= MAX_APP_WRITES || total > MAX_REFUSED_CHARS)
          return changeEntries(app, [...current], true);
        changeEntries(
          app,
          [...others, { ...mark, fields, reason, size, origin }],
          others.length + 1 === MAX_APP_WRITES || total === MAX_REFUSED_CHARS,
        );
      }
    };
  }

  /** Its words wait like others not sent: a quit asks about them. */
  function count(place: string | null) {
    if (place === null) return;
    const [, engine, , task, file] = JSON.parse(place) as Where;
    const words = (page: Page) => {
      if (page.typed === null) return true;
      // The engine has what a page kept as an app stored.
      const fields = page.view.props.app?.keepsValues ? typedOnly(page) : page.typed;
      return unlisted(place, fields).some(([, , picked]) => !picked);
    };
    const holds = left.has(place) || pages.some((page) => page.place === place && words(page));
    holdWords(`engine:${engine}|${task}|form:${file}`, holds);
  }
  function remove(page: Page) {
    if (!pages.includes(page)) return;
    pages = pages.filter((each) => each !== page);
    page.host.remove();
    count(page.place);
    tell();
  }
  /** The page goes, and what was typed in it stays. */
  function leave(page: Page) {
    const { place } = page;
    const fields = place === null ? [] : unlisted(place, typedOnly(page));
    if (place !== null && fields.length > 0) {
      const before = left.get(place);
      const hold = before?.hold ?? pageEditsHere();
      hold(true);
      left.set(place, { fields: [...(before?.fields ?? []), ...fields], hold });
    }
    remove(page);
  }
  function dismiss(place: string) {
    if (entries.has(place)) return changeEntries(place, []);
    left.get(place)?.hold(false);
    left.delete(place);
    count(place);
    tell();
  }
  const waiting = (place: string | null) =>
    place === null ? undefined : pages.find((page) => page.place === place && !page.view.drawn);
  function show(page: Page, view: Page["view"]) {
    page.view = view;
    for (const listener of [...page.listeners]) listener();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pages: () => pages,
    /** A page put away for `place`. */
    waiting,
    /** What `place` needs to show the page put away for it, or drawn in Apps, again. */
    about: (place: string | null) =>
      place === null
        ? undefined
        : pages.find((page) => page.place === place && (!page.view.drawn || page.inApps))?.about,
    /**
     * The app of `place` opens in Apps: what is unfinished in its page goes along. False when Apps
     * has other unfinished words for that app, and then nothing goes.
     */
    hand(place: string): boolean {
      const page = pages.find((each) => each.place === place && each.view.drawn && each.edited);
      if (!page) return true;
      const app = appOf(place)!;
      const others = pages.filter(
        (each) => each !== page && each.handed && each.place && appOf(each.place) === app,
      );
      if (ownForm(app) || others.some((each) => each.edited)) return false;
      for (const each of others) each.handed = false;
      page.handed = true;
      return true;
    },
    /** The place of the page Apps draws for `app`, once its chat has let go of it. */
    handed: (app: string | null) =>
      app === null || ownForm(app)
        ? undefined
        : (pages.find(
            ({ handed, place, view, inApps }) =>
              handed && place && (!view.drawn || inApps) && appOf(place) === app,
          )?.place ?? undefined),
    /** Apps has unfinished words of its own for `app`, until the answer is called. */
    holdOwn(app: string) {
      const key = Symbol();
      ownForms.set(key, app);
      return () => void ownForms.delete(key);
    },
    left: (place: string | null) => (place === null ? undefined : left.get(place)?.fields),
    entry,
    full: (app: string) => limited.has(app),
    unlisted,
    refused: (app: string | null) => (app ? entries.get(app) : undefined),
    dismiss,
    attach(
      slot: HTMLElement,
      place: string | null,
      version: string,
      about: unknown,
      props: PageProps,
      inApps = false,
    ) {
      // Saved as an app, a page starts over in its card. What was typed in it is listed there.
      const was = asPage(place);
      const listed = was === null ? undefined : left.get(was);
      if (was !== null && listed) {
        left.delete(was);
        left.set(place!, listed);
      }
      const saved = waiting(was);
      if (saved) {
        saved.place = place;
        leave(saved);
      }
      const back = waiting(place);
      if (back) {
        if (back.version === version && move(back.host, slot)) {
          back.host.removeAttribute("style");
          back.inApps = inApps;
          show(back, { props, drawn: true });
          props.onTyped?.(back.typed, back.unstored);
          return back;
        }
        leave(back);
      }
      const host = document.createElement("div");
      host.className = "kept-page";
      slot.append(host);
      const page: Page = {
        ...{ id: ++made, host, place, version, about, handed: inApps, inApps },
        ...{
          view: { props, drawn: true },
          edited: false,
          typed: [],
          unstored: [],
          stored: [],
          listeners: new Set(),
        },
      };
      pages = [...pages, page];
      tell();
      return page;
    },
    show,
    detach(page: Page) {
      const { place, host } = page;
      if (!pages.includes(page)) return;
      page.inApps = false;
      if (place === null || (now && isGone(place, now))) return remove(page);
      if (!page.edited) return leave(page);
      const older = waiting(place);
      if (older) leave(older);
      // At the size it has, so the page isn't laid out anew out of sight.
      const frame = host.querySelector("iframe");
      if (!move(host, lot())) return leave(page);
      host.style.width = `${frame?.clientWidth || 720}px`;
      host.style.height = `${frame?.clientHeight || 720}px`;
      pages = [...pages.filter((each) => each !== page), page];
      show(page, { ...page.view, drawn: false });
      const away = pages.filter(({ view }) => !view.drawn);
      const most = away.length - MAX_PAGES_PUT_AWAY;
      // Never one whose words can't be told.
      if (most > 0) for (const each of away.filter((p) => p.typed).slice(0, most)) leave(each);
      tell();
    },
    edited(page: Page, value: boolean) {
      if (!pages.includes(page)) return;
      page.edited = value;
      if (page.view.drawn) page.view.props.onEdited?.(value);
      // Saved in the meantime, or it stopped.
      else if (!value) leave(page);
    },
    typed(page: Page, typed: Page["typed"], unstored: Page["unstored"] = []) {
      page.typed = typed;
      page.unstored = unstored;
      if (page.view.drawn) page.view.props.onTyped?.(typed, unstored);
      if (typed?.length === 0) page.stored = storedBy(page);
      count(page.place);
    },
    /** The person gave up what is unfinished in the page at `place`. */
    forget(place: string | null) {
      if (place === null) return;
      for (const page of pages)
        if (page.place === place) {
          page.edited = false;
          page.typed = [];
          if (!page.view.drawn) remove(page);
        }
      count(place);
    },
    follow(state: Now) {
      now = state;
      for (const page of pages)
        if (!page.view.drawn && page.place !== null && isGone(page.place, state)) remove(page);
      for (const app of entries.keys()) if (isGone(app, state)) dismiss(app);
      for (const place of left.keys()) if (isGone(place, state)) dismiss(place);
    },
  };
}

const Pages = createContext<ReturnType<typeof createKeptPages> | null>(null);
export const useKeptPages = () => useContext(Pages);

/** Around everything that shows a chat, so it is there on every computer and in every view. */
export function KeptPages({ children }: { children: ReactNode }) {
  const lot = useRef<HTMLDivElement>(null);
  const [store] = useState(() => createKeptPages(() => lot.current));
  const pages = useSyncExternalStore(store.subscribe, store.pages, store.pages);
  const now = useClawtrateSelector<Now>(
    ({ botHomeId, botHomes, connection, apps }) => ({
      connection,
      ...(botHomeId !== undefined && { botHomeId }),
      ...(botHomes && { botHomes }),
      ...(apps && { apps }),
    }),
    shallowEqual,
  );
  useLayoutEffect(() => store.follow(now), [store, now]);
  return (
    <Pages.Provider value={store}>
      {children}
      <div ref={lot} className="kept-pages" inert />
      {pages.map((page) =>
        createPortal(<Drawn page={page} store={store} />, page.host, String(page.id)),
      )}
    </Pages.Provider>
  );
}

function Drawn({ page, store }: { page: Page; store: ReturnType<typeof createKeptPages> }) {
  const { props, drawn } = useSyncExternalStore(
    (listener) => {
      page.listeners.add(listener);
      return () => void page.listeners.delete(listener);
    },
    () => page.view,
  );
  const { source, title, result, app, fills } = props;
  // Put away, nothing of the chat it was in is told any more.
  const away: PageProps = {
    ...{ source, title, onClose() {}, onHeight() {} },
    ...(result !== undefined && { result }),
    ...(app && { app }),
    ...(fills !== undefined && { fills }),
  };
  return (
    <PageSurface
      {...(drawn ? props : away)}
      {...(app && { resting: !drawn })}
      putAway={!drawn}
      onEdited={(value) => store.edited(page, value)}
      onTyped={(typed, unstored) => store.typed(page, typed, unstored)}
    />
  );
}

/**
 * A `PageSurface` that keeps what is unfinished in it once its place goes. Another `version` at the
 * same place is another page: its caller gives it another key.
 */
export function KeptPage({
  place,
  version,
  about,
  inApps = false,
  ...props
}: PageProps & {
  place: string | null;
  version: string;
  about?: unknown;
  inApps?: boolean | undefined;
}) {
  const store = useContext(Pages);
  const slot = useRef<HTMLDivElement>(null);
  const page = useRef<Page | null>(null);
  // A frame stays with the place it was opened at. Only one with nothing in it gives way to one
  // put away, once the connection says where this is.
  const [at, setAt] = useState(place);
  const latest = useRef({ props, about });
  useLayoutEffect(() => {
    latest.current = { props, about };
    const here = page.current;
    if (!here) return;
    here.about = about;
    here.place ??= place;
    store!.show(here, { props, drawn: true });
    if (place !== at && !here.edited && store!.waiting(place)) setAt(place);
  });
  useLayoutEffect(() => {
    if (!store || !slot.current) return;
    const { props, about } = latest.current;
    const here = store.attach(slot.current, at, version, about, props, inApps);
    page.current = here;
    props.onEdited?.(here.edited);
    return () => {
      page.current = null;
      latest.current.props.onEdited?.(false);
      store.detach(here);
    };
  }, [store, at, version, inApps]);
  if (!store) return <PageSurface {...props} />;
  return <div ref={slot} className="kept-page" />;
}

/** Null when nothing is lost, empty when the page couldn't name the fields. Never show values. */
export function useDroppedFields(app: string | null, fields: readonly TypedField[] | null) {
  const store = useContext(Pages);
  const read = () => {
    if (!fields) return "";
    const lost = store && app ? store.unlisted(app, fields) : fields;
    if (!lost.length) return null;
    const labels = new Set(lost.map(([label]) => label).filter(Boolean));
    return [...labels].map((label) => `“${label}”`).join(", ");
  };
  return useSyncExternalStore(store?.subscribe ?? NEVER, read, read);
}

/** What was typed in a page that had to start over. */
export function KeptWords({ place, app = null }: { place: string | null; app?: string | null }) {
  const store = useContext(Pages);
  const read = () => store?.left(place);
  const left = useSyncExternalStore(store?.subscribe ?? NEVER, read, read);
  const readEntries = () => store?.refused(app);
  const copies = useSyncExternalStore(store?.subscribe ?? NEVER, readEntries, readEntries);
  if (!store || (!left && !copies)) return null;
  const groups = [
    ...(left ? [{ title: STARTED_OVER, fields: left }] : []),
    ...(copies ?? []).map(({ reason, fields }) => ({ title: reason + " You had typed:", fields })),
  ];
  const line = ([label, words, , password]: TypedField, hide = false) =>
    (label ? label + ": " : "") + (hide && password ? "••••••••" : words);
  const full = app && store.full(app);
  return (
    <div
      className="app-surface-bar"
      data-review=""
      data-refused={copies ? "" : undefined}
      role="group"
      aria-label={groups[0]?.title ?? FULL}
    >
      <p role="status">
        {full && <b>{FULL}</b>}
        {groups.map(({ title, fields }, i) => (
          <Fragment key={i}>
            <b>{title}</b>
            {fields.map((field, index) => (
              <span key={index}>{line(field, true)}</span>
            ))}
          </Fragment>
        ))}
      </p>
      <button
        type="button"
        className="button"
        data-variant="quiet"
        data-size="sm"
        onClick={() => {
          if (place && left) store.dismiss(place);
          if (app && copies) store.dismiss(app);
        }}
      >
        Discard
      </button>
      {groups.length > 0 && (
        <CopyButton
          words
          what="what you typed"
          text={groups
            .map(({ fields }) => fields.map((field) => line(field)).join("\n"))
            .join("\n\n")}
        />
      )}
    </div>
  );
}

const FULL = "There's no room to keep another entry.";
const STARTED_OVER = "This form started over. You had typed:";
const NEVER = () => () => {};
