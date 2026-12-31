// A picture in the conversation, opened larger (F-117's first slice): a preview
// is a button, and Enter or a click opens the picture over the whole app. Escape,
// the Close button or the backdrop closes it; focus stays inside while it is
// open and goes back to the preview after. The view draws the same bytes the
// preview drew, with the same text alternative, and fetches nothing.
//
// Its menu (#1385; work-pane.md, "The card's menu", F-305, F-306): on the picture and in the
// view, by right-click, Shift+F10 or the Menu key, or the More button that shows on hover or
// focus (always on touch). Open; Copy image; Save image…; Open in default app, each only where
// it can act. They use the bytes the picture was drawn from, its `data:` address, so nothing is
// fetched again, except that Save image… on a smaller copy reads the original at the press
// (`original-picture.ts`). What an item couldn't do is said on screen, where its menu was.
//
// Zoom and pan (F-117; ZoomView.tsx): the view opens with the picture fitted to the window, and
// in the Work pane the picture's body zooms in place, fitted to the pane's width at first.

import {
  MAX_OPENED_PICTURE_PIXELS,
  MAX_OPENED_PICTURE_SIDE,
  MAX_PICTURE_BYTES,
  pictureBytes,
  pictureFileName,
  toBase64,
  type ClawtrateBridge,
  type SavedPlace,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useBridgeIfAny } from "./bridge.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { takesText } from "./history.ts";
import { CloseIcon, MoreIcon } from "./icons.tsx";
import { Menu, type MenuEntry } from "./Menu.tsx";
import { hasOriginal, saveOriginal, type OriginalPicture } from "./original-picture.ts";
import { downloadBytes, type DownloadOutcome } from "./work/download.ts";
import { useZoom } from "./ZoomView.tsx";
import type { View } from "./zoom.ts";

/** Where a menu opens: at the pointer, or under the control that opened it. */
type Point = { x: number; y: number };

/** The menu's width (`.menu`), to keep it inside the window. */
const MENU_WIDTH = 232;

/** Whether this page can put an image on the clipboard. */
const canCopyImage = () =>
  typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function";

/**
 * The clipboard takes an image as PNG: a PNG goes as its own bytes, any other type drawn is
 * decoded here and drawn once into a PNG of the same pixels.
 */
async function asPng(bytes: Uint8Array, type: string): Promise<Blob> {
  const blob = new Blob([new Uint8Array(bytes)], { type });
  if (type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (png) => (png ? resolve(png) : reject(new Error("The picture couldn't be copied."))),
        "image/png",
      ),
    );
  } finally {
    bitmap.close();
  }
}

/**
 * A PNG of the picture as it is decoded on screen, drawn here: what the desktop host opens in the
 * default app, so what reaches its disk is a picture this page drew, never the file as it came.
 * At its own size, or, for a large photo, as large as the host takes. Any failure to draw it, a
 * canvas without a context included, rejects with one sentence.
 */
async function drawnPng(image: HTMLImageElement): Promise<Blob> {
  const { naturalWidth: width, naturalHeight: height } = image;
  let scale = Math.min(
    1,
    MAX_OPENED_PICTURE_SIDE / Math.max(width, height),
    Math.sqrt(MAX_OPENED_PICTURE_PIXELS / (width * height)),
  );
  for (;;) {
    const png = await pngAt(image, scale);
    if (png.size <= MAX_PICTURE_BYTES) return png;
    // A smaller picture holds more detail in each pixel, so each step is at least a tenth.
    scale *= Math.min(0.9, Math.sqrt(MAX_PICTURE_BYTES / png.size));
  }
}

async function pngAt(image: HTMLImageElement, scale: number): Promise<Blob> {
  const failed = new Error("The picture couldn't be drawn.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
  try {
    const context = canvas.getContext("2d");
    if (!context) throw failed;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } catch {
    throw failed;
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(failed)), "image/png"),
  );
}

/**
 * The menu's items for a picture drawn from `url` into `image`, each only where it can act. With
 * `original`, `url` is a smaller copy of it; `failed`, a save of the original failed before.
 */
