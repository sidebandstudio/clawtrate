// Settings › Appearance: light, dark or the system's, a gallery of themes, and your messages' fill.
// Everything applies at once and is kept on this device.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useBridge } from "../bridge.tsx";
import {
  BookmarkIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  MoonIcon,
  MoreIcon,
  PlusIcon,
  ScreenIcon,
  SunIcon,
  TrashIcon,
} from "../icons.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { downloadBytes } from "../work/download.ts";
import type { Mode } from "./colour.ts";
import type { Bubbles } from "./paint.ts";
import { ThemeDesigner } from "./designer/ThemeDesigner.tsx";
import { storeHost } from "./designer/store-host.ts";
import { previewStyle } from "./preview.ts";
import { appearanceStore, useAppearance, type ModeChoice } from "./store.ts";
import { themeFileName, themeFileText } from "./theme-file.ts";
import { ThemeDialog, type ThemeDialogView } from "./ThemeDialog.tsx";
import { THEMES, type Theme } from "./themes.ts";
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
  choices: ReadonlyArray<{ id: T; name: string; mark: ReactNode }>;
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

/** Light, dark or the system's: beside the section's title. */
export function AppearanceModes() {
  const { mode } = useAppearance();
  return (
    <Segments
      label="Appearance"
      className="ap-modes"
      value={mode}
      onChoose={appearanceStore().chooseMode}
      choices={(["system", "light", "dark"] as const).map((id) => ({
        id,
        name: MODE_NAMES[id],
        mark: MODE_ICONS[id],
      }))}
    />
  );
}

/** What a card's "…" menu and the dialog report: the words to show, and Undo when it applies. */
type Notice = { text: string; undo?: () => void };

