/** Only the location in an ordinary message box. The draft and its backup have their own owners. */
export type DraftPlace = {
  bot: string;
  task: string;
  /** The home, verified engine, pairing and task session together. */
  chat: string;
  /** A fingerprint of this chat's saved entry, including which question it answers. */
  revision: string;
  start: number;
  end: number;
  direction: "none" | "forward" | "backward";
  typing: boolean;
};

export type DraftPlaceHost = {
  /** Null discards a place that no longer applies. */
  save(place: DraftPlace | null): Promise<boolean>;
  /** Claims the previous document's place once, even across windows. */
  take(): Promise<DraftPlace | null>;
};
