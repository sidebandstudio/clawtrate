import { describe, expect, it, vi } from "vitest";
import { bringTwoSkills, oneOfTwo } from "./import-skill-names.ts";

// A stand-in for a disk that ignores capitals; import-skill-names.windows.test.ts has a real one.
const disk = vi.hoisted(() => ({ folders: [] as string[] }));
vi.mock("node:fs", async (importOriginal) => {
  const { caselessFs } = await import("../../import/test/caseless-disk.ts");
  return caselessFs(await importOriginal(), disk.folders);
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const { caselessPromises } = await import("../../import/test/caseless-disk.ts");
  return caselessPromises(await vi.importActual("node:fs"), await importOriginal(), disk.folders);
});

describe("two skills whose names differ only in capitals", () => {
  it("#2112: where the disk ignores capitals the first comes over whole and the other is counted", async () => {
    const got = await bringTwoSkills(disk.folders);
    const one = oneOfTwo(got.skill);
    expect(got).toMatchObject(one);
    expect(got.files).toEqual(one.files);
  });

  it.runIf(process.platform === "linux")(
    "#2112: where the disk tells capitals apart both come over",
    async () => {
      const got = await bringTwoSkills();
      expect(got).toMatchObject({ first: { came: { skills: 2 }, left: {} }, next: 0 });
      expect(got.second.left).toEqual({});
      expect(got.files).toEqual({
        Brew: { "SKILL.md": got.skill("Brew"), "leaves.md": "Green.\n" },
        brew: { "SKILL.md": got.skill("brew") },
      });
    },
  );
});
