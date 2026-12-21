import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

// Compile the app's source and its fixture together. Only the PDF fixture
// needs the scratch path. The notification fixture takes a fixed vector.
function swift(source: string, fixture: string, argument?: string, timeout = 30_000) {
  const scratch = tempDir("iphone-swift-");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const result = execFileSync("xcrun", ["swift", "-", argument ?? scratch], {
    input: read(source) + "\n" + read(fixture),
    env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
    encoding: "utf8",
    timeout,
  });
  return result.trim().split(/\r?\n/);
}

describe.runIf(process.platform === "darwin")("the iPhone app's Swift", () => {
  // briefs.test.ts checks the vector against the engine's sealBrief.
  it("F-724: the extension opens the engine's sealed brief, and leaves one it can't open", () => {
    const vector = new URL("./fixtures/brief-vector.json", import.meta.url);
    const { text } = JSON.parse(readFileSync(vector, "utf8")) as { text: string };
    expect(
      swift(
        "../config/briefs/Brief.swift",
        "./fixtures/brief-open.swift",
        fileURLToPath(vector),
        120_000,
      ),
    ).toEqual([`opened ${text}`, "wrong key nil"]);
  }, 125_000);

  it("F-535: ImageIO checks the actual picture format, canvas and frame budget before display", () => {
    expect(
      swift(
        "../modules/clawtrate-preview/ios/PictureBudget.swift",
        "./fixtures/picture-budget.swift",
      ),
    ).toEqual(["Picture formats and budgets passed"]);
  }, 35_000);

  it("F-115: previews check eligibility before PDFKit, keep forms read-only, and can open while cancelled reads finish", () => {
    expect(
      swift("../modules/clawtrate-preview/ios/ReadOnlyPDF.swift", "./fixtures/pdf-form.swift"),
    ).toEqual([
      "read-only fields [true, true] Original value",
      "cancelled true",
      "non-PDF skipped true",
      "ineligible PDF skipped true",
      "original bytes true",
      "original fields [false, false]",
      "opened during cancellation true",
      "parser available again true",
    ]);
  }, 35_000);

  it("F-622: the native host installs only after UIKit confirms a hinge", () => {
    expect(
      swift(
        "../modules/clawtrate-layout/ios/VerticalBarInstallation.swift",
        "./fixtures/vertical-bar.swift",
      ),
    ).toEqual(["false", "true", "false"]);
  }, 35_000);
});
