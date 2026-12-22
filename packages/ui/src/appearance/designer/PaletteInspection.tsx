import { ChevronIcon, CopyIcon } from "../../icons.tsx";
import { levelName } from "./EffortScale.tsx";
import type { Turn } from "./session.ts";

export function PaletteInspection({
  turn,
  disabled,
  reuse,
}: {
  turn: Turn;
  disabled: boolean;
  reuse: () => void;
}) {
  const { name, model, effort, primary, secondary, night, day } = turn;
  const lines = [
    `Theme: ${name}`,
    `Primary: ${primary}`,
    `Secondary: ${secondary}`,
    `Night background: ${night}`,
    `Day background: ${day}`,
    ...(turn.illustration ? [`Artwork: GPT Image · ChatGPT plan · ${turn.illustration}`] : []),
  ];
  const checks = [
    turn.contrastChecked && "Contrast checked in light and dark modes.",
    turn.illustration && "Illustration verified.",
    turn.wallpaperKept && "Your wallpaper was kept.",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <details
      className="td-inspection"
      onToggle={({ currentTarget: details }) => {
        if (!details.open) return;
        const log = details.closest(".td-thread");
        if (!log) return;
        const below = details.getBoundingClientRect().bottom - log.getBoundingClientRect().bottom;
        if (below > 0) log.scrollTop += below + 8;
      }}
    >
      <summary title="Inspect the generated palette">
        <span className="td-sample" aria-hidden="true">
          {[primary, secondary, night, day].map((color, index) => (
            <i key={index} style={{ backgroundColor: color }} />
          ))}
        </span>
        <span>{effort ? `${model} · ${levelName(effort)} effort` : model}</span>
        <ChevronIcon />
      </summary>
      <pre>{lines.join("\n")}</pre>
      {checks && <small>{checks}</small>}
      <button
        type="button"
        className="td-link td-reuse"
        title="Copy the text into a new theme without sending"
        onClick={reuse}
        disabled={disabled}
      >
        <CopyIcon />
        Reuse prompt
      </button>
    </details>
  );
}