function pictureEntries(
  bridge: ClawtrateBridge | null,
  url: string,
  image: HTMLImageElement | null,
  name: string | null,
  announce: (text: string) => void,
  fail: (text: string) => void,
  saved: (place: SavedPlace, text: string) => void,
  done: () => void,
  open: (() => void) | null,
  original: (OriginalPicture & { failed: boolean; onFailed: () => void }) | undefined,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (open) entries.push({ kind: "item", label: "Open", onSelect: open });
  const picture = pictureBytes(url);
  if (!picture) return entries;
  const { bytes, type } = picture;
  const fileName = pictureFileName(name, type);
  // Copy and Open give a PNG of what is drawn: of a GIF one still picture, and of a smaller copy
  // no more than that copy.
  const still = !original && type === "image/gif" ? { note: "Still picture" } : {};
  if (canCopyImage())
    entries.push({
      kind: "item",
      label: original ? "Copy smaller image" : "Copy image",
      ...still,
      onSelect: () => {
        done();
        // The item's promise goes to the clipboard at once, while the press still counts.
        navigator.clipboard.write([new ClipboardItem({ "image/png": asPng(bytes, type) })]).then(
          () => announce(original ? "Copied a smaller image" : "Copied the image"),
          () => fail("Couldn't copy the image."),
        );
      },
    });
  if (!bridge) return entries;
  const save = (label: string, run: () => Promise<DownloadOutcome | null>, onFailed?: () => void) =>
    entries.push({
      kind: "item",
      label,
      onSelect: () => {
        done();
        void run().then((outcome) => {
          if (outcome?.ok)
            return outcome.place
              ? saved(outcome.place, outcome.announcement)
              : announce(outcome.announcement);
          if (!outcome) return;
          fail(`${outcome.announcement} ${outcome.detail ?? ""}`.trim());
          if (!outcome.busy) onFailed?.();
        });
      },
    });
  const held = () => downloadBytes(bridge, fileName, bytes);
  const there = !original || hasOriginal(bridge, original);
  if (!original) save("Save image…", held);
  else if (there) save("Save image…", () => saveOriginal(bridge, original), original.onFailed);
  if (original && (!there || original.failed)) save("Save smaller preview…", held);
  if (bridge.openPicture && image) {
    const openPicture = bridge.openPicture.bind(bridge);
    const pngName = pictureFileName(name, "image/png");
    entries.push({
      kind: "item",
      label: "Open in default app",
      ...(original ? { note: "Smaller preview" } : still),
      onSelect: () => {
        done();
        drawnPng(image)
          .then((png) => png.arrayBuffer())
          .then((data) => openPicture({ name: pngName, data }))
          .then(
            (result) => {
              if (result.status === "cancelled") return;
              const error =
                result.status === "failed"
                  ? `Couldn't open ${pngName}. ${result.message}`
                  : undefined;
              if (result.saved) {
                const where = result.saved.downloads
                  ? "Saved in Downloads"
                  : "Saved in the folder you chose";
                saved(result.saved, error ? `${where}. ${error}` : where);
              } else if (error) fail(error);
            },
            (error: unknown) =>
              fail(
                `Couldn't open ${pngName}. ${error instanceof Error ? error.message : String(error)}`,
              ),
          );
      },
    });
  }
  return entries;
}

/** Shift+F10 or the Menu key: the keyboard's way to a menu. */
const asksForMenu = (event: KeyboardEvent) =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

/** A key with Control, Command or Option is the app's or the system's, never the zoom's. */
const plainKey = (event: KeyboardEvent) => !event.ctrlKey && !event.metaKey && !event.altKey;

/** Under `element`'s bottom right corner, the menu's right edge on it. */
const under = (element: HTMLElement | null): Point => {
  const rect = element?.getBoundingClientRect();
  return rect ? { x: rect.right - MENU_WIDTH, y: rect.bottom + 4 } : { x: 8, y: 8 };
};

/** Whether a key or a context menu event comes from inside a picture's open menu. */
const inMenu = (event: { target: EventTarget }) =>
  event.target instanceof Element && event.target.closest(".picture-menu") !== null;

/**
 * Where focus goes back to in the large view `view` as its menu closes: `from`, what had focus as
 * the menu opened, while it is still one of the view's own buttons that Tab reaches; else Close.
 */
const backInView = (view: HTMLElement | null, from: Element | null) =>
  from instanceof HTMLButtonElement &&
  from.isConnected &&
  !from.disabled &&
  from.tabIndex >= 0 &&
  view?.contains(from)
    ? from
    : view?.querySelector<HTMLElement>(".picture-viewer-close");

