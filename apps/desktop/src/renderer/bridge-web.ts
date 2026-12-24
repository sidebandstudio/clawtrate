import {
  BRIDGE_PATCHES_PARAM,
  createRemoteBridge,
  scriptedCallSpeech,
  scriptedVoice,
  type AttachmentInfo,
  type ClawtrateBridge,
  type WebSocketLike,
} from "@clawtrate/core";
import { desktopServices } from "../preload/speech-services.ts";

/**
 * Bridge over a WebSocket to the web preview host. The host keeps the gateway
 * connection and the device key; the browser only sees state and sends commands.
 */
export async function createWebBridge(): Promise<ClawtrateBridge> {
  const bridge = await remoteBridge();
  return import.meta.env.MODE === "engine-test"
    ? withSpeechHost(withAskedSettings(withScriptedCall(bridge)))
    : bridge;
}

/** An end-to-end check asks this page's own settings through a global, as the desktop's main does. */
function withAskedSettings(bridge: ClawtrateBridge): ClawtrateBridge {
  const page = globalThis as { clawtrateAppSetting?: unknown };
  bridge.onAppSetting = (answer) => {
    page.clawtrateAppSetting = answer;
    return () => delete page.clawtrateAppSetting;
  };
  return bridge;
}

/**
 * The page's side of the speech services, as the desktop's preload has it, on a page whose
 * end-to-end check runs the main process's side (`clawtrateSpeechHost`). Nothing here listens.
 */
function withSpeechHost(bridge: ClawtrateBridge): ClawtrateBridge {
  const page = globalThis as {
    clawtrateSpeechHost?: (...args: unknown[]) => Promise<unknown>;
    clawtrateSpeechSaid?: (now: unknown) => void;
  };
  const host = page.clawtrateSpeechHost;
  if (!host) return bridge;
  const ipc = {
    invoke: (_channel: string, ...args: unknown[]) => host(...args),
    on: (_channel: string, heard: (event: null, now: unknown) => void) =>
      (page.clawtrateSpeechSaid = (now) => heard(null, now)),
  } as unknown as Parameters<typeof desktopServices>[0];
  bridge.speech = {
    ...scriptedCallSpeech({}),
    choice: { on: () => false, set: () => {}, subscribe: () => () => {} },
    services: desktopServices(ipc, () => true),
  };
  return bridge;
}

/**
 * The web preview has no listening or voice of its own. A page an end-to-end check opens with
 * `clawtrateScriptedCall` set to "on" before it loads gets the scripted ones from the core, which
 * never use a microphone, a recognizer or a voice, and the check drives them through the same
 * global. Set to "refused", the listener is refused the microphone each time it is asked. Any
 * other page is left as it is.
 */
function withScriptedCall(bridge: ClawtrateBridge): ClawtrateBridge {
  const page = globalThis as { clawtrateScriptedCall?: unknown };
  const scene = page.clawtrateScriptedCall;
  if (scene !== "on" && scene !== "refused") return bridge;
  const speech = scriptedCallSpeech(scene === "refused" ? { refuse: "microphone" } : {});
  const voice = scriptedVoice();
  page.clawtrateScriptedCall = { speech, voice };
  bridge.speech = bridge.callSpeech = speech;
  bridge.voice = voice;
  return bridge;
}

function remoteBridge(): Promise<ClawtrateBridge> {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  // This viewer applies patches; the host sends them only to a socket that asks.
  const url = `${scheme}//${location.host}/bridge?${BRIDGE_PATCHES_PARAM}=1`;
  return createRemoteBridge({
    // The browser socket has every member the bridge uses; its handler types are only narrower.
    open: () => new WebSocket(url) as unknown as WebSocketLike,
    // A private host's session ended: reloading shows its sign-in form.
    accessEnded: () => location.reload(),
    async attach(file) {
      // Files go on their own path; the bridge socket carries only small frames.
      const query = new URLSearchParams({
        name: file.name,
        type: file.type || "application/octet-stream",
      });
      const response = await fetch(`/attachments?${query}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/octet-stream" },
        body: file.data,
      });
      const body = (await response.json()) as AttachmentInfo | { error: string };
      if (!response.ok || "error" in body) {
        throw new Error("error" in body ? body.error : `Upload failed (${response.status})`);
      }
      return body;
    },
  });
}
