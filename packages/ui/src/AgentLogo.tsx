// A program's own logo on its rounded tile, drawn from `agent-logos.ts`. It stands beside the
// program's name, which stays what is read out: the logo is hidden from screen readers.
import { AGENT_LOGOS, shapeFill, type AgentLogoKey } from "./agent-logos.ts";
import "./agent-logo.css";

/** A program's logo alone, at the size its place gives it. */
export function LogoShapes({ logo }: { logo: AgentLogoKey }) {
  const data = AGENT_LOGOS[logo];
  return (
    <svg viewBox={data.viewBox}>
      {data.shapes.map((shape, at) => {
        const paint = {
          fill: shapeFill(data, shape),
          fillRule: shape.fillRule,
          fillOpacity: shape.fillOpacity,
          stroke: shape.stroke,
          strokeWidth: shape.strokeWidth,
          strokeLinecap: shape.strokeLinecap,
        };
        return shape.type === "path" ? (
          <path key={at} d={shape.d} {...paint} />
        ) : (
          <circle key={at} cx={shape.cx} cy={shape.cy} r={shape.r} {...paint} />
        );
      })}
    </svg>
  );
}

/** `className`: the tile's size where it is drawn; its look is the one tile everywhere. */
export function AgentLogo({ logo, className }: { logo: AgentLogoKey; className: string }) {
  return (
    <span className={`agent-tile ${className}`} data-logo={logo} aria-hidden="true">
      <LogoShapes logo={logo} />
    </span>
  );
}
