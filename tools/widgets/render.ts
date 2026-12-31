// Pictures of the sample widgets, drawn by the widget extension's own views on this Mac:
//   node tools/widgets/render.ts <folder> [designs.json]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { showWidget, type WidgetData, type WidgetDesign } from "../../packages/core/src/widgets.ts";
import { NOW, SAMPLES } from "../../packages/core/test/widget-samples.ts";

const [folder, designs] = process.argv.slice(2);
if (!folder) throw new Error("Give a folder for the pictures.");
mkdirSync(folder, { recursive: true });
const root = resolve(import.meta.dirname, "../..");
const samples: Record<string, { design: WidgetDesign; data: WidgetData }> = designs
  ? JSON.parse(readFileSync(designs, "utf8"))
  : SAMPLES;
/** The samples' day is a fixed one, and the system counts from today: what it counts moves with it. */
const live = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (_, each) =>
    each?.type === "time" && ["left", "ago", "timer"].includes(each.show)
      ? { ...each, at: each.at + Date.now() - NOW }
      : each,
  );
const requests = Object.entries(samples).map(([name, { design, data }]) => ({
  name,
  widget: live(showWidget(design, data, NOW)),
}));
const work = mkdtempSync(join(tmpdir(), "clawtrate-widgets-"));
try {
  const input = join(work, "widgets.json");
  writeFileSync(input, JSON.stringify(requests));
  const views = join(root, "apps/mobile/config/widgets");
  const program = join(work, "render");
  const swift = ["ShownWidget.swift", "WidgetBlocks.swift"].map((file) => join(views, file));
  execFileSync(
    "xcrun",
    [
      "swiftc",
      "-parse-as-library",
      "-O",
      "-o",
      program,
      ...swift,
      join(root, "tools/widgets/render.swift"),
    ],
    { stdio: "inherit" },
  );
  const fonts = [
    "400Regular/Figtree_400Regular",
    "500Medium/Figtree_500Medium",
    "600SemiBold/Figtree_600SemiBold",
  ];
  execFileSync(
    program,
    [
      input,
      resolve(folder),
      ...fonts.map((font) =>
        join(root, `apps/mobile/node_modules/@expo-google-fonts/figtree/${font}.ttf`),
      ),
    ],
    { stdio: "inherit" },
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
