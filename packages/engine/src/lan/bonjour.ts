// The engine on Bonjour while it listens on the local network: `_clawtrate._tcp` on its port, with
// only the engine's id in the TXT record, which nothing authenticates. A device can find the engine's
// address again this way and still checks the key it pinned. Behind `Bonjour` so tests publish
// nothing; no launch gives the real one (`ciao.ts`) until an app looks for it.

/** The service type: `_clawtrate._tcp`. */
export const BONJOUR_TYPE = "clawtrate";
/** The instance name's fixed word; a short part of the engine's id follows it. */
export const BONJOUR_WORD = "clawtrate";

/** What is published: nothing in it names a person or a computer. */
export interface BonjourService {
  /** The instance name, also the host name the service's address is published under. */
  name: string;
  type: typeof BONJOUR_TYPE;
  port: number;
  txt: { engineId: string };
}

export interface BonjourPublished {
  /** The host name the service answers on now, without `.local`; it can change after a conflict. */
  hostname(): string;
  /** Withdraws the service. */
  end(): Promise<void>;
}

export interface Bonjour {
  publish(service: BonjourService): Promise<BonjourPublished>;
  /** Withdraws everything and lets the network go; nothing is published after. */
  close(): Promise<void>;
}

/** The instance name: the fixed word and the engine id's first eight letters and digits. */
export const bonjourName = (engineId: string): string =>
  `${BONJOUR_WORD}-${engineId
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 8)
    .toLowerCase()}`;
