import { transform } from "sucrase";
import { z } from "zod";
import { readBotBytes } from "../bots/index.ts";
import { previewInChrome } from "./page-preview.ts";
import { deliver } from "./send-file.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

type Runtime = { frame: string; worker: string; react: string; preview: string };
declare const __CLAWTRATE_PAGE_RUNTIME__: Runtime;
async function runtime(): Promise<Runtime> {
  if (typeof __CLAWTRATE_PAGE_RUNTIME__ !== "undefined") return __CLAWTRATE_PAGE_RUNTIME__;
  // Running the development engine straight from TypeScript.
  const entry = "../../pages/build.ts";
  return (await import(/* @vite-ignore */ entry)).pageRuntime();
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
  context: Pick<ToolContext, "botsRoot" | "botId">,
) {
  const { path, html, jsx } = values;
  if ([path, html, jsx].filter((v) => v !== undefined).length !== 1)
    return refuse("Give exactly one of path, html or jsx.");
  if (path && !/\.(?:html?|[jt]sx)$/i.test(path)) return refuse("Use a .html, .jsx or .tsx file.");
  const code = path
    ? new TextDecoder().decode(readBotBytes(context.botsRoot, context.botId, path, limit))
    : (jsx ?? html ?? "");
  if (!code.trim()) return refuse("The page is empty.");
  let content = code;
  if (jsx !== undefined || path?.match(/\.[jt]sx$/i)) {
    let js;
    try {
      js = transform(code, { transforms: ["typescript", "jsx", "imports"], production: true }).code;
    } catch (error) {
      return refuse("Fix the JSX before rendering. " + String(error).slice(0, 300));
    }
    const app = [
      "(()=>{const exports={};",
      "const require=id=>{if(id==='react')return globalThis.React;if(id==='react-dom/client')return globalThis.ReactDOM;throw Error('Unavailable import: '+id)};",
      js,
      "const component=exports.default??(typeof App==='function'?App:null);",
      "if(!component)throw Error('Default export a component or define App.');",
      "ReactDOM.createRoot(document.getElementById('root')).render(globalThis.React.createElement(component));})();",
    ].join("\n");
    content = '<div id="root"></div>' + script((await runtime()).react) + script(app);
  }
  if (!/<html[\s>]/i.test(content))
    content =
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>' +
      content +
      "</body></html>";
  if (Buffer.byteLength(content) > limit)
    return refuse(
      "Page exceeds 256 KiB including libraries. Shorten the source or use plain HTML.",
    );
  return content;
}

const guidance =
  " Give exactly one of path, html or jsx. Keep the complete file under 256 KiB (about 38 KiB of source with React). Use natural height, responsive CSS and inline assets. For the app theme use CSS variables --background, --foreground, --muted-foreground and --primary with fallback colors. This is an isolated DOM with local events and state. No remote imports, network, storage, navigation, embedded frames, inline event attributes or form submissions.";

export const previewPage = defineTool({
  name: "preview_page",
  description:
    "Privately render a page and return a screenshot, measured height, horizontal overflow, errors and logs. Requires Chrome, Chromium or Edge on the engine. Inspect it at chat and phone widths and test interactions before using render_page." +
    guidance,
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
        "Optional JS after mount, inside the same isolated page. Call element.click(), await updates, then console.log results or throw if incorrect. Keep it under one second.",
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
    );
  },
});

export const renderPage = defineTool({
  name: "render_page",
  description:
    "Publish one interactive page directly in this conversation. Use for a flashcard deck, working product mockup, interactive chart or original visual. Preview and refine the same source with preview_page first. The person can interact in place or expand the page. Do not also attach it or repeat its code." +
    guidance,
  input: {
    ...source,
    title: z
      .string()
      .trim()
      .min(1)
      .max(90)
      .regex(/^[^/\\:*?"<>|\p{Cc}]+$/u)
      .describe("Short, descriptive page title without an extension."),
  },
  async run(values, context) {
    const page = await compilePage(values, context);
    if (context.signal.aborted) return refuse("Cancelled.");
    const title = values.title.replace(/\.html?$/i, "").trim();
    if (!title || Buffer.byteLength(title) > 250) return refuse("Choose a short page title.");
    return deliver(context, title + ".html", Buffer.from(page), "application/vnd.clawtrate.page");
  },
});
