import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

// electron-vite preserves each source file's URL. The config bundle itself
// can be in a different directory when the update tests import the config.
const root = dirname(fileURLToPath(import.meta.url));

// No code from a bot is ever passed to the bundler. These are the same bytes in
// the agent's preview, the web app and the packaged app.
async function bundle(entry: string): Promise<string> {
  const result = await build({
    root,
    logLevel: "error",
    configFile: false,
    publicDir: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      target: "es2022",
      minify: true,
      lib: { entry: join(root, entry), formats: ["iife"], name: "Page" },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!output || !("output" in output)) throw new Error("No page bundle");
  return output.output[0].code;
}

let cached: Promise<{ worker: string; frame: string; react: string; preview: string }> | undefined;
export function pageRuntime() {
  return (cached ??= (async () => {
    const script = readFileSync(join(root, "display.js"), "utf8").replaceAll("\r\n", "\n");
    const hash = createHash("sha256").update(script).digest("base64");
    const policy = `default-src 'none'; script-src 'sha256-${hash}'; worker-src blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'`;
    const frame = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>*{box-sizing:border-box}html,body{margin:0;padding:0}html{overflow-y:hidden}body{display:flow-root;overflow-wrap:anywhere;font:15px/1.5 system-ui,sans-serif}button,input,select,textarea{font:inherit;color:inherit}button{cursor:pointer}img,svg,canvas{max-width:100%}button:focus-visible{outline:2px solid var(--primary);outline-offset:2px}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}</style></head><body><script>${script}</script></body></html>`;
    // The saved HTML contains its own copy of React, React DOM and Scheduler.
    // All three packages share this notice.
    const license = readFileSync(
      join(root, "..", "node_modules", "react", "LICENSE"),
      "utf8",
    ).replaceAll("\r\n", "\n");
    return {
      preview: readFileSync(join(root, "preview.js"), "utf8"),
      worker: await bundle("worker.js"),
      frame,
      react: "/* React, React DOM and Scheduler\n" + license + "*/\n" + (await bundle("react.js")),
    };
  })());
}

export async function pageDefines(renderer = false) {
  const { worker, frame, react, preview } = await pageRuntime();
  return {
    __CLAWTRATE_PAGE_RUNTIME__: JSON.stringify({
      worker,
      frame,
      ...(renderer ? {} : { react, preview }),
    }),
  };
}
