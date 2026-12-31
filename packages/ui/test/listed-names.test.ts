import { expect, it } from "vitest";
import { listed } from "../src/format.ts";

it.each(["and", "or"] as const)(
  "#6311: names in a list with %s read as Intl.ListFormat, which the iPhone lacks, writes them",
  (last) => {
    const list = new Intl.ListFormat("en-US", {
      type: last === "and" ? "conjunction" : "disjunction",
    });
    for (const names of [
      [],
      ["Ash"],
      ["Ash", "Fern"],
      ["Ash", "Fern", "Kit"],
      ["A", "B", "C", "D"],
    ])
      expect(listed(names, last)).toBe(list.format(names));
  },
);
