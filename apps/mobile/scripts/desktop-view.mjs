// Make a self-contained WKWebView document for Metro to embed. The WebView never fetches code.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rolldown } from "rolldown";

const app = join(import.meta.dirname, "..");
const bundle = await rolldown({ input: join(app, "desktop-view/view.mjs"), platform: "browser" });
try {
  const { output } = await bundle.generate({ format: "es", codeSplitting: false });
  const script = output[0].code.replace(/<\/script/gi, "<\\/script");
  const hash = createHash("sha256").update(script).digest("base64");
  const html = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data: blob:">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;touch-action:none}
#stage,#gestures{position:absolute;inset:0;touch-action:none}
canvas{touch-action:none}
</style>
<div id="stage"></div><div id="gestures" hidden></div><script type="module">${script}</script>`;
  const build = join(app, "build");
  await mkdir(build, { recursive: true });
  await writeFile(join(build, "desktop-view.js"), `export default ${JSON.stringify(html)};\n`);
} finally {
  await bundle.close();
}
