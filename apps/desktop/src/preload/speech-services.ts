import type { SpeechServices, SpeechSource } from "@clawtrate/core";
import type { IpcRenderer } from "electron";
import type { ServicesAnswer } from "../main/speech-services.ts";

/**
 * The page's side of the speech services. A key goes through once, on its way to the main process,
 * and is kept nowhere here. `pressed`: a real press of the sheet's own button is under way.
 */
export function desktopServices(
  ipc: IpcRenderer,
  pressed: () => boolean,
): NonNullable<SpeechSource["services"]> {
  let last: SpeechServices | null = null;
  const changed = new Set<() => void>();
  const take = (now: SpeechServices) => {
    last = now;
    // A copy: a page may listen anew while it is told.
    for (const listener of [...changed]) listener();
  };
  const asked = async (
    command: string,
    ...args: unknown[]
  ): Promise<Omit<ServicesAnswer, "now">> => {
    const answer: ServicesAnswer | null = await ipc.invoke(
      "clawtrate:speech-services",
      command,
      ...args,
    );
    if (answer) take(answer.now);
    return answer ?? { problem: REFUSED };
  };
  const ask = async (command: string, ...args: unknown[]) =>
    (await asked(command, ...args)).problem;
  ipc.on("clawtrate:speech-services", (_event, now: SpeechServices) => take(now));
  void ask("read");
  return {
    now: () => last,
    subscribe(listener) {
      changed.add(listener);
      return () => {
        changed.delete(listener);
      };
    },
    async use(service, key) {
      if (!pressed()) return { used: false, says: REFUSED };
      const { problem, used = false } = await asked("use", service, key);
      return { used, says: problem };
    },
    stopUse: () => void ask("stop-use"),
    onAsked: (id) => void ask("on-asked", id),
    closeAsked: (id) => void ask("close-asked", id),
    leave: (dictation) => ask("leave", dictation),
    disconnect: () => ask("disconnect"),
  };
}

/** A change that no press of the person's asked for, or that came from another page. */
const REFUSED = "Couldn’t save the choice on this Mac.";
