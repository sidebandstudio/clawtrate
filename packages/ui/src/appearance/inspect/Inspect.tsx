import { useCallback, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Mode } from "../colour.ts";
import { rowColor, type PaintToken } from "../paint-tokens.ts";
import { useAppearance } from "../store.ts";
import type { ThemePalette } from "../theme-overrides.ts";
import { spotlightColors } from "./family.ts";
import { inspector, type Part } from "./parts.ts";
import type { Box } from "./resolve.ts";
import "./inspect.css";

export type Inspection = { on: boolean; row: PaintToken | null };
export const OFF: Inspection = { on: false, row: null };

export type InspectKeys = RefObject<((event: KeyboardEvent) => void) | null>;
type Props = {
  keysRef: InspectKeys;
  state: Inspection;
  set: (next: Inspection) => void;
  pick: (row: PaintToken) => void;
  panel: RefObject<HTMLElement | null>;
  sheet: boolean;
  advanced: boolean;
  mode: Mode;
  palette: ThemePalette;
};

type Spot = { row: PaintToken; boxes: Box[]; bottom: number };

export function Inspect({
  keysRef,
  state,
  set,
  pick,
  panel,
  sheet,
  advanced,
  mode,
  palette,
}: Props) {
  const { on, row } = state;
  const { bubbles } = useAppearance();
  const active = on || !!row;
  const reader = useRef<ReturnType<typeof inspector> | null>(null);
  const [part, show] = useState<Part | null>(null);
  const pointer = useRef<[number, number] | null>(null);
  const [bottom, limit] = useState(innerHeight);
  const [spot, draw] = useState<Spot | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const clearHover = useCallback(() => {
    pointer.current = null;
    show(null);
  }, []);
  const back = useCallback(() => {
    clearHover();
    set(row && on ? { on, row: null } : OFF);
  }, [clearHover, on, row, set]);

  useLayoutEffect(() => {
    if (!active) return;
    reader.current = inspector(document);
    // A lazy screen can add its stylesheet after the panel opened.
    const sheets = new MutationObserver(() => {
      reader.current = inspector(document);
    });
    sheets.observe(document.head, { childList: true, subtree: true });
    return () => {
      reader.current = null;
      sheets.disconnect();
      clearHover();
    };
  }, [active, clearHover]);

  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.dataset.inspect = row ? "spot" : "hover";
    const releaseKeys = holdKeyboard(panel.current!, keysRef, back);
    // Some menus listen for an outside press in document capture. The layer
    // owns even that press, before it can close the menu being inspected.
    function intercept(event: Event) {
      if (
        !(event.target instanceof Element) ||
        event.target.closest(".theme-panel, .ti-chip, .ti-bar")
      )
        return;
      if (event.type === "click" && layer.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("pointerdown", intercept, true);
    window.addEventListener("click", intercept, true);

    return () => {
      delete root.dataset.inspect;
      releaseKeys();
      window.removeEventListener("pointerdown", intercept, true);
      window.removeEventListener("click", intercept, true);
    };
  }, [active, back, row, keysRef, panel]);

  useLayoutEffect(() => {
    const editor = panel.current;
    if (!active || !editor) return;
    const colors = row && spotlightColors(row, advanced, palette, { mode, bubbles });
    let frame = 0;
    function measure() {
      frame = 0;
      if (document.querySelector("dialog:modal")) {
        set(OFF);
        return;
      }
      const edge = sheet ? editor!.getBoundingClientRect().top : innerHeight;
      limit(edge);
      if (row && colors) draw({ row, bottom: edge, boxes: reader.current!.rings(colors, edge) });
      // A scroll or a new message can move a different part under a still pointer.
      else if (pointer.current) {
        if (sheet) clearHover();
        else show(reader.current!.at(...pointer.current));
      }
    }
    const refresh = () => {
      frame ||= requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(refresh);
    resize.observe(editor);
    const changes = new MutationObserver((entries) => {
      if (entries.some(({ target }) => !layer.current?.contains(target))) refresh();
    });
    changes.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "open", "class", "hidden"],
      childList: true,
      characterData: true,
    });
    window.addEventListener("resize", refresh);
    window.addEventListener("scroll", refresh, true);
    measure();
    return () => {
      window.removeEventListener("resize", refresh);
      window.removeEventListener("scroll", refresh, true);
      resize.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active, row, panel, set, sheet, advanced, palette, mode, bubbles, clearHover]);

  // Keep the holes and rings for the reverse transition, even on a second Escape
  // partway through the first. Reduced motion has no transitions to wait for.
  useLayoutEffect(() => {
    if (row || !spot) return;
    const animations = layer.current!.getAnimations({ subtree: true });
    if (!animations.length) {
      draw(null);
      return;
    }
    let left = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!left) draw(null);
    });
    return () => {
      left = true;
    };
  }, [row, spot]);

  if (!active && !spot) return null;
  return (
    <div
      className="ti-layer"
      onKeyDown={(event) => event.stopPropagation()}
      ref={layer}
      data-spot={row ? "" : undefined}
      style={{ bottom: innerHeight - bottom }}
    >
      {active && (
        <div
          className="ti-catcher"
          onPointerMove={(event) => {
            if (sheet || row || event.pointerType === "touch") return;
            pointer.current = [event.clientX, event.clientY];
            show(reader.current!.at(...pointer.current));
          }}
          onPointerLeave={clearHover}
          onContextMenu={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!on) {
              back();
              return;
            }
            const hit = reader.current!.at(event.clientX, event.clientY);
            if (!hit) return;
            if (hit.choice) {
              clearHover();
              pick(hit.choice);
            } else {
              set({ on, row: null });
              show(hit);
            }
          }}
        />
      )}
      {on && !row && (
        <>
          {part && <Tag part={part} bottom={bottom} />}
          <button className="ti-bar" type="button" onClick={back}>
            Inspect · Choose a part of the app to see its color
            {!sheet && <small>Esc</small>}
          </button>
        </>
      )}
      {spot && <Spotlight spot={spot} sheet={sheet} back={back} leaving={!row} />}
    </div>
  );
}

