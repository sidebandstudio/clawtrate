import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useBridge } from "../bridge.tsx";
import { haptic } from "../haptics.ts";
import { ChevronIcon, CloseIcon, DownloadIcon } from "../icons.tsx";
import {
  canKeepLook,
  changedLook,
  exportWallpaper,
  IMAGE_FAILURE,
  interfaceNames,
  interfaceValue,
} from "./adjust.ts";
import { appearanceStore, SESSION_LINE } from "./store.ts";
import { useThemeEditor } from "./theme-choice.ts";
import {
  DEFAULT_LOOK,
  LAYOUT,
  LOOK,
  LOOK_FIELDS,
  type Layout,
  type Look,
} from "./theme-settings.ts";
import {
  changedLayout,
  DEFAULT_LAYOUT,
  FOCUS,
  focusNames,
  INTERFACE_CHOICES,
  layoutNames,
  layoutValue,
  SCENE_CHOICES,
  sceneDraft,
  framingOf,
} from "./layout.ts";
import { SceneFrame, SceneWeather, useScenePicture } from "./SceneFrame.tsx";
import { artStrength } from "./art-contrast.ts";
import { previewScene, renderWallpaper } from "./scene.ts";
import { previewWallpaper } from "./wallpaper.ts";
import "./adjust.css";

