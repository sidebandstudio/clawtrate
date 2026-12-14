// WKWebView runs only this bundled page. React Native owns the gateway socket.
/* global window, document, innerWidth, innerHeight */
import RFB from "@novnc/novnc";

const stage = document.querySelector("#stage");
const gestures = document.querySelector("#gestures");
const post = (message) => window.ReactNativeWebView.postMessage(JSON.stringify(message));
let channel;
let rfb;
let zoom = 1;
let x = 0;
let y = 0;
const touches = new Map();

function position() {
  const canvas = stage.querySelector("canvas");
  const maxX = Math.max(0, ((canvas?.clientWidth ?? 0) * zoom - innerWidth) / 2);
  const maxY = Math.max(0, ((canvas?.clientHeight ?? 0) * zoom - innerHeight) / 2);
  x = Math.max(-maxX, Math.min(maxX, x));
  y = Math.max(-maxY, Math.min(maxY, y));
  stage.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
}

function resetPosition() {
  zoom = 1;
  x = 0;
  y = 0;
  touches.clear();
  position();
}

function touchPosition() {
  const [a, b] = touches.values();
  if (!b) return a;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(b.x - a.x, b.y - a.y) };
}

gestures.addEventListener("pointerdown", (event) => {
  if (touches.size >= 2) return;
  gestures.setPointerCapture(event.pointerId);
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
});

gestures.addEventListener("pointermove", (event) => {
  if (!touches.has(event.pointerId)) return;
  const before = touchPosition();
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const after = touchPosition();
  const next = before.span ? Math.max(1, Math.min(8, (zoom * after.span) / before.span)) : zoom;
  const ratio = next / zoom;
  const fromX = before.x - innerWidth / 2;
  const fromY = before.y - innerHeight / 2;
  x = after.x - before.x + fromX - (fromX - x) * ratio;
  y = after.y - before.y + fromY - (fromY - y) * ratio;
  zoom = next;
  position();
});

gestures.addEventListener("lostpointercapture", (event) => touches.delete(event.pointerId));

class ViewerChannel {
  binaryType = "arraybuffer";
  protocol = "";
  readyState = WebSocket.OPEN;
  onmessage = null;
  onopen = null;
  onerror = null;
  onclose = null;

  constructor(n) {
    this.n = n;
  }

  send(bytes) {
    if (this.readyState !== WebSocket.OPEN) return;
    for (let at = 0; at < bytes.length; at += 32768) {
      const data = btoa(String.fromCharCode(...bytes.subarray(at, at + 32768)));
      post({ type: "write", n: this.n, data });
    }
  }

  close() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.onclose?.({ code: 1000, reason: "", wasClean: true });
  }

  receive(data) {
    if (this.readyState !== WebSocket.OPEN) return;
    this.onmessage?.({ data: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)).buffer });
    if (this.readyState === WebSocket.OPEN) post({ type: "read", n: this.n });
  }
}

window.desktop = {
  start(n) {
    rfb?.disconnect();
    const socket = new ViewerChannel(n);
    channel = socket;
    const viewer = new RFB(stage, socket, { shared: true });
    rfb = viewer;
    viewer.viewOnly = true;
    viewer.focusOnClick = false;
    viewer.scaleViewport = true;
    viewer.background = "transparent";
    viewer.addEventListener("credentialsrequired", () => viewer.disconnect());
    viewer.addEventListener("disconnect", () => post({ type: "ended", n }));
    // noVNC 1.7 has a handshake event and no frame event. Wait for its first completed
    // framebuffer update to paint before the phone calls the picture live.
    const update = viewer._framebufferUpdate.bind(viewer);
    viewer._framebufferUpdate = () => {
      const done = update();
      if (done) {
        viewer._framebufferUpdate = update;
        void viewer._display.flush().then(() => post({ type: "frame", n }));
      }
      return done;
    };
    post({ type: "read", n });
  },
  receive(n, data) {
    if (channel?.n !== n) return;
    if (data === null) post({ type: "read", n });
    else channel.receive(data);
  },
  mode(watching, control) {
    if (rfb) rfb.viewOnly = !control;
    gestures.hidden = !watching;
    if (!watching) resetPosition();
  },
  key(keysym) {
    if (rfb && !rfb.viewOnly) rfb.sendKey(keysym);
  },
};
post({ type: "ready" });
