// A path as a person is shown it, in short from their own folder. The rule goes by how that folder
// is written, so each system's form is checked on every system. Every name is invented.
import { describe, expect, it } from "vitest";
import { fromHome } from "../src/text.ts";

describe("a path shown in short", () => {
  it.each([
    ["a folder inside it", "/srv/people/ann/.clawtrate/bots/hazel", "~/.clawtrate/bots/hazel"],
    ["the folder itself", "/srv/people/ann", "~"],
    ["the folder itself, with its slash", "/srv/people/ann/", "~/"],
    [
      "one beside it that begins with the same letters",
      "/srv/people/anna/bots",
      "/srv/people/anna/bots",
    ],
    ["the same letters in another case", "/srv/people/Ann/bots", "/srv/people/Ann/bots"],
    ["another disk", "/Volumes/Work/bots/hazel", "/Volumes/Work/bots/hazel"],
    ["its path inside another", "/Volumes/srv/people/ann/bots", "/Volumes/srv/people/ann/bots"],
    ["a name that goes on with a backslash", "/srv/people/ann\\bots", "/srv/people/ann\\bots"],
    ["a path from nowhere in particular", "bots/hazel", "bots/hazel"],
    ["nothing", "", ""],
  ])("#6327: on macOS and Linux, %s", (_, path, shown) => {
    expect(fromHome(path, "/srv/people/ann")).toBe(shown);
    expect(fromHome(path, "/srv/people/ann/")).toBe(shown);
  });

  it.each([
    [
      "a folder inside it",
      "D:\\People\\Ann\\.clawtrate\\bots\\hazel",
      "%USERPROFILE%\\.clawtrate\\bots\\hazel",
    ],
    ["one written with the other slash", "D:/People/Ann/bots", "%USERPROFILE%/bots"],
    ["one with both", "D:\\People/Ann\\bots/hazel", "%USERPROFILE%\\bots/hazel"],
    ["one in another case", "d:\\people\\ann\\bots", "%USERPROFILE%\\bots"],
    ["the folder itself", "D:\\People\\Ann", "%USERPROFILE%"],
    [
      "one beside it that begins with the same letters",
      "D:\\People\\Anna\\x",
      "D:\\People\\Anna\\x",
    ],
    ["another disk", "E:\\People\\Ann\\bots", "E:\\People\\Ann\\bots"],
  ])("#6327: on Windows, %s", (_, path, shown) => {
    for (const home of ["D:\\People\\Ann", "D:/People/Ann", "D:\\People\\Ann\\"])
      expect(fromHome(path, home), home).toBe(shown);
  });

  it("#6327: a person's folder on a shared Windows disk is shortened too", () => {
    const home = "\\\\disk\\people\\ann";
    expect(fromHome("\\\\disk\\people\\ann\\bots", home)).toBe("%USERPROFILE%\\bots");
    expect(fromHome("\\\\disk\\people\\anna\\bots", home)).toBe("\\\\disk\\people\\anna\\bots");
  });

  it("#6327: a system that names no folder of the person's, or a whole disk, shortens nothing", () => {
    for (const home of ["", "/"]) expect(fromHome("/srv/bots", home)).toBe("/srv/bots");
    expect(fromHome("C:\\bots", "C:\\")).toBe("C:\\bots");
  });
});
