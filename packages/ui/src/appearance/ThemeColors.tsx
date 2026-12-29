import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { composing } from "../held-keys.ts";
import type { Mode } from "./colour.ts";
import { editorColors, paintColor } from "./editor-colors.ts";
import { PAINT_GROUPS, PAINT_TOKENS, paintToken, type PaintToken } from "./paint-tokens.ts";
import { Segments } from "./Segments.tsx";
import { useAppearance } from "./store.ts";
import {
  opacity,
  withOpacity,
  themeColors,
  type TokenName,
  type ThemePalette,
} from "./theme-overrides.ts";
import "./theme-colors.css";

const SIMPLE = ["--bg", "--accent"] as const;
const CHIPS = [
  "--bg-rail",
  "--bg-raised",
  "--text",
  "--text-muted",
  "--bubble-user",
  "--border",
] as const;
const choices = [
  { id: "simple", name: "Simple" },
  { id: "advanced", name: "Advanced" },
] as const;

type Props = {
  disabled?: boolean;
  mode: Mode;
  palette: ThemePalette;
  underlying: ThemePalette;
  firstColor: RefObject<HTMLInputElement | null>;
  selected: PaintToken | null;
  pick: (row: PaintToken) => void;
  advanced: boolean;
  setAdvanced: (value: boolean) => void;
  filter: string;
  setFilter: (value: string) => void;
  onChange: (next: ThemePalette, underlying?: ThemePalette) => void;
};

