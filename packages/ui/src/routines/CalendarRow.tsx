// Under the instructions of a routine started from a template that can use the person's calendar:
// that it isn't in it yet, with the way to add it, or that it was just added.
import { useContext, useState } from "react";
import { calendarRow } from "../connections/task-words.ts";
import { CloseIcon } from "../icons.tsx";
import { OpenSettings } from "../settings-close.ts";
import { calendarDismissed, dismissCalendar } from "./calendar.ts";

export function CalendarRow({
  botId,
  calendar,
  disabled,
}: {
  botId: string;
  calendar: "read" | "add" | null;
  disabled: boolean;
}) {
  const openSettings = useContext(OpenSettings);
  const [dismissed, setDismissed] = useState(calendarDismissed);
  /** Add was pressed in this form: once the calendar is there, that is said. */
  const [asked, setAsked] = useState(false);
  if (calendar === "read" && asked)
    return (
      <p className="r-hint" role="status" data-testid="routine-calendar">
        Your calendar is included now.
      </p>
    );
  if (calendar !== "add" || dismissed || !openSettings) return null;
  return (
    <p className="r-hint r-calendar" data-testid="routine-calendar">
      <span>
        Your calendar isn&apos;t included.{" "}
        <button
          type="button"
          className="link-button"
          disabled={disabled}
          onClick={() => {
            setAsked(true);
            openSettings("access", false, calendarRow(botId));
          }}
        >
          Add calendar
        </button>
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label="Don't offer the calendar again"
        disabled={disabled}
        onClick={() => {
          dismissCalendar();
          setDismissed(true);
          document.getElementById("e-text")?.focus();
        }}
      >
        <CloseIcon />
      </button>
    </p>
  );
}
