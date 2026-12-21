// A reply can move a picture from the end of the turn into a message while
// the host is still reading it. Share that read, including its file chunks.
import { toBase64, type ClawtrateBridge } from "@clawtrate/core";
import { drawPieces, type pictureSource, type ReducedPicture } from "./reduced-picture.ts";
import { screenStamp, type ShownStamp } from "./stamp.ts";
import { collectBytes } from "./work/content.ts";

type Reading = { result: Promise<ReducedPicture>; readers: number };
const pending = new WeakMap<ClawtrateBridge, Map<string, Reading>>();

async function load(
  bridge: ClawtrateBridge,
  shown: ShownStamp,
  taskKey: string,
  artifactId: string,
  keptKey: string,
  wanted: () => boolean,
): Promise<ReducedPicture> {
  const stamp = await screenStamp(bridge, shown);
  const ask = (offset?: number) =>
    bridge.invoke({
      type: "readChatPicture",
      key: taskKey,
      artifactId,
      stamp,
      ...(offset === undefined ? {} : { offset }),
    });
  const read = await ask();
  if (read.status === "piece") return drawPieces(keptKey, read, ask, wanted);
  if (read.status === "failed") return read;
  const bytes = await collectBytes(bridge, read.transfer, read.bytes);
  if (!(bytes instanceof Uint8Array)) return bytes;
  return { status: "shown", url: `data:${read.mimeType};base64,${toBase64(bytes)}` };
}

export function readChatPicture(
  bridge: ClawtrateBridge,
  source: ReturnType<typeof pictureSource>,
  taskKey: string,
  artifactId: string,
) {
  const keptKey = source.key(taskKey, artifactId);
  // The stored copy of a reduced picture can outlive a connection. A
  // transfer belongs to the connection that requested it.
  const key = JSON.stringify([source.stamp.connectedAt, keptKey]);
  const reads = pending.get(bridge) ?? new Map<string, Reading>();
  let reading = reads.get(key);
  if (!reading) {
    const fresh: Reading = {
      readers: 0,
      result: load(
        bridge,
        source.stamp,
        taskKey,
        artifactId,
        keptKey,
        () => fresh.readers > 0,
      ).finally(() => reads.delete(key)),
    };
    reads.set(key, fresh);
    pending.set(bridge, reads);
    reading = fresh;
  }
  reading.readers++;
  return {
    result: reading.result,
    release() {
      reading.readers--;
    },
  };
}
