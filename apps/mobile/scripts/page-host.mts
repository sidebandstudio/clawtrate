// Make the WKWebView document a bot's interactive page runs in (`InteractivePage.tsx`), for Metro
// to embed. It holds the engine's page runtime unchanged: the hash-checked frame and its worker,
// in a frame sandboxed as the desktop's is. No page bytes are ever part of this document.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pageRuntime } from "../../../packages/engine/pages/build.ts";

const sha = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

// The only script of the top document. It hands the page to the frame and passes back what the
// frame reports, by shape only, each with the version it was opened as, so the app never credits a
// version with what the one it replaced said last. Of a chat's page sizes, never text, leave the
// WebView, until the person saves it to Apps with what they set on it (`keep`). A page opened as an app (`app`, #6634) has its records from the app's session
// (packages/core/src/app-session.ts) through `tell`, each start of it anew (`opened`), and what it
// writes and keeps goes back to that session, which checks it. What the
// person set on any other page stays here: a version opened in place of another begins with it, and
// when that one never started, with what it began with (packages/ui/src/work/page-values.ts).
// Restart lets it go.
// A page that fills its place follows the system's text size: it is drawn as many times larger as
// the text is (`scale`), on a page at least 240 points wide, and its end scrolls clear of the
// home indicator (`inset`). Focus doesn't zoom it.
const host = (frame: string, worker: string) => `(() => {
  const frameDocument = ${JSON.stringify(frame)};
  const runtime = ${JSON.stringify(worker)};
  const tell = (data) => window.ReactNativeWebView.postMessage(JSON.stringify(data));
  let view = null;
  let page = null;
  let listening = false;
  let begun = [];
  let kept = [];
  let up = false;
  let drawnScale;
  function fit() {
    if (!page.fills) return;
    const scale = Math.max(1, Math.min(page.scale ?? 1, innerWidth / 240));
    view.style.width = innerWidth / scale + "px";
    view.style.height = innerHeight / scale + "px";
    view.style.transform = scale > 1 ? "scale(" + scale + ")" : "";
    drawnScale = scale;
  }
  // The Duo briefly gives the page the whole display mid-fold. That would clamp its scroll.
  let fitting;
  addEventListener("resize", () => {
    if (!page?.fills) return;
    clearTimeout(fitting);
    fitting = setTimeout(fit, 550);
  });
  function mount(values) {
    view?.remove();
    listening = false;
    up = false;
    begun = kept = values;
    view = document.createElement("iframe");
    view.sandbox = "allow-scripts";
    view.referrerPolicy = "no-referrer";
    view.title = page.title;
    view.srcdoc = frameDocument;
    fit();
    document.body.append(view);
  }
  addEventListener("message", (event) => {
    const data = event.data;
    if (!view || event.source !== view.contentWindow || !data?.clawtratePage) return;
    if (data.listening) {
      listening = true;
      view.contentWindow.postMessage(
        {
          ...{ openPage: true, source: page.source, runtime, dark: page.dark, theme: page.theme, kept },
          ...{ app: page.app, fills: page.fills },
        },
        "*",
      );
      if (page.app) tell({ opened: true, version: page.version });
    } else if (page.app && !page.fills && data.field !== undefined) {
      const field = data.field;
      if (field === null || (Array.isArray(field) && field.length === 2 &&
          field.every(Number.isFinite) && field[0] >= 0 && field[0] < field[1] && field[1] <= 16000))
        tell({ field, tapped: data.tapped === true, version: page.version });
    } else if (page.app && typeof data.editing === "boolean") {
      tell({ editing: data.editing, version: page.version });
    } else if (page.app && typeof data.edited === "boolean") {
      tell({ edited: data.edited, version: page.version });
    } else if (page.app && data.appWrite) {
      tell({ appWrite: data.appWrite, sent: Date.now(), version: page.version });
    } else if (data.error) tell({ error: true, version: page.version });
    else if (data.escape) tell({ escape: true });
    else if (Array.isArray(data.kept)) {
      kept = data.kept;
      if (page.app) tell({ kept, full: data.full === true, sent: Date.now(), version: page.version });
    }
    else if (data.started) {
      up = true;
      tell({ started: true, version: page.version });
    } else if (Number.isFinite(data.height)) {
      const height = Math.min(16000, Math.max(80, Math.ceil(data.height)));
      if (!page.fills) view.style.height = height + "px";
      tell({ height, controls: data.controls === true, version: page.version });
    }
  });
  window.page = {
    open(input) {
      const bytes = Uint8Array.from(atob(input.source), (char) => char.charCodeAt(0));
      const values = input.kept ?? (page ? (up ? kept : begun) : []);
      // A version in place of another keeps the page's colours.
      page = { ...page, ...input, source: new TextDecoder().decode(bytes) };
      if (page.fills)
        document.querySelector("meta[name=viewport]").content =
          "width=device-width,initial-scale=1,maximum-scale=1";
      mount(values);
    },
    restart() {
      if (page) mount([]);
    },
    // What the session tells the page, only to the version it is for.
    tell(message, version) {
      if (page?.app && listening && version === page.version)
        view.contentWindow.postMessage({ openPage: true, ...message }, "*");
    },
    keep() {
      if (page) tell({ kept, version: page.version });
    },
    look(dark, colours, scale, inset) {
      if (!page) return;
      const changed = scale !== page.scale;
      page = { ...page, scale };
      if (changed) fit();
      const theme = page.fills ? { ...colours, "--inset-bottom": inset / drawnScale + "px" } : colours;
      page = { ...page, dark, theme };
      if (listening) view.contentWindow.postMessage({ openPage: true, dark, theme }, "*");
    },
  };
  tell({ ready: true });
})();`;

export async function pageHost(): Promise<string> {
  const { frame, worker } = await pageRuntime();
  const script = host(frame, worker).replace(/<\/script/gi, "<\\/script");
  // The frame's own display script is the only other one allowed: a srcdoc frame keeps the
  // policy of the document that holds it as well as its own.
  const display = /<script>([\s\S]*)<\/script>/.exec(frame)?.[1];
  if (display === undefined) throw new Error("The page frame has no display script.");
  const policy = `default-src 'none'; script-src ${sha(script)} ${sha(display)}; worker-src blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;background:transparent}iframe{display:block;border:0;width:100%;height:720px;transform-origin:0 0}</style></head><body><script>${script}</script></body></html>`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const build = join(import.meta.dirname, "..", "build");
  mkdirSync(build, { recursive: true });
  writeFileSync(
    join(build, "page-host.js"),
    `export default ${JSON.stringify(await pageHost())};\n`,
  );
}
