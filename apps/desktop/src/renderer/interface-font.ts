import type { Plugin } from "vite";

// The first window uses this face before it knows which conversation to open.
// Use the file Vite already emitted for the stylesheet, including its content hash.
export const interfaceFont = (protocol: "file" | "http"): Plugin => ({
  name: "interface-font",
  apply: "build",
  transformIndexHtml(_html, { bundle }) {
    const font = Object.values(bundle ?? {}).find(
      (file) => file.type === "asset" && file.names.includes("figtree-latin-wght-normal.woff2"),
    );
    if (!font) throw new Error("The interface font is missing from the renderer build.");
    return [
      {
        tag: "link",
        attrs: {
          rel: "preload",
          as: "font",
          type: "font/woff2",
          // Match how the stylesheet requests the font. Chromium reads a file twice
          // if a local preload sets crossorigin, and an HTTP font twice if it omits it.
          ...(protocol === "http" && { crossorigin: true }),
          href: "./" + font.fileName,
        },
        injectTo: "head",
      },
    ];
  },
});
