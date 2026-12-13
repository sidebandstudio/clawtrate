// What a connection is opened with, and what is saved of it across restarts.

export type ConnectionSettings = {
  url: string;
  token: string | null;
  /** The user chose Disconnect: stay disconnected, across restarts, until Reconnect. */
  suspended?: boolean;
  /**
   * The host's name for the proved route this gateway was set up through (local
   * connect's profile folder, `SetupEndpointCheck.route`). While it is set, every
   * socket of every connection to it, after a restart too, comes from
   * `ClientOptions.localConnect` for this name; with none, nothing is opened.
   */
  route?: string;
  /**
   * For a gateway saved with a `route`: the identity (`gateway.identity.get`) that route's
   * gateway reported at its first hello. Another identity there later drops this device's token.
   */
  gatewayId?: string;
};

export type ConnectOptions = {
  url: string;
  token?: string | null;
  /**
   * On the engine, the engine the address is expected to answer as, by its id: the same engine at
   * a new address keeps what is held. Any other that answers is forgotten at its welcome, as ever.
   */
  engineId?: string;
};