/** Keep the editor and its one extra button in a single keyboard loop. */
function holdKeyboard(editor: HTMLElement, keysRef: InspectKeys, back: () => void) {
  const inside = (target: EventTarget | null) =>
    target instanceof Element &&
    (editor.contains(target) || target.closest(".ti-chip:not([inert]), .ti-bar"));
  let last: HTMLElement | null = null;
  const focusEditor = () => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && inside(at)) last = at;
    else if (!document.querySelector("dialog:modal")) {
      const fallback = editor.querySelector<HTMLButtonElement>(".tp-inspect");
      (last?.isConnected && inside(last) ? last : fallback)?.focus({ preventScroll: true });
    }
  };
  keysRef.current = (event) => {
    if (document.querySelector("dialog:modal")) return;
    const command = event.metaKey || event.ctrlKey;
    const outside = !inside(event.target);
    if (event.key === "Escape") {
      event.stopImmediatePropagation();
      event.preventDefault();
      back();
    } else if (event.key === "Tab" && !command && !event.altKey) {
      event.stopImmediatePropagation();
      event.preventDefault();
      // The instruction or count is the one extra stop, beside the editor in DOM order.
      const stops = [
        ...document.querySelectorAll<HTMLElement>(
          ".ti-chip, .ti-bar, .theme-panel :is(button, input, [tabindex])",
        ),
      ].filter(
        (el) =>
          el.tabIndex >= 0 &&
          !el.closest("[inert]") &&
          !el.matches(":disabled") &&
          el.checkVisibility({ visibilityProperty: true }),
      );
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next = at < 0 ? 0 : (at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next]?.focus();
    } else if (outside || command || event.altKey) {
      // Menu actions target window itself. Keep native shortcuts (including text editing)
      // with the host, but don't let a covered field type or a modified Enter submit.
      event.stopImmediatePropagation();
      if (
        (outside && !command && !event.altKey) ||
        event.key === "Enter" ||
        (command && ["f", "k"].includes(event.key.toLowerCase()))
      )
        event.preventDefault();
    }
  };
  // focus() can synchronously deliver focusin and a shortcut from a focus handler.
  window.addEventListener("focusin", focusEditor, true);
  focusEditor();
  return () => {
    keysRef.current = null;
    window.removeEventListener("focusin", focusEditor, true);
  };
}

function Tag({ part: { box, colors, note }, bottom }: { part: Part; bottom: number }) {
  const tag = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = tag.current!;
    const x = Math.min(box.x, innerWidth - node.offsetWidth - 8);
    const above = box.y - node.offsetHeight - 8;
    const y =
      above >= 8 ? above : Math.min(box.y + box.height + 8, bottom - node.offsetHeight - 64);
    node.style.left = Math.max(8, x) + "px";
    node.style.top = Math.max(8, y) + "px";
  });
  return (
    <>
      <div
        className="ti-hover"
        style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
      />
      <div className="ti-tag" ref={tag} role="status">
        {note ??
          colors.map((row) => (
            <span key={row.token} data-token={row.token}>
              <i style={{ backgroundColor: rowColor(row.token) }} />
              {row.name}
            </span>
          ))}
      </div>
    </>
  );
}

function Spotlight({
  spot: { row, boxes, bottom },
  sheet,
  back,
  leaving,
}: {
  spot: Spot;
  sheet: boolean;
  back: () => void;
  leaving: boolean;
}) {
  const id = useId();
  const color = rowColor(row.token);
  const rings = boxes.map(({ x, y, width, height }) => {
    const ground = width * height > (innerWidth * bottom) / 2;
    const pad = ground ? -3 : 3;
    return { x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad, ground };
  });
  return (
    <>
      <svg className="ti-shade" aria-hidden="true" width="100%" height="100%">
        <mask id={id}>
          <rect width="100%" height="100%" fill="white" />
          {rings.map(
            ({ ground, ...rect }, i) => !ground && <rect key={i} {...rect} rx="7" fill="black" />,
          )}
        </mask>
        <rect width="100%" height="100%" fill="var(--bg-scrim)" mask={`url(#${id})`} />
      </svg>
      {rings.map(({ x, y, width, height }, i) => (
        <div key={i} className="ti-ring" style={{ left: x, top: y, width, height, color }} />
      ))}
      <button
        className="ti-chip"
        type="button"
        inert={leaving}
        onClick={back}
        data-token={row.token}
      >
        <i style={{ backgroundColor: color }} />
        <span aria-live="polite">
          {row.name} · {boxes.length} {boxes.length === 1 ? "use" : "uses"}
        </span>
        {!sheet && <small>Esc</small>}
      </button>
    </>
  );
}
