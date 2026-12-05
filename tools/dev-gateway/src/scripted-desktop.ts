// A scripted desktop for development and tests only: the server side of an RFB 3.8 session with
// a generated picture that changes, and a record of the keys and pointer events it received. It
// never ships in the app. This file has no Node APIs, so the fixture mode serves the same picture
// in the browser; `scripted-desktop-server.ts` puts it behind a loopback TCP port with an Apple
// account sign-in, as a Mac's Screen Sharing does, for a development gateway's Host Desktop.

export const SCREEN_WIDTH = 640;
/** The development computer's own account: what its sign-in form takes. Invented, never a person's. */
export const DESKTOP_ACCOUNT = {
  username: "scripted",
  password: ["scripted", "desktop"].join("-"),
};
/** The file in an instance's run folder the scripted desktop appends received input to. */
export const DESKTOP_RECORD_FILE = "desktop-input.jsonl";
export const SCREEN_HEIGHT = 400;
const VERSION = "RFB 003.008\n";

export type DesktopInput =
  | { kind: "key"; down: boolean; keysym: number }
  | { kind: "pointer"; buttons: number; x: number; y: number };

/** The picture at `tick`, as RGB: windows on a dark desk, a bar that moves, and the tick in blocks. */
export function drawScreen(tick: number): Uint8Array {
  const w = SCREEN_WIDTH;
  const h = SCREEN_HEIGHT;
  const rgb = new Uint8Array(w * h * 3);
  const fill = (x0: number, y0: number, x1: number, y1: number, [r, g, b]: number[]) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
        const i = (y * w + x) * 3;
        rgb[i] = r!;
        rgb[i + 1] = g!;
        rgb[i + 2] = b!;
      }
  };
  for (let y = 0; y < h; y++) {
    const shade = Math.round(18 + (y / h) * 22);
    fill(0, y, w, y + 1, [shade, shade + 4, shade + 14]);
  }
  // A menu bar, two windows with their title bars and lines of text.
  fill(0, 0, w, 14, [36, 38, 44]);
  for (const [x, y, ww, hh] of [
    [48, 52, 300, 210],
    [292, 128, 300, 220],
  ] as const) {
    fill(x, y, x + ww, y + hh, [44, 47, 54]);
    fill(x, y, x + ww, y + 18, [58, 62, 70]);
    for (let line = 0; line < 8; line++)
      fill(
        x + 16,
        y + 34 + line * 18,
        x + 16 + ((line * 53) % 180) + 60,
        y + 42 + line * 18,
        [92, 98, 108],
      );
  }
  // The bar moves with each tick, so a changing picture is seen as one.
  const at = (tick * 37) % (w - 120);
  fill(at, h - 40, at + 120, h - 28, [62, 230, 193]);
  // The tick in eight blocks.
  for (let bit = 0; bit < 8; bit++)
    fill(
      w - 20 - bit * 14,
      3,
      w - 10 - bit * 14,
      11,
      (tick >> bit) & 1 ? [62, 230, 193] : [70, 74, 82],
    );
  return rgb;
}

type PixelFormat = {
  bytes: number;
  bigEndian: boolean;
  max: [number, number, number];
  shift: [number, number, number];
};
const DEFAULT_FORMAT: PixelFormat = {
  bytes: 4,
  bigEndian: false,
  max: [255, 255, 255],
  shift: [16, 8, 0],
};

function encode(rgb: Uint8Array, format: PixelFormat): Uint8Array {
  const pixels = rgb.length / 3;
  const out = new Uint8Array(pixels * format.bytes);
  for (let p = 0; p < pixels; p++) {
    let value = 0;
    for (let c = 0; c < 3; c++)
      value |= Math.round((rgb[p * 3 + c]! * format.max[c]!) / 255) << format.shift[c]!;
    for (let b = 0; b < format.bytes; b++) {
      const byte = (value >>> (8 * b)) & 0xff;
      out[p * format.bytes + (format.bigEndian ? format.bytes - 1 - b : b)] = byte;
    }
  }
  return out;
}

/**
 * A ZRLE rectangle's data: its length, then its tiles (64 by 64, each raw: subencoding 0 and
 * 3-byte pixels) in one zlib stream across the session, written as stored deflate blocks, so no
 * compressor is needed here or in the browser.
 */
function zrleRect(rgb: Uint8Array, format: PixelFormat, first: boolean): Uint8Array {
  const tiles: number[] = [];
  for (let ty = 0; ty < SCREEN_HEIGHT; ty += 64)
    for (let tx = 0; tx < SCREEN_WIDTH; tx += 64) {
      tiles.push(0);
      for (let y = ty; y < Math.min(ty + 64, SCREEN_HEIGHT); y++)
        for (let x = tx; x < Math.min(tx + 64, SCREEN_WIDTH); x++) {
          const p = (y * SCREEN_WIDTH + x) * 3;
          let value = 0;
          for (let c = 0; c < 3; c++)
            value |= Math.round((rgb[p + c]! * format.max[c]!) / 255) << format.shift[c]!;
          tiles.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff);
        }
    }
  const zlib: number[] = first ? [0x78, 0x01] : [];
  for (let at = 0; at < tiles.length; at += 65535) {
    const length = Math.min(65535, tiles.length - at);
    zlib.push(0, length & 0xff, length >> 8, ~length & 0xff, (~length >> 8) & 0xff);
    for (let i = at; i < at + length; i++) zlib.push(tiles[i]!);
  }
  return Uint8Array.from([...u32(zlib.length), ...zlib]);
}

const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];

export type DesktopSession = {
  /** Bytes from the viewer. */
  receive(bytes: Uint8Array): void;
  /** The picture changed: a viewer waiting for an update gets one. */
  changed(tick: number): void;
};

