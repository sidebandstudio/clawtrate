// An app.asar as @electron/asar gives it on Windows, where a file is listed, and found again, by a
// name with backslashes alone.
import { expect, it, vi } from "vitest";
import { APPS_OFF_TEXT } from "../../../packages/engine/src/apps/on.ts";
import { appScripts, appsProblem } from "../packaging/app-scripts.ts";

const files = vi.hoisted(() => new Map<string, string>());
vi.mock("@electron/asar", () => ({
  uncache: () => {},
  listPackage: () => ["\\out", "\\out\\main", ...[...files.keys()].map((name) => `\\${name}`)],
  extractFile: (_archive: string, name: string) => {
    const text = files.get(name);
    if (text === undefined) throw new Error(`"${name}" was not found in this archive`);
    return Buffer.from(text);
  },
}));

it("the scripts of a Windows app are found, those in a folder of their own too, and say whether it has apps", () => {
  files.set("package.json", "{}");
  files.set("out\\renderer\\page.js", "page");
  files.set("out\\main\\index.js", "main");
  files.set("out\\main\\chunks\\engine.js", "engine");
  expect(appScripts("app.asar")).toEqual(["main", "engine"]);
  expect(appsProblem("app.asar", undefined)).toBeUndefined();
  expect(appsProblem("app.asar", "off")).toContain("was built with apps on");
  files.set("out\\main\\chunks\\engine.js", `engine "${APPS_OFF_TEXT}"`);
  expect(appsProblem("app.asar", "off")).toBeUndefined();
});
