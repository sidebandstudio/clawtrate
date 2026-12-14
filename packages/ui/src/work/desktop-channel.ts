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
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private readonly bridge: ClawtrateBridge;
  private readonly n: number;
  private receiver: ((event: { data: ArrayBuffer }) => void) | null = null;
  /** What arrived before the client listened: its first bytes are the stream's start. */
  private held: ArrayBuffer[] = [];

  get onmessage() {
    return this.receiver;
  }
  set onmessage(receiver: ((event: { data: ArrayBuffer }) => void) | null) {
    this.receiver = receiver;
    // Given once the client has finished attaching, which it does after setting this.
    if (receiver && this.held.length > 0) setTimeout(() => this.flush(), 0);
  }

  private flush(): void {
    const receiver = this.receiver;
    if (!receiver || this.readyState !== OPEN) return;
    const held = this.held;
    this.held = [];
    for (const data of held) receiver({ data });
  }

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
      if (!bytes) continue;
      const data = bytes.slice().buffer;
      // In order: after anything still held for a client that has just attached.
      if (this.receiver && this.held.length === 0) this.receiver({ data });
      else this.held.push(data);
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
