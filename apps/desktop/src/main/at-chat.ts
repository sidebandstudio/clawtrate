// Somebody at a chat on this Mac, Windows PC or Linux computer: it is the one on screen in the
// window in front, the computer is awake and unlocked, and it was used within the last two minutes.
// Windows and Linux are also asked at each look whether they are in use (`systemInUse`). On a Mac a
// bot or a paired device that uses it moves its mouse and presses its keys as a person does, and the
// system's number doesn't tell them apart: while one has the Mac nobody is there, nor until any use
// counted can only be the person's own. In doubt nobody is, and the phone hears it. The chat's
// engine is told, so that an answer read here doesn't also go to the same person's phones. The time
// since the Mac was last used is all that is read of it: a number the system gives without asking
// for any permission, and never what was pressed. It never leaves this process: the engine hears
// only that somebody is there, said again at each look, or that nobody is.

/** How long after the last use of the Mac somebody still counts as there. */
export const AT_CHAT_MS = 120_000;
/** How often it is looked at, and said again, while the chat is in front. */
export const LOOK_MS = 15_000;
/** The system says whole seconds, and the last of a bot's own input can be counted late. */
const LATE_MS = 2_000;

type Events<E extends string> = { on(event: E, listener: () => void): unknown };

/**
 * Whether Windows or Linux says now that the computer is in use: not locked, its screen saver off,
 * and used within the last two minutes. Linux sends no word of a lock, so this is where it is seen
 * there. A system that can't tell says "unknown": in doubt nobody is there.
 */
export const systemInUse =
  (power: { getSystemIdleState(seconds: number): string }) => (): boolean =>
    power.getSystemIdleState(AT_CHAT_MS / 1000) === "active";

export type AtChatHost = {
  app: Events<"browser-window-focus" | "browser-window-blur">;
  power: Events<"lock-screen" | "unlock-screen" | "suspend" | "resume"> & {
    /** In seconds. */
    getSystemIdleTime(): number;
  };
  /** Whether the app's window is in front. */
  inFront(): boolean;
  /** Whether the system says now that it is unlocked and in use, where it is asked at each look. */
  inUse?(): boolean;
  /** When a bot or a paired device last had the Mac: `Infinity` while one has it, 0 for never. */
  driven(): number;
  /** Tells the chat's engine that somebody is there, or, with null, no more. */
  tell(chat: string | null): void;
};

/** Follows whether somebody is at a chat. */
export function followAtChat({ app, power, inFront, inUse, driven, tell }: AtChatHost) {
  let chat: string | null = null;
  let locked = false;
  let asleep = false;
  let told = false;
  let looking: ReturnType<typeof setInterval> | undefined;
  const say = (at: string | null) => {
    if (at === null && !told) return;
    told = at !== null;
    tell(at);
  };
  const gone = () => {
    clearInterval(looking);
    looking = undefined;
    say(null);
  };
  const look = () => {
    if (chat === null || locked || asleep || !inFront()) return gone();
    looking ??= setInterval(look, LOOK_MS);
    // Looked at again also once nobody is there, for the next use of the Mac.
    const used = power.getSystemIdleTime() * 1000 < AT_CHAT_MS && inUse?.() !== false;
    say(used && Date.now() - driven() >= AT_CHAT_MS + LATE_MS ? chat : null);
  };
  app.on("browser-window-focus", look);
  app.on("browser-window-blur", gone);
  power.on("lock-screen", () => {
    locked = true;
    gone();
  });
  power.on("unlock-screen", () => {
    locked = false;
    look();
  });
  power.on("suspend", () => {
    asleep = true;
    gone();
  });
  power.on("resume", () => {
    asleep = false;
    look();
  });
  return {
    /** Takes the chat on screen, or null. */
    show(onScreen: unknown): void {
      chat = typeof onScreen === "string" ? onScreen : null;
      look();
    },
    /** What `inFront` or `driven` says has changed. */
    look,
  };
}
