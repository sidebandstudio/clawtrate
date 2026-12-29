// What a refusal says, without what the desktop app's IPC puts before it: Electron's own words, then
// the error's class and code ("Error invoking remote method '…': Error: …"). The desktop's bridge
// takes them off every command's error here, once for every screen.

/** Only the classes a command's error can have: a sentence may itself begin with a word and a colon. */
const OVER_IPC =
  /^Error invoking remote method '[^']*': (?:(\w*Error|NotAvailable|EngineRefusal|PictureSaveRefused|HostReplyLost|ReadCutOff|CameBack|GivenBack|Withdrawn)(?: \[\w+\])?: )?/;

export const refusalWords = (message: string): string => message.replace(OVER_IPC, "");

/** The class named before a refusal's words, where the desktop app passed them. */
export const refusalClass = (message: string): string | undefined => OVER_IPC.exec(message)?.[1];

/** `error` with its own words alone; its class stays as its name. */
export function plainRefusal(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const words = refusalWords(error.message);
  if (words === error.message) return error;
  const plain = new Error(words, { cause: error });
  plain.name = refusalClass(error.message) ?? error.name;
  return plain;
}
