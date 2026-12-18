// Settings › Appearance: light, dark or the system's, a gallery of themes, and your messages' fill.
// Everything applies at once and is kept on this device.

import { MOVING_LINES } from "./moving.ts";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useBridge } from "../bridge.tsx";
import { haptic } from "../haptics.ts";
import {
  BookmarkIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  MoonIcon,
  MoreIcon,
  PlusIcon,
  UploadIcon,
  ScreenIcon,
  SunIcon,
  TrashIcon,
} from "../icons.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { downloadBytes } from "../work/download.ts";
import type { Mode } from "./colour.ts";
import type { Bubbles } from "./paint.ts";
import { ThemeDesigner } from "./designer/ThemeDesigner.tsx";
import { chooseTheme, DESIGNER_HOST, THEME_DOTS } from "./theme-choice.ts";
import { Postcard } from "./ScenePreview.tsx";
import { designerSession } from "./designer/session.ts";
import { appearanceStore, SESSION_LINE, useAppearance, type ModeChoice } from "./store.ts";
import { exportTheme, RENDER_ERROR } from "./wallpaper.ts";
import { themeFileName } from "./theme-file.ts";
import { ThemeDialog } from "./ThemeDialog.tsx";
import { themePanel } from "./theme-panel.ts";
import { THEMES, type Theme } from "./themes.ts";
import { useUndoOffer } from "../undo-shortcut.ts";
import { NOTICE_MS, REFUSED_NOTICE_MS } from "./notice-time.ts";
import { useWindowInFront } from "../window-front.ts";
import "./appearance.css";

const MODE_NAMES: Record<ModeChoice, string> = { system: "System", light: "Light", dark: "Dark" };
const MODE_ICONS: Record<ModeChoice, ReactNode> = {
  system: <ScreenIcon />,
  light: <SunIcon />,
  dark: <MoonIcon />,
};

