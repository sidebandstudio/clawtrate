// Why no device can be added and the local network can't be turned on: the engine's own key, which
// devices check, is gone or can't be read. A client tells the two refusals by these words, and the
// app says them as they are.

export const KEY_GONE =
  "This computer lost the key your devices check. To add a device or use the local network, make a new key. Devices that check the old one must then be connected again.";

export const KEY_UNREADABLE =
  "Clawtrate can't read the key your devices check. Restart this computer first. If that doesn't help, make a new key; every device then has to be added again.";
