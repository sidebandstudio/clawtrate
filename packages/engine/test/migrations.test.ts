// The record's migrations as a list: `openDatabase` runs only those numbered above the record's own.
import { expect, it } from "vitest";
import { MIGRATIONS } from "../src/schema.ts";

it("#4335: each migration's number is one more than the one before it, from 1", () => {
  // One left out and added later would never run on a record already past its number.
  expect(MIGRATIONS.map(({ version }) => version)).toEqual(MIGRATIONS.map((_, index) => index + 1));
});
