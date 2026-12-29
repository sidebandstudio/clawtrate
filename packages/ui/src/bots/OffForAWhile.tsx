// Notifications off for a while (#5081), wherever they are switched: the choice beside a switch that
// is off, and the time field "Until…" opens. The page that draws them keeps the choice.

import {
  OFF_FOR_A_WHILE,
  offUntil,
  untilFirst,
  type ClockStyle,
  type ClockTime,
  type OffFor,
  type QuietHours,
} from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useMinuteClock } from "../cards/context.tsx";
import { clockText, parseClockText } from "../notify.ts";
import { Select, type SelectRow } from "./parts.tsx";

/**
 * The three choices as a menu's rows. "Until…" holds at once, until the next full hour at least an
 * hour away, and `timed` says its time field is to open.
 */
export function offForRows(
  now: Date,
  quiet: QuietHours,
  clock: ClockStyle | undefined,
  choose: (offFor: OffFor, timed: boolean) => void,
): SelectRow[] {
  return [
    {
      label: OFF_FOR_A_WHILE.hour,
      close: "back",
      onSelect: () => choose("hour", false),
    },
    {
      label: OFF_FOR_A_WHILE.morning(now),
      note: OFF_FOR_A_WHILE.morningNote(now, quiet, clock),
      close: "back",
      onSelect: () => choose("morning", false),
    },
    {
      label: OFF_FOR_A_WHILE.until,
      // The time field takes the keyboard from there, once it shows.
      close: "back",
      onSelect: () => choose(untilFirst(new Date()), true),
    },
  ];
}

/**
 * The one time field "Until…" opened on a page. It stays until what it is of is on again or no
 * longer shown, and doesn't come back with it.
 */
export function useUntilField(
  /** Until when that is off, as the host keeps it: null when it isn't, undefined when not shown. */
  keptUntil: (whose: string) => number | null | undefined,
) {
  const [open, setOpen] = useState<{ whose: string; kept: boolean } | null>(null);
  // Where the keyboard was left by the press that opened it.
  const press = useRef<{ at: Element | null } | null>(null);
  // The end last said of the field open now.
  const said = useRef<number | null>(null);
  if (open !== null) {
    const until = keptUntil(open.whose);
    // Not off yet right after the press: the host is still being told.
    if (until === undefined || (until === null && open.kept)) setOpen(null);
    else if (until !== null && !open.kept) setOpen({ ...open, kept: true });
  }
  return {
    isOf: (whose: string | null) => open !== null && open.whose === whose,
    open(whose: string) {
      setOpen({ whose, kept: false });
      press.current = { at: document.activeElement };
      said.current = null;
    },
    close: () => setOpen(null),
    /** The host didn't keep it: a field with nothing kept goes. */
    refused: useCallback((whose: string) => {
      setOpen((was) => (was?.whose === whose && !was.kept ? null : was));
    }, []),
    /** Whether the field takes the keyboard: once for a press, and only from where that left it. */
    takesKeyboard() {
      const from = press.current;
      press.current = null;
      const at = document.activeElement;
      return from !== null && (at === from.at || at === document.body);
    },
    /** Says an end, unless it is the one said last. */
    say(until: number, speak: (until: number) => void) {
      if (said.current === until) return;
      said.current = until;
      speak(until);
    },
  };
}

/** What a time field needs of `useUntilField`. */
export type UntilField = Pick<ReturnType<typeof useUntilField>, "takesKeyboard" | "say">;

/**
 * For a part that goes by itself once what it is of is on again: the keyboard, when it was in there,
 * goes to that row's own control (`to`, or the button in it).
 */
export function useKeyboardBack(
  part: RefObject<HTMLElement | null>,
  to: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(
    () => () => {
      if (!part.current?.contains(document.activeElement)) return;
      const control = to.current;
      // Once the part has gone, and only if nothing else took the keyboard.
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        (control?.querySelector("button") ?? control)?.focus();
      });
    },
    [part, to],
  );
}

/** The small choice beside a switch that is off, named by what the switch is for. */
export function OffForAWhile({
  name,
  quiet,
  clock,
  toggle,
  onChoose,
}: {
  name: string;
  quiet: QuietHours;
  clock: ClockStyle | undefined;
  /** The switch it is beside. */
  toggle: RefObject<HTMLElement | null>;
  onChoose: (offFor: OffFor, timed: boolean) => void;
}) {
  const now = new Date(useMinuteClock());
  const part = useRef<HTMLSpanElement>(null);
  useKeyboardBack(part, toggle);
  return (
    <span className="off-for" ref={part}>
      <Select
        label={name}
        value=""
        none={OFF_FOR_A_WHILE.title}
        labelShown={false}
        choices={[]}
        rows={offForRows(now, quiet, clock, onChoose)}
        onChoose={() => {}}
        testId="off-for-a-while"
      />
    </span>
  );
}

/** The time "Until…" opened, under its row: each whole time is kept at once, and its end said on leaving it. */
export function OffUntilTime({
  name,
  until,
  quiet,
  field,
  control,
  onSet,
  speak,
}: {
  /** What the time is of, for a screen reader. */
  name: string;
  until: number;
  quiet: QuietHours;
  field: UntilField;
  /** Its row's switch, or what its button is in. */
  control: RefObject<HTMLElement | null>;
  onSet: (time: ClockTime) => Promise<unknown>;
  /** Tells a screen reader of an end. */
  speak: (until: number) => void;
}) {
  const part = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [setting, setSetting] = useState<ClockTime | null>(null);
  const at = new Date(until);
  const time = setting ?? { hour: at.getHours(), minute: at.getMinutes() };
  // At each drawing: a second press of "Until…" finds the field already there.
  useEffect(() => {
    if (field.takesKeyboard()) input.current?.focus();
  });
  useKeyboardBack(part, control);
  return (
    <div className="quiet-hours-times off-until" role="group" aria-label={name} ref={part}>
      <label className="quiet-hours-time">
        <span>Until</span>
        <input
          ref={input}
          className="input"
          type="time"
          value={clockText(time)}
          data-testid="off-until-time"
          onChange={(event) => {
            const next = parseClockText(event.target.value);
            if (!next || clockText(next) === clockText(time)) return;
            setSetting(next);
            const kept = () => setSetting((now) => (now === next ? null : now));
            void onSet(next).then(kept, kept);
          }}
          onBlur={() => field.say(setting ? offUntil(setting, new Date(), quiet) : until, speak)}
        />
      </label>
    </div>
  );
}
