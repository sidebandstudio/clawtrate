// The same check with this system's own path rules.
import { sep } from "node:path";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as OtherComputers from "../src/other-computers.ts";
import { readingsOf } from "../src/other-computers.ts";
import { OwnSettings } from "../src/settings-files.ts";

vi.mock("../src/other-computers.ts", async (original) => {
  const real = await original<typeof OtherComputers>();
  return { ...real, readingsOf: vi.fn(real.readingsOf) };
});

it("#6050: a command is read for other computers on Windows alone", () => {
  const folder = tempDir("own-computer-");
  const command = "cat //nas.example/docs/a.txt";
  const { other } = new OwnSettings(folder).check({ command, cwds: [folder] });
  expect(other).toEqual(sep === "/" ? [] : ["nas.example"]);
  expect(readingsOf).toHaveBeenCalledTimes(sep === "/" ? 0 : 1);
});
