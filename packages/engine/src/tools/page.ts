import { transform } from "sucrase";
import { z } from "zod";
import { PAGE_WITHOUT_BROWSER, previewInChrome } from "./page-preview.ts";
import { keysReviewed } from "./key-review.ts";
import { deliver } from "./send-file.ts";
import { botFile, defineTool, refuse, type ToolContext } from "./tool.ts";

import type { PageRuntime } from "./page-runtime.ts";

let cachedRuntime: Promise<PageRuntime> | undefined;
export function runtime(): Promise<PageRuntime> {
  return (cachedRuntime ??= import("./page-runtime.ts").then((mod) => mod.loadPageRuntime()));
}

const limit = 256 * 1024;
const source = {
  path: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe("Self-contained .html, .jsx or .tsx file in your folder."),
  html: z
    .string()
    .min(1)
    .max(limit)
    .optional()
    .describe("HTML with inline CSS and classic scripts. Use addEventListener for interaction."),
  jsx: z
    .string()
    .min(1)
    .max(limit)
    .optional()
    .describe(
      "React TSX or JSX. Default export a component or define App. React and react-dom/client are built in. Use a style tag or inline styles.",
    ),
};
const script = (js: string) =>
  "<script>\n" + js.replace(/<\/script/gi, "<\\/script") + "\n</script>";

export async function compilePage(
  values: z.infer<z.ZodObject<typeof source>>,
  context: Pick<ToolContext, "botsRoot" | "botId" | "elsewhere">,
) {
  const { path, html, jsx } = values;
  if ([path, html, jsx].filter((v) => v !== undefined).length !== 1)
    return refuse("Give exactly one of path, html or jsx.");
  if (path && !/\.(?:html?|[jt]sx)$/i.test(path)) return refuse("Use a .html, .jsx or .tsx file.");
  const code = path ? new TextDecoder().decode(botFile(context, path, limit)) : (jsx ?? html ?? "");
  if (!code.trim()) return refuse("The page is empty.");
  const isJsx = jsx !== undefined || path?.match(/\.[jt]sx$/i);
  const content = await compileSource(isJsx ? "jsx" : "html", code);
  if (Buffer.byteLength(content) > limit)
    return refuse(
      "Page exceeds 256 KiB including libraries. Shorten the source or use plain HTML.",
    );
  return content;
}

/** The document a page runs as, from what its bot wrote; `app`: one that is an app. */
export async function compileSource(
  kind: "jsx" | "html",
  code: string,
  app = false,
): Promise<string> {
  let content = code;
  if (kind === "jsx") {
    let js;
    try {
      js = transform(code, { transforms: ["typescript", "jsx", "imports"], production: true }).code;
    } catch (error) {
      return refuse("Fix the JSX before rendering. " + String(error).slice(0, 300));
    }
    const component = [
      "(()=>{const exports={};",
      "const require=id=>{if(id==='react')return globalThis.React;if(id==='react-dom/client')return globalThis.ReactDOM;if(id==='clawtrate/app')return globalThis.ClawtrateApp;throw Error('Unavailable import: '+id)};",
      js,
      "const component=exports.default??(typeof App==='function'?App:null);",
      "if(!component)throw Error('Default export a component or define App.');",
      // React removes the whole view on an uncaught error. In a conversation that stops the page
      // with its reason and the components it passed through. A saved copy opened in a browser
      // reports it as React would, and a browser without reportError throws it.
      "ReactDOM.mount(component,{onUncaughtError:(error,info)=>{if(globalThis.pageFailed)pageFailed(error,info&&info.componentStack);else if(typeof reportError==='function')reportError(error);else setTimeout(()=>{throw error})}});})();",
    ].join("\n");
    const { react, appStyle } = await runtime();
    const style = app ? `<style>\n${appStyle}</style>` : "";
    content = style + '<div id="root"></div>' + script(react) + script(component);
  }
  if (!/<html[\s>]/i.test(content))
    content =
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>' +
      content +
      "</body></html>";
  return content;
}

// What a bot reads before it makes a page. Trial runs with only the limits produced pages that
// worked and looked alike: grey cards, the system font, the app's accent. So this asks for a
// design first, then says what runs.
const design =
  " Design the page, do not only lay it out. Choose one visual direction that suits the subject and carry it through: a palette of its own, type with character, and one thing the eye lands on first. A study deck, a shop's order screen and a server dashboard should not look alike. Let the subject decide dark or light, warm or cool, serif or geometric. Grey cards on a dark page in the system font with the app's accent colour is the default to avoid, and cream paper with a serif is no better when you reach for it every time. Give the page its own background, because it sits in the conversation as an object of its own. Use the app theme variables --background, --foreground, --muted-foreground and --primary only for a small widget that should blend in. No web font loads, so name families already on the person's device and give fallbacks: Georgia, 'Iowan Old Style', Palatino, Didot, 'Bodoni 72', Futura, 'Avenir Next', 'Gill Sans', Optima, 'American Typewriter', ui-rounded, ui-monospace. Set a clear scale with one large size and small labels, and tabular figures for numbers. Where the subject has a shape, draw it in inline SVG instead of an emoji or an empty box. Use the width at 728 px, with columns or a figure beside the text, and stack at 360 px. Keep the first view near 700 px tall when the content allows. Mark a change of state with a short CSS transition. Write real, specific content, never placeholder text.";

