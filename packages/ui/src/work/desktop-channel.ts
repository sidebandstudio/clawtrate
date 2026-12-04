// The gateway computer's stream as the RFB client sees it: a socket-shaped channel whose bytes
// travel over the bridge to the host's observer (`desktopRead`, `desktopWrite`), which holds the
// ticket and the gateway's socket. The renderer never dials the gateway.

import { fromBase64, toBase64, type ClawtrateBridge } from "@clawtrate/core";

/** Raw bytes in one bridge write: its base64 fits one bridge frame. */
const WRITE_BYTES = 32 * 1024;
const OPEN = 1;
const CLOSED = 3;

export class DesktopChannel {
  binaryType = "arraybuffer";
  protocol = "";
  readyState = OPEN;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private readonly bridge: ClawtrateBridge;
  private readonly n: number;

  constructor(bridge: ClawtrateBridge, n: number) {
    this.bridge = bridge;
    this.n = n;
    void this.pump();
  }

  private async pump(): Promise<void> {
    while (this.readyState === OPEN) {
      let read;
      try {
        read = await this.bridge.invoke({ type: "desktopRead", n: this.n });
      } catch {
        return this.close();
      }
      if (this.readyState !== OPEN) return;
      if (read === null) continue;
      if ("end" in read) return this.close();
      const bytes = fromBase64(read.data);
      if (bytes) this.onmessage?.({ data: bytes.slice().buffer });
    }
  }

  send(data: ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== OPEN) return;
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    for (let at = 0; at < bytes.length; at += WRITE_BYTES) {
      const chunk = toBase64(bytes.subarray(at, at + WRITE_BYTES));
      void this.bridge.send({ type: "desktopWrite", n: this.n, data: chunk }).catch(() => {});
    }
  }

  close(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code: 1000, reason: "", wasClean: true });
  }
}