/** Choices side by side, one of them on: arrows move between them, as in any radio group. */
function Segments<T extends string>({
  label,
  choices,
  value,
  onChoose,
  className,
}: {
  label: string;
  choices: ReadonlyArray<{ id: T; name: string; mark?: ReactNode }>;
  value: T;
  onChoose: (id: T) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const at = choices.findIndex((choice) => choice.id === value);
    const last = choices.length - 1;
    const to = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowDown: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    onChoose(choices[to]!.id);
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <div
      className={className ? `ap-segments ${className}` : "ap-segments"}
      role="radiogroup"
      aria-label={label}
      ref={ref}
      onKeyDown={onKey}
    >
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          role="radio"
          aria-checked={choice.id === value}
          aria-label={choice.name}
          tabIndex={choice.id === value ? 0 : -1}
          onClick={() => onChoose(choice.id)}
        >
          {choice.mark}
          <span aria-hidden="true">{choice.name}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * What a card's "…" menu and the dialog report: the words to show, and Undo when it applies.
 * `session` when it applies in this window but wasn't kept: not a success, so no check mark.
 */
type Notice = { text: string; undo?: () => void; session?: true; refused?: true };

const SESSION: Notice = { text: SESSION_LINE, session: true };

/**
 * Where the page's notice line is shown: the section, while it is open. The mode switch beside the
 * section's title reports through it too.
 */
const noticeLines = new Set<(notice: Notice) => void>();
const saySession = () => {
  for (const say of noticeLines) say(SESSION);
};

/** Says `text` in Appearance's notice line, when it is open; false when it isn't. */
export function sayInAppearance(text: string): boolean {
  const notice: Notice = text === SESSION_LINE ? SESSION : { text };
  for (const say of noticeLines) say(notice);
  return noticeLines.size > 0;
}

/** Light, dark or the system's: beside the section's title. */
export function AppearanceModes() {
  const { mode } = useAppearance();
  return (
    <Segments
      label="Appearance"
      className="ap-modes"
      value={mode}
      // A step for each press, the mode in use included.
      onChoose={(choice) => {
        if (!appearanceStore().chooseMode(choice)) saySession();
        haptic("align");
      }}
      choices={(["system", "light", "dark"] as const).map((id) => ({
        id,
        name: MODE_NAMES[id],
        mark: MODE_ICONS[id],
      }))}
    />
  );
}

function ThemeMenu({
  theme,
  onApply,
  onEdit,
  onNotice,
}: {
  theme: Theme;
  onApply: (side: Mode) => void;
  onEdit: () => void;
  onNotice: (notice: Notice) => void;
}) {
  const at = useAppearance();
  const store = appearanceStore();
  const bridge = useBridge();
  // The button the menu opened from, and where it was then.
  const [anchor, setAnchor] = useState<{ element: HTMLElement; rect: DOMRect } | null>(null);
  const close = (refocus: boolean) => {
    if (refocus) anchor?.element.focus();
    setAnchor(null);
  };
  const exportFile = async () => {
    let text: string;
    try {
      text = await exportTheme(theme, store.shownMode());
    } catch {
      return onNotice({ text: RENDER_ERROR, refused: true });
    }
    const done = await downloadBytes(bridge, themeFileName(theme), new TextEncoder().encode(text));
    if (done)
      onNotice({
        text: done.ok
          ? // A moving wallpaper stays on this device: the file carries its still frame (#3353).
            theme.wallpaperMotion
            ? `${done.announcement}. ${MOVING_LINES.exported}`
            : done.announcement
          : `${done.announcement} ${done.detail ?? ""}`.trim(),
      });
  };
  const run = (act: () => void) => () => {
    close(false);
    act();
  };
  const entries: MenuEntry[] = [
    {
      kind: "item",
      label: theme.saved ? "Edit theme" : "Customize a copy",
      icon: <EditIcon />,
      onSelect: run(onEdit),
    },
    {
      kind: "item",
      label: "Duplicate",
      icon: <CopyIcon />,
      onSelect: run(() => {
        if (!themePanel.allowsChoice()) return;
        const copy = store.duplicateTheme(theme.id);
        if (!copy) return;
        if ("refused" in copy) return onNotice({ text: copy.refused, refused: true });
        onNotice(store.unkept() ? SESSION : { text: `Created ${copy.name}` });
      }),
    },
    {
      kind: "item",
      label: "Export JSON",
      icon: <DownloadIcon />,
      onSelect: run(() => void exportFile()),
    },
  ];
  if (at.mode === "system") {
    for (const side of ["light", "dark"] as const)
      entries.push({
        kind: "radio",
        label: `Use for ${side} mode`,
        checked: at[side] === theme.id,
        onSelect: run(() => {
          if (!themePanel.allowsChoice()) return;
          const kept = store.chooseTheme(theme.id, side);
          onNotice(kept ? { text: `${MODE_NAMES[side]} mode uses ${theme.name}` } : SESSION);
        }),
      });
  } else {
    const other = at.mode === "dark" ? "light" : "dark";
    entries.push({
      kind: "item",
      label: `Use in ${other} mode`,
      icon: MODE_ICONS[other],
      onSelect: run(() => onApply(other)),
    });
  }
  if (theme.saved)
    entries.push({
      kind: "item",
      label: "Delete theme",
      icon: <TrashIcon />,
      tone: "danger",
      onSelect: run(() => {
        // The keyboard goes to the theme beside it, the next or else the one before, as the rail's
        // does after a settle: the notice doesn't take it, so its time starts at once (#3360).
        const cards = [...document.querySelectorAll<HTMLElement>(".ap-card[data-theme-id]")];
        const at = cards.findIndex((card) => card.dataset.themeId === theme.id);
        const beside = (cards[at + 1] ?? cards[at - 1])?.dataset.themeId;
        const undo = store.deleteTheme(theme.id);
        if (!undo) return;
        if (beside)
          requestAnimationFrame(() =>
            document
              .querySelector<HTMLElement>(
                `.ap-card[data-theme-id="${CSS.escape(beside)}"] .ap-more`,
              )
              ?.focus(),
          );
        const restore = () => {
          const result = store.restoreTheme(undo);
          if (typeof result !== "boolean")
            return onNotice({ text: result.refused, refused: true, undo: restore });
          onNotice(result ? { text: `${theme.name} restored` } : SESSION);
          haptic("return");
          // The keyboard goes back to the theme it brought back.
          requestAnimationFrame(() =>
            document
              .querySelector<HTMLElement>(
                `.ap-card[data-theme-id="${CSS.escape(theme.id)}"] .ap-more`,
              )
              ?.focus(),
          );
        };
        onNotice({
          ...(undo.kept ? { text: `Removed ${theme.name}` } : SESSION),
          undo: restore,
        });
      }),
    });
  // Under the button, its right edges level; above it when there is no room below.
  const height = 10 + 40 * entries.length;
  const rect = anchor?.rect;
  const below = rect ? rect.bottom + 6 + height <= innerHeight - 8 : true;
  return (
    <>
      <button
        type="button"
        className="ap-more"
        aria-label={`Options for ${theme.name}`}
        title={`Options for ${theme.name}`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) =>
          setAnchor(
            anchor
              ? null
              : { element: event.currentTarget, rect: event.currentTarget.getBoundingClientRect() },
          )
        }
      >
        <MoreIcon />
      </button>
      {anchor && rect && (
        <Menu
          label={`Options for ${theme.name}`}
          entries={entries}
          onClose={close}
          trigger={anchor.element}
          className="ap-menu"
          style={{
            position: "fixed",
            zIndex: 30,
            right: Math.max(8, innerWidth - rect.right),
            top: below ? rect.bottom + 6 : Math.max(8, rect.top - 6 - height),
          }}
        />
      )}
    </>
  );
}

function ThemeCard({
  theme,
  onEdit,
  onNotice,
}: {
  theme: Theme;
  onEdit: (theme: Theme) => void;
  onNotice: (notice: Notice) => void;
}) {
  const at = useAppearance();
  const store = appearanceStore();
  const shown = store.shownMode();
  const active = at[shown] === theme.id;
  const palette = theme[shown];
  const paired =
    at.mode === "system" && at.light !== at.dark
      ? (["light", "dark"] as const).find((side) => at[side] === theme.id)
      : undefined;
  const bridge = useBridge();
  const apply = (side?: Mode) => {
    // A changed edit in the theme panel blocks another pick; a clean one gives way to it.
    if (!themePanel.allowsChoice()) return;
    if (!chooseTheme(bridge, theme.id, side)) onNotice(SESSION);
  };
  return (
    <li
      className="ap-card"
      data-active={active || undefined}
      data-saved={theme.saved || undefined}
      data-theme-id={theme.id}
    >
      <button
        type="button"
        className="ap-choose"
        aria-pressed={active}
        aria-label={`Use ${theme.name}`}
        title={theme.name}
        onClick={() => apply()}
      >
        <Postcard theme={theme} mode={shown} />
        <span className="ap-caption">
          <span className="ap-label">{theme.name}</span>
          {theme.saved && store.keeps(theme.id) && (
            <span className="ap-saved" role="img" aria-label="Saved theme" title="Saved theme">
              <BookmarkIcon />
            </span>
          )}
          {active && (
            <span className="ap-tick" aria-hidden="true">
              <CheckIcon />
            </span>
          )}
        </span>
        <span className="ap-inks" aria-hidden="true">
          {THEME_DOTS.map((role) => (
            <i key={role} style={{ backgroundColor: palette[role] }} />
          ))}
        </span>
        {paired && (
          <span
            className="ap-pair"
            role="img"
            title={`Used in ${paired} mode`}
            aria-label={`Used in ${paired} mode`}
          >
            {MODE_ICONS[paired]}
          </span>
        )}
      </button>
      <ThemeMenu theme={theme} onApply={apply} onEdit={() => onEdit(theme)} onNotice={onNotice} />
    </li>
  );
}

/** The last thing done, at the foot of the page for a few seconds, with Undo where it applies. */
export function NoticeLine({
  notice,
  onDone,
}: {
  notice: Notice & { at: number };
  onDone: (at: number) => void;
}) {
  // Three holds, each its own: the pointer over it, the keyboard in it, and its window not in front.
  // Its whole time starts again only once the last of them ends.
  const [pointer, setPointer] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const front = useWindowInFront();
  const held = pointer || keyboard || !front;
  /** Undo: cleared first, since what Undo says (that it lasts for this session) is the next notice. */
  const undoNow = notice.undo
    ? () => {
        onDone(notice.at);
        notice.undo?.();
      }
    : null;
  // Cmd/Ctrl+Z runs it too, while it is shown (#3355).
  useUndoOffer(undoNow, notice);
  useEffect(() => {
    if (held) return;
    const ms = notice.refused && notice.undo ? REFUSED_NOTICE_MS : NOTICE_MS;
    const timer = setTimeout(() => onDone(notice.at), ms);
    return () => clearTimeout(timer);
  }, [notice, held, onDone]);
  return (
    <div
      className="ap-notice"
      data-refused={notice.refused || undefined}
      role="status"
      onPointerEnter={() => setPointer(true)}
      onPointerLeave={() => setPointer(false)}
      onFocus={() => setKeyboard(true)}
      onBlur={(event) => {
        // Moving between its own buttons keeps the keyboard in it.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setKeyboard(false);
      }}
    >
      {!notice.session && !notice.refused && <CheckIcon />}
      <span>{notice.text}</span>
      {notice.undo && (
        <button type="button" onClick={undoNow ?? undefined}>
          Undo
        </button>
      )}
    </div>
  );
}

export function AppearanceSection() {
  const { bubbles, sidebarPictures, saved } = useAppearance();
  // Saved means kept on this device: a theme that lasts for this session only isn't counted.
  const kept = saved.filter((theme) => appearanceStore().keeps(theme.id));
  const [importing, setImporting] = useState(false);
  const [notices, setNotices] = useState<(Notice & { at: number })[]>([]);
  const serial = useRef(0);
  const [savedOnly, setSavedOnly] = useState(false);
  const filtered = savedOnly && kept.length > 0;
  const gallery = useRef<HTMLUListElement>(null);
  const session = designerSession(useBridge());
  // Open points to a separate result as soon as the gallery mounts. Waiting for
  // subscriptions to load could steal focus after the person has moved on.
  useEffect(() => {
    const id = session.takeFocus();
    if (!id || id === appearanceStore().shownTheme().id) return;
    const opener = document.activeElement;
    let observer: MutationObserver | undefined;
    queueMicrotask(() => {
      if (document.activeElement !== opener) return;
      const page = gallery.current?.parentElement;
      const target = gallery.current?.querySelector<HTMLButtonElement>(
        `[data-theme-id="${CSS.escape(id)}"] .ap-choose`,
      );
      if (!page || !target) return;
      target.focus();
      // Studio can mount above a focused result after the gallery opens. Keep
      // that card in view once, without taking focus or undoing a scroll.
      if (page.querySelector(".td-card")) return;
      const body = page.closest(".b-section-body");
      const top = body?.scrollTop;
      observer = new MutationObserver(() => {
        observer?.disconnect();
        if (document.activeElement === target && body?.scrollTop === top)
          target.scrollIntoView({ block: "nearest" });
      });
      observer.observe(page, { childList: true });
    });
    return () => observer?.disconnect();
  }, [session]);
  // Each notice is its own, by count: two in the same millisecond are still two.
  const say = useCallback((next: Notice) => {
    const notice = { ...next, at: ++serial.current };
    // A blocked Undo must survive the next deletion that makes room for it.
    setNotices((was) => [...was.filter((item) => item.refused && item.undo), notice]);
  }, []);
  const clear = useCallback(
    (at: number) => setNotices((was) => was.filter((item) => item.at !== at)),
    [],
  );
  useEffect(() => {
    noticeLines.add(say);
    return () => void noticeLines.delete(say);
  }, [say]);
  return (
    <div className="settings-cards ap-page">
      <ThemeDesigner host={DESIGNER_HOST} />
      <div className="ap-heading">
        <h4 className="ap-title" id="ap-themes">
          Themes
        </h4>
        {kept.length > 0 && (
          <button
            type="button"
            className="ap-filter"
            aria-pressed={filtered}
            aria-label="Saved themes"
            title={filtered ? "Show all themes" : "Show saved themes only"}
            onClick={() => setSavedOnly(!filtered)}
          >
            <BookmarkIcon />
            {kept.length} saved
          </button>
        )}
        <button
          type="button"
          className="ap-add"
          onClick={() => {
            if (themePanel.allowsChoice()) setImporting(true);
          }}
        >
          <UploadIcon />
          Import theme
        </button>
        <button type="button" className="ap-add" onClick={() => themePanel.open({ kind: "add" })}>
          <PlusIcon />
          Add theme
        </button>
      </div>
      <ul ref={gallery} className="ap-grid" aria-labelledby="ap-themes">
        {(filtered ? kept : [...saved, ...THEMES]).map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            onEdit={(each) => themePanel.open({ kind: "edit", theme: each })}
            onNotice={say}
          />
        ))}
      </ul>
      <div className="ap-messages">
        <h4 className="ap-title">Your messages</h4>
        <Segments<Bubbles>
          label="Your messages"
          value={bubbles}
          onChoose={(choice) => appearanceStore().chooseBubbles(choice) || say(SESSION)}
          choices={[
            { id: "accent", name: "Accent", mark: <i data-fill="accent" /> },
            { id: "neutral", name: "Neutral", mark: <i data-fill="neutral" /> },
          ]}
        />
      </div>
      <div className="ap-messages">
        <h4 className="ap-title">Sidebar pictures</h4>
        <Segments<typeof sidebarPictures>
          label="Sidebar pictures"
          value={sidebarPictures}
          onChoose={(choice) => appearanceStore().chooseSidebarPictures(choice) || say(SESSION)}
          choices={[
            { id: "small", name: "Small" },
            { id: "medium", name: "Medium" },
            { id: "large", name: "Large" },
          ]}
        />
      </div>
      {/* There before any notice is, so each one put in it is said, politely (#3360). */}
      <div className="ap-notices" aria-live="polite">
        {notices.map((notice) => (
          <NoticeLine key={notice.at} notice={notice} onDone={clear} />
        ))}
      </div>
      {importing && (
        <ThemeDialog
          onClose={(notice) => {
            setImporting(false);
            if (notice) say(notice);
          }}
        />
      )}
    </div>
  );
}