const limits =
  " Give exactly one of path, html or jsx. Keep the complete file under 256 KiB (about 38 KiB of source with React). How a page runs: its scripts work on a private copy of the document with local state, and the person sees that copy drawn. CSS works in full, with animation, grid and :hover. Inline SVG, canvas 2D, text, range, checkbox, radio and select inputs, timers and requestAnimationFrame work. So do click, input, change, keyboard, pointer, mouse, wheel and scroll events, including mouseenter and mouseleave, though a wheel cannot stop the conversation scrolling. IntersectionObserver, ResizeObserver, element.animate, document.activeElement, and Image with a data: address for a canvas work too. A form's submit event runs, from its button and from Enter, and sends nothing. It has no FormData and no reset(): read and set its fields. For dragging use pointer events with setPointerCapture, not the drag-and-drop API. Keep what the person sets, such as a switch, a choice or an amount they type, in localStorage, and read it back as the page starts (with React, as the first value of useState). A page can start again when it is expanded or put back in the message, and it then starts with what they set. Keep only those values there, at most 32 KiB, and work out totals and labels from them. sessionStorage lasts only until the page restarts. Nothing loads from outside: no web fonts, no scripts or stylesheets by address, and images only as data: URLs. Links, embedded frames, video and audio do nothing. Inline handlers such as onclick run when they are in the page's HTML, not in markup a script adds; there use addEventListener. alert, confirm and prompt open no dialog. Let the page take its natural height.";

// How a bot revises a page it published when the person sends edits to it (#3866). The person's
// message holds only their edits; it replies to the page, and the engine names the page's id.
const revising =
  " A person's edits to a page you published here come as a reply to that page, which names its id. Revise the page: change only what the edits ask and keep the rest as it was. Publish it with render_page, giving revises that page's id, and it is drawn in place of that page. Keep the localStorage keys of the controls that stay: a revision drawn while the page is still open starts with what the person set there, as an expanded page does. A page met again after another conversation, a routine run or a reload may start over, so never count on what was set before.";

export const previewPage = defineTool({
  name: "preview_page",
  description:
    "Privately render a page and return a screenshot, measured height, horizontal overflow, errors and logs. Look at the picture at 728 and 360 px, try the controls with check, and fix what you see before render_page. The screenshot is taken after check has run, so preview once without check to see the first view. When the report lists errors, no screenshot comes back. " +
    PAGE_WITHOUT_BROWSER +
    design +
    limits,
  input: {
    ...source,
    width: z.number().int().min(280).max(1440).default(728),
    offset: z
      .number()
      .int()
      .min(0)
      .max(15999)
      .default(0)
      .describe(
        "Vertical screenshot offset in CSS pixels. Use the reported height to inspect the rest of a tall page.",
      ),
    appearance: z.enum(["dark", "light"]).default("dark"),
    check: z
      .string()
      .max(8192)
      .optional()
      .describe(
        "Optional script body run after mount, inside the same isolated page. It may use await. Call element.click(), await updates, then console.log results or throw if incorrect. Keep it under one second. The screenshot shows the page as this leaves it.",
      ),
  },
  async run(values, context) {
    const page = await compilePage(values, context);
    const { frame, worker, preview } = await runtime();
    return previewInChrome(
      preview,
      {
        frame,
        worker,
        page,
        width: values.width,
        offset: values.offset,
        dark: values.appearance === "dark",
        check: values.check ?? "",
      },
      context.signal,
      context.log,
    );
  },
});

export const renderPage = defineTool({
  name: "render_page",
  description:
    "Publish one interactive page directly in this conversation. Use for a flashcard deck, working product mockup, interactive chart or original visual. Preview and refine the same source with preview_page first, and follow its design notes. " +
    PAGE_WITHOUT_BROWSER +
    " The person can interact in place or expand the page. Do not also attach it or repeat its code." +
    revising +
    limits,
  input: {
    ...source,
    title: z
      .string()
      .trim()
      .min(1)
      .max(90)
      .regex(/^[^/\\:*?"<>|\p{Cc}]+$/u)
      .describe("Short, descriptive page title without an extension."),
    revises: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Only when this page revises a page you published in this conversation: that page's id, as the reply asking for the edits names it. The person then sees this page in place of that one.",
      ),
  },
  async run(values, context) {
    const page = await compilePage(values, context);
    if (context.signal.aborted) return refuse("Cancelled.");
    const title = values.title.replace(/\.html?$/i, "").trim();
    if (!title || Buffer.byteLength(title) > 250) return refuse("Choose a short page title.");
    const bytes = Buffer.from(page);
    const name = title + ".html";
    await keysReviewed(context, [
      { parts: values.path?.split(/[\\/]/) ?? [name], bytes: () => bytes },
    ]);
    return deliver(
      context,
      name,
      bytes,
      "application/vnd.clawtrate.page",
      undefined,
      undefined,
      undefined,
      values.revises,
    );
  },
});