export function ThemeColors({
  disabled = false,
  mode,
  palette,
  underlying,
  firstColor,
  selected,
  pick,
  advanced,
  setAdvanced,
  filter,
  setFilter,
  onChange,
}: Props) {
  const { bubbles } = useAppearance();
  const side = { mode, bubbles };
  const {
    edit,
    extraCount,
    describe,
    paint = themeColors(palette, mode, bubbles),
  } = editorColors(palette, side, underlying);
  // A six-digit override on a tint is still an editable 100% opacity.
  const { tokens, ...roles } = palette;
  const base = advanced && tokens ? themeColors(roles, mode, bubbles) : paint;
  const tools = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!selected) return;
    const body = tools.current?.parentElement;
    body
      ?.querySelector(".tc-show[aria-pressed=true]")
      ?.closest("[data-color]")
      ?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [selected, advanced]);
  const show = (row: PaintToken) => (
    <button
      className="tc-show"
      type="button"
      aria-label={"Show where " + row.name + " is used"}
      aria-pressed={selected === row}
      onClick={() => pick(row)}
    >
      {row.name}
    </button>
  );
  const query = filter.trim().toLowerCase();
  const rows = PAINT_TOKENS.map((row) => {
    const value = paintColor(paint[row.token]!);
    const { line: source, derivedFrom, chosen, reset } = describe(row);
    return {
      row,
      source,
      derivedFrom,
      value,
      chosen: chosen ?? value,
      reset: reset
        ? () => {
            const next = reset();
            onChange(next.palette, next.underlying);
          }
        : undefined,
      matches: [row.name, row.group, source].some((text) => text.toLowerCase().includes(query)),
    };
  });
  // Follow worked-out rows only. For example, neutral messages follow Text
  // only when Text itself comes from the two bases.
  const derived = new Set<TokenName>(SIMPLE);
  for (const key of derived)
    for (const { row, derivedFrom } of rows)
      if (derivedFrom.some((input) => input.token === key)) derived.add(row.token);
  const chips = CHIPS.filter((key) => derived.has(key));
  const scrollToStart = () => {
    const body = tools.current?.parentElement;
    body?.scrollTo({ top: 0, behavior: "instant" });
  };
  return (
    <>
      <div className="tc-tools" ref={tools}>
        <Segments
          disabled={disabled}
          label="Color controls"
          choices={choices}
          value={advanced ? "advanced" : "simple"}
          onChoose={(choice) => {
            scrollToStart();
            setAdvanced(choice === "advanced");
          }}
        />
        {advanced && (
          <input
            className="input"
            type="search"
            readOnly={disabled}
            aria-label="Filter colors"
            placeholder="Filter colors"
            ref={firstColor}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              scrollToStart();
            }}
            onKeyDown={(event) => {
              if (composing(event)) return;
              if (event.key === "Enter") event.preventDefault();
              if (event.key === "Escape" && filter) {
                event.preventDefault();
                setFilter("");
                scrollToStart();
              }
            }}
          />
        )}
      </div>
      {!advanced ? (
        <div className="tc-simple">
          <div className="ap-fields">
            {SIMPLE.map((key) => {
              const name = paintToken(key)!.name;
              const value =
                palette.tokens?.[key]?.slice(0, 7) ??
                (key === "--bg" ? palette.canvas : palette.accent);
              return (
                <div key={key} className="tc-base" data-color={key}>
                  {show(paintToken(key)!)}
                  <label>
                    <span>
                      <input
                        ref={key === "--bg" ? firstColor : undefined}
                        type="color"
                        disabled={disabled}
                        aria-label={name + " color"}
                        value={value}
                        onChange={(event) => onChange(edit(key, event.target.value))}
                      />
                      <code>{value}</code>
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
          {chips.length > 0 && (
            <>
              <p className="ap-dim">Worked out from these:</p>
              <div className="tc-chips">
                {chips.map((key) => (
                  <span key={key}>
                    <i style={{ backgroundColor: paint[key] }} />
                    {paintToken(key)!.name}
                  </span>
                ))}
              </div>
            </>
          )}
          {extraCount > 0 && (
            <p className="ap-dim">
              {extraCount} more {extraCount === 1 ? "color is" : "colors are"} set in Advanced.
            </p>
          )}
        </div>
      ) : (
        <div className="tc-groups">
          {PAINT_GROUPS.map((group) => {
            const matches = rows.filter((item) => item.row.group === group && item.matches);
            return (
              matches.length > 0 && (
                <section key={group}>
                  <h3>
                    {group} <span>{matches.length}</span>
                  </h3>
                  {matches.map(({ row, source, value, chosen, reset }) => (
                    <ColorRow
                      disabled={disabled}
                      key={row.token}
                      token={row.token}
                      hasOpacity={paintColor(base[row.token]!).length === 9}
                      name={row.name}
                      title={show(row)}
                      source={source}
                      chosen={chosen}
                      value={value}
                      reset={reset}
                      change={(color) => onChange(edit(row.token, color))}
                    />
                  ))}
                </section>
              )
            );
          })}
          {!rows.some((item) => item.matches) && (
            <p className="ap-dim" role="status">
              No matching colors.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function ColorRow({
  disabled,
  token,
  hasOpacity,
  name,
  title,
  source,
  value,
  chosen,
  change,
  reset,
}: {
  token: TokenName;
  disabled: boolean;
  hasOpacity: boolean;
  name: string;
  title: React.ReactNode;
  source: string;
  value: string;
  chosen: string;
  change: (color: string) => void;
  reset: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const adjusted = chosen.slice(0, 7) !== value.slice(0, 7) || opacity(chosen) !== opacity(value);
  const percent = Math.round(opacity(chosen) * 100);
  return (
    <div
      className="tc-row"
      data-color={token}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <div className="tc-info">
        {title}
        <p>{source}</p>
        {adjusted && <p>Adjusted to stay readable</p>}
      </div>
      <div className="tc-value">
        <code>{value.slice(0, 7)}</code>
        {hasOpacity && (
          <button
            ref={button}
            type="button"
            aria-label={name + " opacity"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            · {Math.round(opacity(value) * 100)}%
          </button>
        )}
        <span className="tc-swatch" style={{ backgroundColor: value }}>
          <input
            type="color"
            disabled={disabled}
            aria-label={name + " color"}
            value={chosen.slice(0, 7)}
            onClick={() => setOpen(hasOpacity)}
            onChange={(event) => change(event.target.value + chosen.slice(7))}
          />
        </span>
      </div>
      {reset && (
        <button
          disabled={disabled}
          className="tc-reset"
          type="button"
          aria-label={"Reset " + name}
          onClick={reset}
        >
          Reset
        </button>
      )}
      {open && hasOpacity && (
        <label className="tc-opacity">
          Opacity
          <input
            type="range"
            disabled={disabled}
            min="0"
            max="100"
            value={percent}
            aria-label={name + " opacity"}
            aria-valuetext={percent + "%"}
            onChange={(event) => change(withOpacity(chosen, Number(event.target.value) / 100))}
          />
          {percent}%
        </label>
      )}
    </div>
  );
}
