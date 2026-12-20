// The time zone list a routine is written in: this device's zone (Auto-detect), the zones the bot's
// routines already use, then every zone, each named by its city. The Routines editor and the card
// that repeats a brief offer the same list.
import type { Routine } from "@clawtrate/core";
import { viewerZone, zoneCity } from "./schedule.ts";

/** The zones the bot's routines are written in, each once, in the order they are listed. */
export function botZones(routines: readonly Routine[], botId: string): string[] {
  return [
    ...new Set(
      routines
        .filter((each) => each.botId === botId && each.schedule.tz)
        .map((each) => each.schedule.tz!),
    ),
  ];
}

export function ZoneSelect({
  id,
  className,
  label,
  value,
  botName,
  zones,
  disabled,
  onChange,
}: {
  id: string;
  className: string;
  /** Its name when no label names it. */
  label?: string;
  value: string;
  botName: string;
  zones: string[];
  disabled?: boolean;
  onChange: (tz: string) => void;
}) {
  const all = Intl.supportedValuesOf("timeZone");
  return (
    <select
      className={className}
      id={id}
      aria-label={label}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="auto">Auto-detect ({zoneCity(viewerZone())})</option>
      {zones.length > 0 && (
        <optgroup label={`${botName}'s routines`}>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zoneCity(zone)}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="Every zone">
        {all
          .filter((zone) => !zones.includes(zone))
          .map((zone) => (
            <option key={zone} value={zone}>
              {zoneCity(zone)}
            </option>
          ))}
        {value !== "auto" && !all.includes(value) && !zones.includes(value) && (
          <option value={value}>{zoneCity(value)}</option>
        )}
      </optgroup>
    </select>
  );
}
