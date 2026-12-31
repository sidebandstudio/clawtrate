// The ImageIO check charges animated pictures for their whole canvas on every frame.
// Rows may fetch metadata serially. Only grant a measured picture its native Image if it fits.
export const DISPLAY_PIXELS = 16_777_216;
const DISPLAY_COUNT = 6;

export type CheckedPicture = { uri: string; pixels: number };

export function createInlinePictures() {
  type Row = { pixels: number; granted: boolean; change: (() => void) | null };
  const rows: Row[] = [];
  const recent = new Map<string, CheckedPicture>();
  // A picture that failed stays failed when its row unmounts offscreen, until Try again.
  const failed = new Map<string, string>();
  // The files of pictures too large to draw, or that aren't one: trying again changes nothing.
  const undrawn = new Set<string>();
  const queue = new Set<() => Promise<void>>();
  let reading = false;

  function allocate() {
    let pixels = DISPLAY_PIXELS;
    let count = DISPLAY_COUNT;
    for (const row of rows) {
      const granted = count > 0 && pixels > 0 && row.pixels <= pixels;
      if (granted) {
        pixels -= row.pixels;
        count--;
      }
      if (granted !== row.granted) {
        row.granted = granted;
        row.change?.();
      }
    }
  }

  async function drain() {
    if (reading) return;
    reading = true;
    try {
      for (const job of queue) {
        queue.delete(job);
        await job();
      }
    } finally {
      reading = false;
    }
  }

  return {
    slot() {
      const row: Row = { pixels: 0, granted: false, change: null };
      return {
        granted: () => row.granted,
        subscribe(change: () => void) {
          row.change = change;
          rows.push(row);
          allocate();
          return () => {
            rows.splice(rows.indexOf(row), 1);
            row.granted = false;
            row.change = null;
            allocate();
          };
        },
        measure(pixels: number) {
          if (row.pixels !== pixels) {
            row.pixels = pixels;
            allocate();
          }
          return row.granted;
        },
        show() {
          const index = rows.indexOf(row);
          if (index > 0) {
            rows.splice(index, 1);
            rows.unshift(row);
            allocate();
          }
        },
      };
    },
    // Hold the transfer slot through settlement, including a read whose row has gone away.
    enqueue(job: () => Promise<void>) {
      queue.add(job);
      void drain();
      return () => {
        queue.delete(job);
      };
    },
    get(key: string) {
      const found = recent.get(key);
      if (found) {
        recent.delete(key);
        recent.set(key, found);
      }
      return found;
    },
    put(key: string, picture: CheckedPicture) {
      recent.delete(key);
      recent.set(key, picture);
      // Two checked originals, each at most 5 MiB before base64 encoding.
      if (recent.size > 2) recent.delete(recent.keys().next().value!);
    },
    forget: (key: string) => {
      recent.delete(key);
    },
    failed,
    undrawn,
    clear: () => {
      recent.clear();
      failed.clear();
      undrawn.clear();
    },
  };
}

export type PictureSlot = ReturnType<ReturnType<typeof createInlinePictures>["slot"]>;