function LookRow({
  field,
  look,
  choose,
}: {
  field: keyof Look;
  look: Look;
  choose: (look: Look) => void;
}) {
  return (
    <div className="ap-adjust-row">
      <span>{interfaceNames[field]}</span>
      <div role="group" aria-label={interfaceNames[field]}>
        {LOOK[field].map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={look[field] === value}
            onClick={() => {
              choose({ ...look, [field]: value });
              haptic("align");
            }}
          >
            {interfaceValue(value)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A short list is a row of buttons; a longer one is a menu. */
function LayoutRow({
  field,
  layout,
  choose,
}: {
  field: keyof typeof LAYOUT;
  layout: Layout;
  choose: (layout: Layout) => void;
}) {
  const name = layoutNames[field];
  const values: readonly string[] = LAYOUT[field];
  const pick = (value: string) => {
    choose({ ...layout, [field]: value });
    haptic("align");
  };
  return (
    <div className="ap-adjust-row">
      <span>{name}</span>
      {values.length > 4 ? (
        <label className="ap-adjust-select">
          <select aria-label={name} value={layout[field]} onChange={(e) => pick(e.target.value)}>
            {values.map((value) => (
              <option key={value} value={value}>
                {layoutValue(field, value)}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </label>
      ) : (
        <div role="group" aria-label={name}>
          {values.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={layout[field] === value}
              onClick={() => pick(value)}
            >
              {layoutValue(field, value)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AdjustTheme({ close }: { close: (line?: string) => void }) {
  const store = appearanceStore();
  const bridge = useBridge();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const sample = useRef<HTMLCanvasElement>(null);
  const [{ theme, mode, revision }] = useState(() => {
    const revision = store.themeRevision();
    return { theme: store.shownTheme(), mode: store.shownMode(), revision };
  });
  const original = theme.look ?? DEFAULT_LOOK;
  const [look, setLook] = useState(original);
  // A theme with no layout starts from what it shows on this side: a gallery theme's own light or
  // weather, so a framing chosen here keeps it. Untouched, nothing of it is saved.
  const [framing] = useState(() => theme.layout ?? { ...DEFAULT_LAYOUT, ...theme.alive?.[mode] });
  const [layout, setLayout] = useState(framing);
  const [scene, setScene] = useState(!!theme.layout);
  const scroller = useRef<HTMLDivElement>(null);
  const reframed = changedLayout(framing, layout);
  // A theme gains a layout only when a scene choice changes, and not for Atmosphere and Light
  // changed alone on a side where its own already moves: that changes or stops its own there and
  // keeps its whole picture. Kept between renders, so the chat is painted only when a choice changes.
  const { layout: presentation, own } = useMemo(
    () => sceneDraft(framing, layout, !!theme.layout),
    [framing, layout, theme.layout],
  );
  const dirty = changedLook(original, look) || reframed;
  const editor = useThemeEditor(theme.name, () => dirty, close);
  const [canKeep, setCanKeep] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(false);
  const [picture, setPicture] = useState<
    ReturnType<typeof renderWallpaper> | Awaited<ReturnType<typeof previewWallpaper>>
  >();
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    setCanKeep(canKeepLook());
    return () => {
      store.previewLook(null);
      node.close();
    };
  }, [store]);
  useLayoutEffect(
    () => store.previewLook(look, revision, presentation, own),
    [look, presentation, revision, own, store],
  );
  useEffect(() => {
    let active = true;
    async function prepare() {
      try {
        const result = theme.wallpaper
          ? await previewWallpaper(theme.wallpaper, theme)
          : renderWallpaper(theme, mode);
        if (!active) return;
        if ("canvas" in result && sample.current) {
          const canvas = sample.current;
          const context = canvas.getContext("2d");
          if (!context) throw Error();
          canvas.width = result.canvas.width;
          canvas.height = result.canvas.height;
          context.drawImage(result.canvas, 0, 0);
        }
        setPicture(result);
      } catch {
        if (active) setPicture({ line: IMAGE_FAILURE });
      }
    }
    void prepare();
    return () => {
      active = false;
    };
  }, [theme, mode]);
  useEffect(() => {
    if (!exporting) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setProgress(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [exporting]);
  const image = picture && "canvas" in picture ? picture : null;
  // Settings covers the chat. Show the chosen light or weather in the sample too, over the
  // whole canvas when the side has no layout. None on both rows leaves only the canvas.
  const alive = !presentation && (own === undefined ? scene && theme.alive?.[mode] : own);
  const framePicture = useScenePicture(presentation ? image?.canvas : undefined);
  // Cropping repositions the same picture. Contrast depends on its
  // framing and strength, and stays the same as the focal point moves.
  const frame = framingOf(presentation);
  const check = useMemo(() => {
    if (!image) return;
    if ("bound" in image) return previewScene(image, theme, mode, look, frame);
    try {
      const step = image.contrast(look, frame);
      return {
        step,
        line: undefined,
        solid: step === "opaque" || look.finish === "solid",
        tint: 0,
      };
    } catch (error) {
      return { line: error instanceof Error ? error.message : IMAGE_FAILURE };
    }
  }, [image, theme, mode, look, frame]);
  const style = theme.wallpaper
    ? { "--picture-strength": artStrength(look, check?.step ?? "opaque") }
    : { "--scene-tint": (check?.tint ?? 1) * 100 + "%" };
  const download = async () => {
    setError("");
    setExporting(true);
    const problem = await exportWallpaper(bridge, theme.name, image?.canvas);
    setProgress(false);
    setExporting(false);
    if (problem) setError(problem);
  };
  function save() {
    if (!dirty) return close();
    if (!check?.step) return;
    const result = store.adjustTheme(
      look,
      revision,
      theme.wallpaper ? check.step : undefined,
      presentation,
      own,
      mode,
    );
    if ("refused" in result) return setError(result.refused);
    haptic("confirm");
    close(result.kept ? undefined : SESSION_LINE);
  }
  const problem = error || check?.line || (picture && !image ? IMAGE_FAILURE : "");
  const chooseLook = (next: Look) => {
    editor.clear();
    setLook(next);
    setError("");
  };
  const chooseLayout = (next: Layout) => {
    editor.clear();
    setLayout(next);
    setError("");
  };
  const showTab = (next: boolean) => {
    setScene(next);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  return createPortal(
    <dialog
      className="ap-adjust"
      aria-labelledby={title}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < left ||
          event.clientX > right ||
          event.clientY < top ||
          event.clientY > bottom
        )
          close();
      }}
    >
      <header>
        <h3 id={title}>Adjust theme</h3>
        <button type="button" aria-label="Close without saving" onClick={() => close()}>
          <CloseIcon />
        </button>
      </header>
      <div className="ap-adjust-tabs" role="group" aria-label="Adjust">
        <button type="button" aria-pressed={scene} onClick={() => showTab(true)}>
          Scene
        </button>
        <button type="button" aria-pressed={!scene} onClick={() => showTab(false)}>
          Interface
        </button>
      </div>
      <div className="ap-adjust-scroll" ref={scroller}>
        <div
          className="ap-sample"
          role="img"
          aria-label="Conversation preview"
          data-solid={check?.solid || undefined}
          data-stage={presentation ? "" : undefined}
          data-alive={alive ? "" : undefined}
        >
          <div
            className={theme.wallpaper ? "conversation-wallpaper" : "chat-landscape"}
            aria-hidden="true"
            data-contrast={check?.step}
            style={style as CSSProperties}
          >
            <canvas width="900" height="600" ref={sample} />
            {presentation ? (
              <SceneFrame picture={framePicture} layout={presentation} />
            ) : alive && image ? (
              <SceneWeather />
            ) : null}
          </div>
          {presentation ? (
            <strong>Morning notes</strong>
          ) : (
            <div className="ap-sample-bot">
              <i />
              Marlow
            </div>
          )}
          <div className="ap-sample-reply">Ready for a first draft?</div>
          <div className="ap-sample-sent">Let’s see it.</div>
          <div className="ap-sample-box">
            Message Marlow<span>↑</span>
          </div>
        </div>
        <div className="ap-adjust-options" key={String(scene)}>
          {scene ? (
            <>
              {SCENE_CHOICES.map((field) => (
                <LayoutRow key={field} field={field} layout={layout} choose={chooseLayout} />
              ))}
              <LookRow field="depth" look={look} choose={chooseLook} />
              <details className="ap-adjust-crop">
                <summary>Fine-tune the crop</summary>
                {FOCUS.map((key, i) =>
                  layout.frame === "full" && i < 2 ? null : (
                    <label key={key}>
                      {focusNames[key]}
                      <input
                        type="range"
                        aria-label={focusNames[key]}
                        aria-valuetext={layout[key] + "%"}
                        min="0"
                        max="100"
                        value={layout[key]}
                        onChange={(e) => chooseLayout({ ...layout, [key]: Number(e.target.value) })}
                      />
                      <output aria-hidden="true">{layout[key]}%</output>
                    </label>
                  ),
                )}
                <button
                  type="button"
                  onClick={() =>
                    chooseLayout({
                      ...layout,
                      leftFocus: framing.leftFocus,
                      rightFocus: framing.rightFocus,
                      heightFocus: framing.heightFocus,
                    })
                  }
                >
                  Reset crop
                </button>
              </details>
            </>
          ) : (
            <>
              {LOOK_FIELDS.filter((field) => field !== "depth").map((field) => (
                <LookRow key={field} field={field} look={look} choose={chooseLook} />
              ))}
              {presentation &&
                INTERFACE_CHOICES.map((field) => (
                  <LayoutRow key={field} field={field} layout={layout} choose={chooseLayout} />
                ))}
            </>
          )}
        </div>
      </div>
      {editor.message && (
        <p className="ap-dim" role="status">
          {editor.message}
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      <footer>
        <button
          type="button"
          aria-label="Export wallpaper as PNG"
          title="Export wallpaper as PNG"
          disabled={exporting || !image}
          aria-busy={exporting}
          onClick={() => void download()}
        >
          <DownloadIcon />
          <span>{progress ? "Exporting…" : "Wallpaper"}</span>
        </button>
        <button type="button" onClick={() => close()}>
          Cancel
        </button>
        <button
          type="button"
          className="ap-adjust-save"
          disabled={dirty && !check?.step}
          onClick={save}
        >
          {!dirty ? "Done" : !canKeep ? "Apply" : theme.saved ? "Save" : "Save copy"}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
