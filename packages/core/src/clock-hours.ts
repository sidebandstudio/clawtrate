/**
 * For a time inside English words: the 24-hour clock where this device's region has it, so the words
 * agree with the time fields and the dates the system writes beside them.
 */
export const CLOCK_HOURS: Pick<Intl.DateTimeFormatOptions, "hourCycle"> =
  new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 === false
    ? { hourCycle: "h23" }
    : {};