function ThemeMenu({
  theme,
  onEdit,
  onNotice,
}: {
  theme: Theme;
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
    const text = themeFileText(theme, store.shownMode());
    const done = await downloadBytes(bridge, themeFileName(theme), new TextEncoder().encode(text));
    if (done)
      onNotice({
        text: done.ok ? done.announcement : `${done.announcement} ${done.detail ?? ""}`.trim(),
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
        const copy = store.duplicateTheme(theme.id);
        if (copy) onNotice({ text: `Created ${copy.name}` });
      }),
    },
    {
      kind: "item",
      label: "Export JSON",
      icon: <DownloadIcon />,
      onSelect: run(() => void exportFile()),
    },
  ];
  if (at.mode === "system")
    for (const side of ["light", "dark"] as const)
      entries.push({
        kind: "radio",
        label: `Use for ${side} mode`,
        checked: at[side] === theme.id,
        onSelect: run(() => {
          store.chooseTheme(theme.id, side);
          onNotice({ text: `${MODE_NAMES[side]} mode uses ${theme.name}` });
        }),
      });
  if (theme.saved)
    entries.push({
      kind: "item",
      label: "Delete theme",
      icon: <TrashIcon />,
      tone: "danger",
      onSelect: run(() => {
        const undo = store.deleteTheme(theme.id);
        if (!undo) return;
        onNotice({
          text: `Removed ${theme.name}`,
          undo: () => {
            store.restoreTheme(undo);
            // The keyboard goes back to the theme it brought back.
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(
                  `.ap-card[data-theme-id="${CSS.escape(theme.id)}"] .ap-more`,
                )
                ?.focus(),
            );
          },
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
        onClick={() => store.chooseTheme(theme.id)}
      >
        <span>{theme.name}</span>
      </button>
      {theme.saved && (
        <span className="ap-saved" role="img" aria-label="Saved theme" title="Saved theme">
          <BookmarkIcon />
        </span>
      )}
      <div className="ap-orbs">
        {(["light", "dark"] as const).map((side: Mode) => {
          // With "system", each side shows which theme it uses; otherwise only the side on screen.
          const used = at[side] === theme.id && (at.mode === "system" || shown === side);
          return (
            <button
              key={side}
              type="button"
              className="ap-orb"
              aria-pressed={used}
              aria-label={`${theme.name}, ${MODE_NAMES[side].toLowerCase()}`}
              title={`${theme.name} · ${MODE_NAMES[side]}`}
              onClick={() => store.chooseTheme(theme.id, side)}
            >
              <span className="ap-pearl" data-side={side} aria-hidden="true">
                <span style={previewStyle(theme[side], side)} />
              </span>
              <span className="ap-sign" aria-hidden="true">
                {MODE_ICONS[side]}
              </span>
            </button>
          );
        })}
      </div>
      <ThemeMenu theme={theme} onEdit={() => onEdit(theme)} onNotice={onNotice} />
    </li>
  );
}

/** The last thing done, at the foot of the page for a few seconds, with Undo where it applies. */
function NoticeLine({ notice, onDone }: { notice: Notice & { at: number }; onDone: () => void }) {
  const [held, setHeld] = useState(false);
  const undo = useRef<HTMLButtonElement>(null);
  // Undo comes only with a delete, which took away the card and the menu the keyboard was on: it
  // goes to Undo.
  useEffect(() => {
    requestAnimationFrame(() => undo.current?.focus());
  }, []);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(onDone, 5000);
    return () => clearTimeout(timer);
  }, [notice.at, held, onDone]);
  return (
    <div
      className="ap-notice"
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <CheckIcon />
      <span>{notice.text}</span>
      {notice.undo && (
        <button
          ref={undo}
          type="button"
          onClick={() => {
            notice.undo?.();
            onDone();
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}

/** The theme designer's way to the store. */
const DESIGNER_HOST = storeHost();

export function AppearanceSection() {
  const { bubbles, saved } = useAppearance();
  const [dialog, setDialog] = useState<ThemeDialogView | null>(null);
  const [notice, setNotice] = useState<(Notice & { at: number }) | null>(null);
  const [savedOnly, setSavedOnly] = useState(false);
  const filtered = savedOnly && saved.length > 0;
  // Each notice is its own, by count: two in the same millisecond are still two.
  const say = useCallback(
    (next: Notice) => setNotice((was) => ({ ...next, at: (was?.at ?? 0) + 1 })),
    [],
  );
  const clear = useCallback(() => setNotice(null), []);
  return (
    <div className="settings-cards ap-page">
      <ThemeDesigner host={DESIGNER_HOST} />
      <div className="ap-heading">
        <h4 className="b-group" id="ap-themes">
          Themes
        </h4>
        {saved.length > 0 && (
          <button
            type="button"
            className="ap-filter"
            aria-pressed={filtered}
            aria-label="Saved themes"
            title={filtered ? "Show all themes" : "Show saved themes only"}
            onClick={() => setSavedOnly(!filtered)}
          >
            <BookmarkIcon />
            {saved.length} saved
          </button>
        )}
        <button
          type="button"
          className="button ap-add"
          data-size="sm"
          onClick={() => setDialog({ kind: "add" })}
        >
          <PlusIcon />
          Add theme
        </button>
      </div>
      <ul className="ap-grid" aria-labelledby="ap-themes">
        {(filtered ? saved : [...saved, ...THEMES]).map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            onEdit={(each) => setDialog({ kind: "edit", theme: each })}
            onNotice={say}
          />
        ))}
      </ul>
      <div className="facts settings-card ap-messages">
        <div className="b-row">
          <span>Your messages</span>
          <Segments<Bubbles>
            label="Your messages"
            value={bubbles}
            onChoose={appearanceStore().chooseBubbles}
            choices={[
              { id: "accent", name: "Accent", mark: <i data-fill="accent" /> },
              { id: "neutral", name: "Neutral", mark: <i data-fill="neutral" /> },
            ]}
          />
        </div>
      </div>
      {notice && <NoticeLine key={notice.at} notice={notice} onDone={clear} />}
      {dialog && (
        <ThemeDialog
          view={dialog}
          onClose={(text) => {
            setDialog(null);
            if (text) say({ text });
          }}
        />
      )}
    </div>
  );
}
