// Settings › Appearance: light, dark or the system's, a gallery of themes, and your messages' fill.
// Everything applies at once and is kept on this device.

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { MoonIcon, ScreenIcon, SunIcon } from "../icons.tsx";
import type { Mode } from "./colour.ts";
import type { Bubbles } from "./paint.ts";
import { previewStyle } from "./preview.ts";
import { appearanceStore, useAppearance, type ModeChoice } from "./store.ts";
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

function ThemeCard({ theme }: { theme: Theme }) {
  const at = useAppearance();
  const store = appearanceStore();
  const shown = store.shownMode();
  const active = at[shown] === theme.id;
  return (
    <li className="ap-card" data-active={active || undefined} data-theme-id={theme.id}>
      <button
        type="button"
        className="ap-choose"
        aria-pressed={active}
        onClick={() => store.chooseTheme(theme.id)}
      >
        <span>{theme.name}</span>
      </button>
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
    </li>
  );
}

export function AppearanceSection() {
  const { bubbles } = useAppearance();
  return (
    <div className="settings-cards ap-page">
      <h4 className="b-group" id="ap-themes">
        Themes
      </h4>
      <ul className="ap-grid" aria-labelledby="ap-themes">
        {THEMES.map((theme) => (
          <ThemeCard key={theme.id} theme={theme} />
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
    </div>
  );
}