/** The picture's menu, at `at`, kept inside the window, over everything (the view included). */
function PictureMenu({
  at,
  label,
  entries,
  trigger,
  onClose,
}: {
  at: Point;
  label: string;
  entries: MenuEntry[];
  trigger: HTMLElement | null;
  onClose: (refocus: boolean) => void;
}) {
  return createPortal(
    <Menu
      label={label}
      className="rail-menu picture-menu"
      style={{
        left: Math.max(8, Math.min(at.x, innerWidth - MENU_WIDTH - 8)),
        top: Math.max(8, Math.min(at.y, innerHeight - 8 - 40 * entries.length)),
      }}
      entries={entries}
      trigger={trigger}
      onClose={onClose}
    />,
    document.querySelector(".app") ?? document.body,
  );
}

/**
 * What an item of the menu couldn't do, where the menu was, until the next press, key or scroll. A
 * press on it closes it alone, as Escape does, and typing in a field leaves it: its answer can come
 * while the person writes.
 */
type PictureNotice = { at: Point; text: string; reveal?: { label: string; show: () => void } };
function PictureMessage({ at, text, reveal, onClose }: PictureNotice & { onClose: () => void }) {
  const said = useRef<HTMLParagraphElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onDown = (event: Event) => {
      if (!said.current?.contains(event.target as Node)) onClose();
    };
    const from = document.activeElement;
    returnTo.current = from instanceof HTMLElement ? from : null;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        reveal &&
        event.target === from &&
        event.key === "Tab" &&
        !event.shiftKey &&
        !takesText(from)
      ) {
        event.preventDefault();
        event.stopPropagation();
        said.current?.querySelector("button")?.focus();
        return;
      }
      if (reveal && said.current?.contains(event.target as Node)) {
        if (event.key === "Enter" || event.key === " ") return;
        if (from instanceof HTMLElement) from.focus();
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      } else if (takesText(event.target as Element)) return;
      onClose();
    };
    addEventListener("pointerdown", onDown, true);
    addEventListener("keydown", onKey, true);
    addEventListener("wheel", onClose, true);
    return () => {
      removeEventListener("pointerdown", onDown, true);
      removeEventListener("keydown", onKey, true);
      removeEventListener("wheel", onClose, true);
    };
  }, [onClose, reveal]);
  return (
    <p
      ref={said}
      className={`menu rail-menu picture-menu picture-failed${reveal ? " picture-saved" : ""}`}
      data-testid={reveal ? "picture-saved" : "picture-failed"}
      onClick={(event) => {
        // Never a press on what holds the picture, a slide for one.
        event.stopPropagation();
        if (reveal && said.current?.contains(document.activeElement)) returnTo.current?.focus();
        onClose();
      }}
      style={{
        left: Math.max(8, Math.min(at.x, innerWidth - MENU_WIDTH - 8)),
        top: Math.max(8, Math.min(at.y, innerHeight - 8 - 120)),
      }}
    >
      {reveal ? (
        <>
          <span>{text}</span>
          <button type="button" onClick={reveal.show}>
            {reveal.label}
          </button>
        </>
      ) : (
        text
      )}
    </p>
  );
}

