// The time zone list a routine is written in: this device's zone (Auto-detect), the zones the bot's
// routines already use, then every zone, each named by its city. The Routines editor and the card
// that repeats a brief offer the same list.
import type { Routine } from "@clawtrate/core";
import { Select } from "../bots/parts.tsx";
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
  value,
  botName,
  zones,
  disabled,
  overPage = false,
  onChange,
}: {
  id: string;
  value: string;
  botName: string;
  zones: string[];
  disabled?: boolean;
  /** In a card in a chat. */
  overPage?: boolean;
  onChange: (tz: string) => void;
}) {
  const all = Intl.supportedValuesOf("timeZone");
  const rest = all.filter((zone) => !zones.includes(zone));
  if (value !== "auto" && !all.includes(value) && !zones.includes(value)) rest.push(value);
  const named = (zone: string, group: string) => ({ value: zone, label: zoneCity(zone), group });
  return (
    <Select
      label="Time zone"
      labelShown={false}
      field={{ id }}
      disabled={disabled ?? false}
      overPage={overPage}
      value={value}
      choices={[
        { value: "auto", label: `Auto-detect (${zoneCity(viewerZone())})` },
        ...zones.map((zone) => named(zone, `${botName}'s routines`)),
        ...rest.map((zone) => named(zone, "Every zone")),
      ]}
      onChoose={onChange}
    />
  );
}
