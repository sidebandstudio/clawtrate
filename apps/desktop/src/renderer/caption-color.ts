/**
 * Windows and Linux draw their caption buttons over the title row in the colour the page names as
 * its theme colour (main/index.ts): the title row's fill, `--bg-rail`, as the theme, the system's
 * light or dark and a high-contrast theme make it. A swatch that is never seen holds that fill.
 */
export function keepCaptionColor(): void {
  const swatch = document.createElement("div");
  swatch.setAttribute("aria-hidden", "true");
  swatch.style.cssText = "position:fixed;width:0;height:0;background-color:var(--bg-rail)";
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  document.body.append(swatch);
  document.head.append(meta);
  const name = () => {
    const color = getComputedStyle(swatch).backgroundColor;
    if (meta.content !== color) meta.content = color;
  };
  // The chosen theme is painted on the root with these two attributes (appearance/store.ts); the
  // system's light, dark and high contrast come with these two media queries.
  new MutationObserver(name).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-palette"],
  });
  for (const query of ["(prefers-color-scheme: dark)", "(forced-colors: active)"])
    matchMedia(query).addEventListener("change", name);
  name();
}