export function PictureViewer({
  url = "",
  content,
  alt,
  onClose,
  onStep,
  onMenu,
  menu,
  announcer,
  view,
}: {
  url?: string;
  /** Instead of a picture, an element of a given size, zoomed as one: a deck's slide (F-652). */
  content?: { node: ReactNode; size: { width: number; height: number } };
  alt: string;
  onClose: () => void;
  /** Left and Right at fit: the previous and the next picture, where there are several. */
  onStep?: ((direction: 1 | -1) => void) | undefined;
  /** Open the picture's menu at a point, from `trigger`; absent where the picture has none. */
  onMenu?: ((at: Point, trigger: HTMLElement | null) => void) | undefined;
  /** The menu while it is open, and the line that says what an item did. */
  menu?: ReactNode;
  announcer?: ReactNode;
  /** Set to the view's element while it is open. */
  view?: RefObject<HTMLDivElement | null>;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  const zoom = useZoom({
    url,
    content,
    // A slide opens where its text reads, on a phone too; a picture opens fitted, as before.
    fillTall: content !== undefined,
    alt,
    acrossWidth: false,
    onBackground: onClose,
    onImageMenu:
      onMenu &&
      ((event: MouseEvent) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY }, null);
      }),
  });
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    // No key reaches the app's shortcuts behind the view while it is open.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      // Focus goes round the view's controls, Fit, Actual size and More to Close, and never
      // leaves it; from anywhere else in it (its menu, the picture) Tab goes to Close. Tab with
      // Control, Alt or Command moves nothing: no shortcut acts behind the view.
      event.preventDefault();
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const stops = [
        ...event.currentTarget.querySelectorAll<HTMLElement>("button:not([tabindex='-1'])"),
      ].filter((stop) => !stop.closest(".picture-menu"));
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next =
        at === -1 ? null : stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length];
      (next ?? close.current)?.focus();
    } else if (onMenu && asksForMenu(event)) {
      // Asked again from inside the open menu, it stays as it is, with its focused item and what it
      // was opened from; the browser's own menu never opens.
      event.preventDefault();
      if (!inMenu(event)) onMenu(under(more.current), more.current);
    } else if (plainKey(event)) {
      const { handled, step } = zoom.onKey(event.key);
      if (handled || (step && onStep)) event.preventDefault();
      if (step) onStep?.(step);
    }
  };
  return createPortal(
    <div
      className="picture-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      // A click on the picture keeps focus inside, so Escape still closes it.
      tabIndex={-1}
      data-testid="picture-viewer"
      ref={view}
      onKeyDown={onKey}
      onContextMenu={(event) => {
        // Windows sends the Menu key's own context menu event as the key comes up, at the item the
        // menu opened on: the browser's menu never opens over the picture's.
        if (inMenu(event)) event.preventDefault();
      }}
    >
      {/* The backdrop is for a pointer; Close is the named way out. */}
      <div className="picture-viewer-scrim" aria-hidden="true" onClick={onClose} />
      {zoom.picture}
      {/* The zoom at the left and More and Close at the right, on a second row when narrow. */}
      <div className="picture-viewer-bar">
        <div className="picture-viewer-zoom">{zoom.controls}</div>
        <div className="picture-viewer-controls">
          {/* A Tab stop too (#1572); Shift+F10 or the Menu key opens its menu from anywhere. */}
          {onMenu && (
            <button
              type="button"
              className="picture-viewer-more"
              ref={more}
              aria-label="More"
              title="More"
              aria-haspopup="menu"
              onClick={(event) => onMenu(under(event.currentTarget), event.currentTarget)}
            >
              <MoreIcon />
            </button>
          )}
          <button
            type="button"
            className="picture-viewer-close"
            data-closes-larger=""
            ref={close}
            onClick={onClose}
          >
            <CloseIcon />
            <span>Close</span>
          </button>
        </div>
      </div>
      {menu}
      {announcer}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

/**
 * The Work pane's picture body (F-117): the picture zooms and pans where it is, fitted to the
 * pane's width at first. It is a stop for the keyboard, named by the picture's text: `+`, `-`,
 * `0` and the arrows act on it, Enter opens it larger, and Shift+F10 or the Menu key opens its
 * menu; Tab goes on to its zoom group's Fit, Actual size and Open larger. At fit the arrows and
 * the wheel scroll the pane as before.
 */
function PanePicture({
  url,
  alt,
  stop,
  image,
  onLoad,
  onError,
  onMenu,
  onOpen,
  more,
  place,
}: {
  url: string;
  alt: string;
  stop: RefObject<HTMLDivElement | null>;
  image: RefObject<HTMLImageElement | null>;
  onLoad: () => void;
  onError?: (() => void) | undefined;
  /** Open the menu at a point, or, with none, under the picture; absent until it has drawn. */
  onMenu: ((at: Point | null) => void) | null;
  /** Open it larger, from the control focus comes back to when it closes. */
  onOpen: (from: HTMLElement | null) => void;
  more: ReactNode;
  place?: PicturePlace | undefined;
}) {
  const zoom = useZoom({
    initial: place?.initial ?? null,
    onView: place?.onView,
    url,
    alt,
    acrossWidth: true,
    onOpen,
    imageRef: image,
    onLoad,
    onError,
    onImageMenu: (event: MouseEvent) => {
      event.preventDefault();
      onMenu?.({ x: event.clientX, y: event.clientY });
    },
  });
  return (
    <div
      className="picture-zoom-body"
      ref={stop}
      role="group"
      aria-label={alt}
      tabIndex={0}
      onKeyDown={(event) => {
        // Enter and Space on its More or its zoom buttons press them; the zoom keys still zoom.
        if (event.target !== event.currentTarget && (event.key === "Enter" || event.key === " "))
          return;
        if (asksForMenu(event)) {
          if (!onMenu) return;
          event.preventDefault();
          onMenu(null);
        } else if (event.key === "Enter" && plainKey(event)) {
          event.preventDefault();
          onOpen(stop.current);
        } else if (plainKey(event) && zoom.onKey(event.key).handled) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {zoom.picture}
      {zoom.controls}
      {more}
    </div>
  );
}

/** Where the pane's picture was read last (F-634): the view it opens at, and where each is kept. */
export type PicturePlace = { initial: View | null; onView: (chosen: View | null) => void };

/**
 * A drawn picture that opens larger: its name is its text alternative. `name` is the file's own
 * name, which Save image… and Open in default app use; null for one with none, as in a document.
 * `original` is what `url` is a smaller copy of, absent where it is the picture itself. `inPane`,
 * the Work pane's body, zooms and pans in place too, from `place`; the large view opens at fit.
 */
export function OpenablePicture({
  url,
  alt,
  name = null,
  original,
  onError,
  inPane = false,
  place,
  withMore = true,
}: {
  url: string;
  alt: string;
  name?: string | null;
  original?: OriginalPicture | undefined;
  onError?: (() => void) | undefined;
  inPane?: boolean;
  place?: PicturePlace | undefined;
  /** Its More button; false for a thumbnail, whose actions are in the view it opens. */
  withMore?: boolean;
}) {
  const bridge = useBridgeIfAny();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{
    at: Point;
    trigger: HTMLElement | null;
    entries: MenuEntry[];
  } | null>(null);
  const [announcer, announce] = useAnnouncer();
  const [notice, setNotice] = useState<PictureNotice | null>(null);
  const forget = useCallback(() => setNotice(null), []);
  /** A save of the original failed: the smaller copy is offered beside it from then on. */
  const notSaved = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const stop = useRef<HTMLDivElement>(null);
  /** What opened the large view, for focus to go back to: the picture, or its Open larger. */
  const opener = useRef<HTMLElement | null>(null);
  const image = useRef<HTMLImageElement>(null);
  // The menu and More only once the picture has decoded: its items draw from what is shown.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const loaded = loadedUrl === url;
  /** What had focus as the menu opened, and the large view while it is open. */
  const menuFrom = useRef<Element | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(
    (refocus: boolean) => {
      setMenu(null);
      // Back to the picture; in the view, to the button it was opened from (More, Close, Fit),
      // or else to Close, which takes the focus a click on the picture gave the view.
      if (refocus)
        (open
          ? backInView(view.current, menuFrom.current)
          : inPane
            ? stop.current
            : button.current
        )?.focus();
    },
    [open, inPane],
  );
  // The items are read as the menu opens: what the picture holds and what the host offers then.
  const openMenu = (at: Point, trigger: HTMLElement | null) => {
    menuFrom.current = document.activeElement;
    setMenu({
      at,
      trigger,
      entries: pictureEntries(
        bridge,
        url,
        image.current,
        name,
        announce,
        (text) => {
          announce(text);
          setNotice({ at, text });
        },
        (place, text) => {
          announce(text);
          const missing = () => {
            const reason = "Couldn’t find the saved picture.";
            announce(reason);
            setNotice({ at, text: reason });
          };
          setNotice({
            at,
            text,
            reveal: {
              label: place.showLabel,
              show: () => {
                if (!bridge?.showPicture) return;
                void bridge.showPicture(place.id).then((found) => {
                  if (!found) missing();
                }, missing);
              },
            },
          });
        },
        () => closeMenu(true),
        open
          ? null
          : () => {
              setMenu(null);
              setOpen(true);
            },
        original && {
          ...original,
          failed: notSaved.current,
          onFailed: () => (notSaved.current = true),
        },
      ),
    });
  };
  const shownMenu = menu && (
    <PictureMenu
      at={menu.at}
      label={alt}
      entries={menu.entries}
      trigger={menu.trigger}
      onClose={closeMenu}
    />
  );
  const message = notice && <PictureMessage {...notice} onClose={forget} />;
  // A saved copy's Show button belongs to the modal dialog while the picture is enlarged.
  const outside =
    !open && message && createPortal(message, document.querySelector(".app") ?? document.body);
  // For a pointer and touch; a keyboard has Shift+F10 or the Menu key on the picture.
  const more = loaded && withMore && (
    <button
      type="button"
      className="picture-more"
      aria-label="More"
      title="More"
      aria-haspopup="menu"
      tabIndex={-1}
      onClick={(event) => openMenu(under(event.currentTarget), event.currentTarget)}
    >
      <MoreIcon />
    </button>
  );
  const viewer = open && (
    <PictureViewer
      url={url}
      alt={alt}
      // A drawing's menu holds Open alone, so the view it opens has none.
      onMenu={loaded && !url.startsWith("data:image/svg+xml") ? openMenu : undefined}
      menu={
        <>
          {shownMenu}
          {message}
        </>
      }
      announcer={announcer}
      view={view}
      onClose={() => {
        setMenu(null);
        setOpen(false);
        // Back to what it was opened from: the picture, or the pane's Open larger.
        const from = opener.current?.isConnected ? opener.current : null;
        opener.current = null;
        (from ?? (inPane ? stop.current : button.current))?.focus();
      }}
    />
  );
  if (inPane)
    return (
      <>
        <PanePicture
          url={url}
          alt={alt}
          stop={stop}
          image={image}
          onLoad={() => setLoadedUrl(url)}
          onError={onError}
          onMenu={loaded ? (at) => openMenu(at ?? under(stop.current), null) : null}
          onOpen={(from) => {
            opener.current = from;
            setOpen(true);
          }}
          more={more}
          place={place}
        />
        {!open && shownMenu}
        {!open && announcer}
        {viewer}
        {outside}
      </>
    );
  return (
    <>
      <button
        type="button"
        className="picture-open"
        ref={button}
        aria-haspopup="dialog"
        title="Open larger"
        onClick={() => setOpen(true)}
        onContextMenu={(event) => {
          event.preventDefault();
          if (loaded) openMenu({ x: event.clientX, y: event.clientY }, null);
        }}
        onKeyDown={(event) => {
          if (!loaded || !asksForMenu(event)) return;
          event.preventDefault();
          openMenu(under(event.currentTarget), null);
        }}
      >
        <img ref={image} src={url} alt={alt} onLoad={() => setLoadedUrl(url)} onError={onError} />
      </button>
      {more}
      {!open && shownMenu}
      {!open && announcer}
      {viewer}
      {outside}
    </>
  );
}

/** The last press on an attached picture, or its Close: only that press's read opens a viewer. */
let lastPress = 0;

/**
 * A picture attached in the composer and not yet sent (#1369): its thumbnail is a button that
 * opens the picture itself in the same view, read on this device from the file it was attached
 * from. Nothing is sent or read from the gateway, and the larger picture is let go when it closes.
 * Of several pressed before one is read, the last opens (#1394).
 */
export function OpenableAttachment({
  name,
  mimeType,
  picture,
  opened = null,
  onGone,
  children,
}: {
  name: string;
  mimeType: string;
  picture: File | null;
  /** A reduced copy to open instead of reading the file: one over 5 MB. */
  opened?: string | null;
  /** The file can't be read any more: it was moved, or its disk is gone. */
  onGone: () => void;
  /** The thumbnail. */
  children: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        className="picture-open"
        ref={button}
        aria-label={`Open ${name} larger`}
        aria-haspopup="dialog"
        onClick={() => {
          const press = ++lastPress;
          if (opened !== null) return setUrl(opened);
          void picture?.arrayBuffer().then(
            (data) => {
              if (press === lastPress)
                setUrl(`data:${mimeType};base64,${toBase64(new Uint8Array(data))}`);
            },
            () => {
              if (press === lastPress) onGone();
            },
          );
        }}
      >
        {children}
      </button>
      {url && (
        <PictureViewer
          url={url}
          alt={`Your picture: ${name}`}
          onClose={() => {
            lastPress++;
            setUrl(null);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}
