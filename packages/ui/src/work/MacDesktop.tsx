import { useEffect, useRef, type KeyboardEvent } from "react";
import type { MacInput } from "@clawtrate/core";

type Point = { x: number; y: number };
type Press = Point & {
  id: number;
  button: number;
  startX: number;
  startY: number;
  frameId: string;
  until: number;
};

// The picture is contained in the available space. A press on either black bar does nothing.
function point(image: HTMLImageElement, x: number, y: number): Point | undefined {
  const box = image.getBoundingClientRect();
  if (!image.complete || !image.naturalWidth || !image.naturalHeight || !box.width || !box.height)
    return;
  const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const u = (x - box.left - (box.width - width) / 2) / width;
  const v = (y - box.top - (box.height - height) / 2) / height;
  if (u >= 0 && u < 1 && v >= 0 && v < 1) return { x: u, y: v };
}

function keyboard(event: KeyboardEvent): MacInput | undefined {
  const { key, metaKey, ctrlKey, altKey, shiftKey } = event;
  // Leave tab traversal and the dialog's escape key on this device.
  if (key === "Escape" || key === "Tab" || event.nativeEvent.isComposing) return;
  if (!metaKey && !ctrlKey && !altKey && [...key].length === 1)
    return { action: "type", text: key };
  const name = key === " " ? "space" : key.replace(/^Arrow/, "").toLowerCase();
  if (
    !/^(?:[a-z]|f(?:[1-9]|1[0-2])|enter|space|backspace|delete|home|end|pageup|pagedown|up|down|left|right)$/.test(
      name,
    )
  )
    return;
  const parts = [metaKey && "cmd", ctrlKey && "ctrl", altKey && "alt", shiftKey && "shift", name];
  return { action: "key", keys: parts.filter(Boolean).join("+") };
}

/** Render just the current picture. Only this focused surface can send keys to the other Mac. */
export function MacDesktop({
  jpeg,
  frameId,
  until,
  send,
  missedKey,
}: {
  jpeg: string;
  frameId: string | undefined;
  until: number;
  send: (id: string, input: MacInput) => void;
  missedKey: () => void;
}) {
  const desktop = useRef<HTMLImageElement>(null);
  const press = useRef<Press | undefined>(undefined);
  const held = useRef(new Map<string, string>());
  const active = !!frameId;
  useEffect(() => {
    if (active) desktop.current?.focus({ preventScroll: true });
    else {
      press.current = undefined;
      held.current.clear();
    }
  }, [active]);
  const dispatch = (input: MacInput, start?: Press) => {
    const image = desktop.current;
    if (
      frameId &&
      performance.now() < (start?.until ?? until) &&
      image?.complete &&
      image.naturalWidth &&
      image.currentSrc === image.src &&
      !document.hidden
    )
      send(start?.frameId ?? frameId, input);
    else if (input.action === "type" || input.action === "key") missedKey();
  };
  return (
    <img
      ref={desktop}
      alt="Mac desktop"
      draggable={false}
      src={`data:image/jpeg;base64,${jpeg}`}
      tabIndex={active ? 0 : undefined}
      data-computer-keys={active ? "" : undefined}
      onPointerDown={(event) => {
        if (
          !frameId ||
          performance.now() >= until ||
          !event.isPrimary ||
          (event.button !== 0 && event.button !== 2)
        )
          return;
        const image = event.currentTarget;
        const start = point(image, event.clientX, event.clientY);
        if (!start) return;
        event.preventDefault();
        image.focus({ preventScroll: true });
        image.setPointerCapture(event.pointerId);
        press.current = {
          ...start,
          frameId,
          until,
          id: event.pointerId,
          button: event.button,
          startX: event.clientX,
          startY: event.clientY,
        };
      }}
      onLostPointerCapture={() => {
        press.current = undefined;
      }}
      onPointerUp={(event) => {
        const start = press.current;
        if (!start || start.id !== event.pointerId) return;
        press.current = undefined;
        const end = point(event.currentTarget, event.clientX, event.clientY);
        if (!end) return;
        if (start.button === 2) dispatch({ action: "right_click", ...end }, start);
        else if (Math.hypot(event.clientX - start.startX, event.clientY - start.startY) > 4)
          dispatch({ action: "drag", x: start.x, y: start.y, to_x: end.x, to_y: end.y }, start);
        // The first press has already sent its click. Each physical release contributes one.
        else dispatch({ action: "click", ...end }, start);
      }}
      onContextMenu={(event) => {
        if (active) event.preventDefault();
      }}
      onWheel={(event) => {
        if (!active || event.ctrlKey) return;
        const at = point(event.currentTarget, event.clientX, event.clientY);
        if (!at) return;
        const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
        const delta = vertical ? event.deltaY : event.deltaX;
        if (!delta) return;
        const direction = vertical ? (delta > 0 ? "down" : "up") : delta > 0 ? "right" : "left";
        const amount = Math.min(20, Math.ceil(Math.abs(delta) / (event.deltaMode === 0 ? 36 : 1)));
        dispatch({ action: "scroll", ...at, direction, amount });
      }}
      onBlur={() => held.current.clear()}
      onKeyUp={(event) => held.current.delete(event.code || event.key)}
      onKeyDown={(event) => {
        if (!active) return;
        const code = event.code || event.key;
        if (!event.repeat) held.current.delete(code);
        const input = keyboard(event);
        if (!input) return;
        event.preventDefault();
        event.stopPropagation();
        // Only repeat a plain arrow or deletion key that went down on this picture.
        if (event.repeat) {
          if (input.action !== "key" || held.current.get(code) !== input.keys) return;
        } else if (
          input.action === "key" &&
          /^(left|right|up|down|backspace|delete)$/.test(input.keys)
        )
          held.current.set(code, input.keys);
        dispatch(input);
      }}
    />
  );
}
