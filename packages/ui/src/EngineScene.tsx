import type { Repair } from "@clawtrate/core";
import { useId, useLayoutEffect, useRef } from "react";
import { appearanceStore, useAppearance } from "./appearance/store.ts";
import mark from "./assets/logo-mark.png";

/** The panel and Settings can both be open. SVG paint servers and use references are
 * document-wide, so give each copy its own names before putting it in the document. */
function drawing(markup: string, prefix: string) {
  const scoped = markup.replace(/(\bid="|url\(#|href="#)/g, `$1${prefix}`);
  const svg = new DOMParser().parseFromString(scoped, "image/svg+xml").documentElement;
  svg.querySelector("image")?.setAttribute("href", mark);
  svg.setAttribute("focusable", "false");
  const parts = new Map<string, Element>();
  for (const group of svg.querySelectorAll("g[id]"))
    parts.set(group.id.slice(prefix.length), group);
  return { svg, parts };
}

/** Decorative only. The live status and controls work independently of loading the art. */
export function EngineScene({ phase, version }: { phase: Repair; version: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const prefix = `garage${useId().replace(/[^a-zA-Z0-9]/g, "")}-`;
  useAppearance();
  const dark = appearanceStore().shownMode() === "dark";
  useLayoutEffect(() => {
    const root = host.current;
    if (!root) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void import("@clawtrate/core/engine-scene").then(
      ({ garage, playRepair }) => {
        if (disposed) return;
        const { svg, parts } = drawing(garage(dark, version), prefix);
        root.replaceChildren(svg);
        const media = matchMedia("(prefers-reduced-motion: reduce)");
        let visible = true;
        let moving: boolean | undefined;
        let stop: (() => void) | undefined;
        const refresh = () => {
          const animate =
            visible &&
            !document.hidden &&
            !media.matches &&
            document.documentElement.dataset.motion !== "reduce";
          if (animate === moving) return;
          moving = animate;
          stop?.();
          stop = playRepair(
            phase,
            animate,
            (id, { matrix, opacity }) => {
              const part = parts.get(id);
              if (matrix) part?.setAttribute("transform", `matrix(${matrix.join(" ")})`);
              if (opacity !== undefined) part?.setAttribute("opacity", String(opacity));
            },
            window,
          );
        };
        const viewport = new IntersectionObserver(([entry]) => {
          if (disposed) return;
          visible = !!entry?.isIntersecting;
          refresh();
        });
        const preference = new MutationObserver(refresh);
        viewport.observe(root);
        preference.observe(document.documentElement, { attributeFilter: ["data-motion"] });
        media.addEventListener("change", refresh);
        document.addEventListener("visibilitychange", refresh);
        refresh();
        cleanup = () => {
          stop?.();
          viewport.disconnect();
          preference.disconnect();
          media.removeEventListener("change", refresh);
          document.removeEventListener("visibilitychange", refresh);
          root.replaceChildren();
        };
      },
      () => {},
    );
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [phase, version, prefix, dark]);

  return <div ref={host} aria-hidden="true" className="engine-scene" data-phase={phase} />;
}
