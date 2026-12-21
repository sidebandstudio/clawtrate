// Node-only host services, for Electron's main process. Never imported by shared code.

export { helperHands, type HelperHands } from "./computer-hands.ts";

/** The system's secure storage, as the host reaches it. */
export type SecretBox = {
  /** Whether it can encrypt and decrypt now. */
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Uint8Array>;
  /** Rejects when the data isn't this box's, or the system can't decrypt it now. */
  decrypt(data: Uint8Array): Promise<string>;
};
