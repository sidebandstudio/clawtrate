// Maestro matches the entire plan. iOS can use a narrow space before AM or PM.
const time = "(?:1[0-2]|[1-9]):[0-5]\\d[ \u00a0\u202f][AP]M";
// A reading from just before midnight also has a date, such as "Nov 26, ".
const date = "(?:[A-Z][a-z]{2,3} \\d{1,2}, )?";

export const USAGE_PLAN =
  `Your ChatGPT plan[^:]*: 42% used, resets (?:today|tomorrow) at ${time}, ` +
  `weekly limit 18% used\\. Read ${date}${time}\\.`;