/**
 * One viewer's session. `start`: "version" begins with the version and a sign-in-free security
 * offer (what a gateway gives a viewer once it has signed in on the computer itself);
 * "clientInit" begins after a sign-in done elsewhere (`scripted-desktop-server.ts`).
 */
export function desktopSession(options: {
  send(bytes: Uint8Array): void;
  onInput?(input: DesktopInput): void;
  start: "version" | "clientInit";
  tick?: number;
  /**
   * From "version": a VNC password sign-in, with this challenge and this check of its answer;
   * a wrong answer is refused and `close` ends the connection. Without it, no sign-in.
   */
  password?: { challenge: Uint8Array; check(answer: Uint8Array): boolean; close(): void };
}): DesktopSession {
  let phase: "version" | "security" | "answer" | "closed" | "clientInit" | "messages" =
    options.start;
  let queue = new Uint8Array(0);
  let format = DEFAULT_FORMAT;
  let tick = options.tick ?? 0;
  let sentTick = -1;
  let waiting = false;
  const send = (bytes: number[] | Uint8Array) =>
    options.send(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  /** ZRLE, as real servers send when the viewer offers it; its zlib stream has begun. */
  let zrle = false;
  let zlibStarted = false;
  const update = () => {
    waiting = false;
    sentTick = tick;
    const rgb = drawScreen(tick);
    const compact =
      zrle && format.bytes === 4 && !format.bigEndian && format.max.every((m) => m <= 255);
    const body = compact ? zrleRect(rgb, format, !zlibStarted) : encode(rgb, format);
    if (compact) zlibStarted = true;
    const header = [0, 0, ...u16(1), ...u16(0), ...u16(0)];
    header.push(...u16(SCREEN_WIDTH), ...u16(SCREEN_HEIGHT), ...u32(compact ? 16 : 0));
    const out = new Uint8Array(header.length + body.length);
    out.set(header);
    out.set(body, header.length);
    send(out);
  };
  if (phase === "version") send([...VERSION].map((c) => c.charCodeAt(0)));

  const need = (n: number) => (queue.length >= n ? queue.subarray(0, n) : null);
  const drop = (n: number) => {
    queue = queue.subarray(n);
  };
  const step = (): boolean => {
    if (phase === "version") {
      if (!need(12)) return false;
      drop(12);
      send(options.password ? [1, 2] : [1, 1]);
      phase = "security";
      return true;
    }
    if (phase === "security") {
      if (!need(1)) return false;
      drop(1);
      if (options.password) {
        send(options.password.challenge);
        phase = "answer";
      } else {
        send(u32(0));
        phase = "clientInit";
      }
      return true;
    }
    if (phase === "answer") {
      const answer = need(16);
      if (!answer) return false;
      drop(16);
      if (options.password!.check(answer.slice())) {
        send(u32(0));
        phase = "clientInit";
        return true;
      }
      const reason = [..."Authentication failed"].map((c) => c.charCodeAt(0));
      send([...u32(1), ...u32(reason.length), ...reason]);
      phase = "closed";
      options.password!.close();
      return false;
    }
    if (phase === "closed") return false;
    if (phase === "clientInit") {
      if (!need(1)) return false;
      drop(1);
      const name = [..."Scripted desktop"].map((c) => c.charCodeAt(0));
      send([
        ...u16(SCREEN_WIDTH),
        ...u16(SCREEN_HEIGHT),
        ...[32, 24, 0, 1, ...u16(255), ...u16(255), ...u16(255), 16, 8, 0, 0, 0, 0],
        ...u32(name.length),
        ...name,
      ]);
      phase = "messages";
      return true;
    }
    const type = queue[0];
    if (type === undefined) return false;
    const view = new DataView(queue.buffer, queue.byteOffset, queue.byteLength);
    switch (type) {
      case 0: {
        if (!need(20)) return false;
        format = {
          bytes: queue[4]! / 8,
          bigEndian: queue[6] !== 0,
          max: [view.getUint16(8), view.getUint16(10), view.getUint16(12)],
          shift: [queue[14]!, queue[15]!, queue[16]!],
        };
        drop(20);
        return true;
      }
      case 2: {
        if (!need(4)) return false;
        const length = 4 + view.getUint16(2) * 4;
        if (!need(length)) return false;
        for (let at = 4; at < length; at += 4) if (view.getInt32(at) === 16) zrle = true;
        drop(length);
        return true;
      }
      case 3: {
        if (!need(10)) return false;
        const incremental = queue[1] !== 0;
        drop(10);
        if (!incremental || sentTick !== tick) update();
        else waiting = true;
        return true;
      }
      case 4: {
        if (!need(8)) return false;
        options.onInput?.({ kind: "key", down: queue[1] !== 0, keysym: view.getUint32(4) });
        drop(8);
        return true;
      }
      case 5: {
        if (!need(6)) return false;
        options.onInput?.({
          kind: "pointer",
          buttons: queue[1]!,
          x: view.getUint16(2),
          y: view.getUint16(4),
        });
        drop(6);
        return true;
      }
      case 6: {
        if (!need(8)) return false;
        const length = 8 + Math.abs(view.getInt32(4));
        if (!need(length)) return false;
        drop(length);
        return true;
      }
      default:
        // A message this server doesn't know: nothing after it can be read.
        queue = new Uint8Array(0);
        return false;
    }
  };
  return {
    receive(bytes) {
      const next = new Uint8Array(queue.length + bytes.length);
      next.set(queue);
      next.set(bytes, queue.length);
      queue = next;
      while (step());
    },
    changed(next) {
      tick = next;
      if (waiting && phase === "messages") update();
    },
  };
}
