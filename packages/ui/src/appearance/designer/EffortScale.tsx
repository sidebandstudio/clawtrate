// The theme designer's Quality scale, in the bar beside the model: the levels the chosen model
// lists, in its order, as one slider, with what the level does in a small tip above it. What a
// higher level costs is said under the box, with the plan line. Every word of it is here.

import { useId, type CSSProperties } from "react";
import { levelWord } from "../../bots/words.ts";
import { haptic } from "../../haptics.ts";

/** The scale's name, in its head, before the level it stands at. */
export const QUALITY_LABEL = "Quality";
/** The end of the scale at its lowest level. */
export const FASTER = "Faster";
/** The end of the scale at its highest level. */
export const MORE_DETAIL = "More detail";
/** What a higher level costs: after the plan line under the box while a scale shows. */
export const HIGHER_COSTS = "Higher effort can take longer and cost more.";

/** The levels the design names, by the engine's id for each, with what each does. */
const LEVELS: Record<string, { name: string; line: string }> = {
  low: { name: "Low", line: "Make a quick first pass." },
  medium: { name: "Medium", line: "Balance speed and detail." },
  high: { name: "High", line: "Check the reference, colors and contrast." },
  xhigh: { name: "Extra high", line: "Compare designs and refine the details." },
  max: { name: "Max", line: "Take extra time to review the whole design." },
};

const named = (level: string) => (Object.hasOwn(LEVELS, level) ? LEVELS[level] : undefined);

/** A level as the scale names it: the design's name, else the model's own from the engine. */
export const levelName = (level: string): string => named(level)?.name ?? levelWord(level);

/** The tip's words: what the level does, where the design says; none for a level it doesn't name. */
export const levelLine = (level: string): string | undefined => named(level)?.line;

/**
 * The scale moved to the stop at `index`: a level other than the one it stands at is chosen, with a
 * step on the trackpad. A slider says each stop it reaches once, so a step is one stop, never a pixel.
 */
export function moveScale(
  levels: readonly string[],
  level: string,
  index: number,
  onChange: (level: string) => void,
): void {
  const next = levels[index];
  if (next === undefined || next === level) return;
  onChange(next);
  haptic("align");
}

export function EffortScale({
  levels,
  level,
  disabled,
  onChange,
}: {
  levels: readonly string[];
  level: string;
  disabled: boolean;
  onChange: (level: string) => void;
}) {
  const id = useId();
  const at = Math.max(0, levels.indexOf(level));
  const last = levels.length - 1;
  const tip = levelLine(level);
  const to = (index: number) => moveScale(levels, level, index, onChange);
  return (
    <div className="td-quality">
      <div className="td-quality-head">
        <span id={`${id}-name`}>{QUALITY_LABEL}</span>
        <span className="td-quality-level">{levelName(level)}</span>
      </div>
      <div className="td-quality-scale">
        <button
          type="button"
          aria-label={"Faster, set quality to " + levelName(levels[0]!)}
          disabled={disabled}
          onClick={() => to(0)}
        >
          {FASTER}
        </button>
        <span className="td-quality-track">
          <span
            className="td-quality-stops"
            aria-hidden="true"
            style={{ "--td-reached": `${(at / last) * 100}%` } as CSSProperties}
          >
            {levels.map((each, index) => (
              <i key={each} data-reached={index <= at || undefined} />
            ))}
          </span>
          <input
            type="range"
            min={0}
            max={last}
            step={1}
            value={at}
            disabled={disabled}
            aria-labelledby={`${id}-name`}
            aria-valuetext={levelName(level) + " effort"}
            {...(tip === undefined ? {} : { "aria-describedby": `${id}-tip` })}
            onChange={(event) => to(Number(event.target.value))}
          />
        </span>
        <button
          type="button"
          aria-label={"More detail, set quality to " + levelName(levels[last]!)}
          disabled={disabled}
          onClick={() => to(last)}
        >
          {MORE_DETAIL}
        </button>
      </div>
      {tip !== undefined && (
        <span id={`${id}-tip`} role="tooltip" className="td-quality-tip">
          {tip}
        </span>
      )}
    </div>
  );
}
