/** A path the gateway reports or a person types. */
export const MAX_PATH_CHARS = 4096;

export type DeviceRow = {
  id: string;
  /** The operator's label when there is one, else the name the device gave. */
  name: string;
  role: string | null;
  connected: boolean;
  lastSeenAt: number | null;
  lastSeenReason: string | null;
  thisDevice: boolean;
  /** Its role, its roles and its tokens' roles are all `operator`: the gateway lets it manage its own record. */
  operatorOnly: boolean;
};
