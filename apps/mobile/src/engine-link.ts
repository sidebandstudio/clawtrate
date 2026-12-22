// The Mac and iPhone must agree on the address, code and engine key in a setup link.
import { computerOf } from "@clawtrate/engine-client";

export {
  computerOf,
  engineUrl,
  isEngineLink,
  isLoopback,
  isNewerLink,
  parseEngineLink,
  savedEngineUrl,
  type EngineLink,
} from "@clawtrate/engine-client";

/**
 * The machine at a host, as the phone names it before its hello: a Tailscale name by its first
 * part, as the Mac's machine list names it; any other host or address as written, with no port.
 */
export function machineOf(host: string): string {
  const computer = computerOf(host);
  return /\.ts\.net$/i.test(computer) ? computer.slice(0, computer.indexOf(".")) : computer;
}

/** iPhone models by machine identifier, as Apple names them. */
const MODELS: Readonly<Record<string, string>> = {
  "iPhone12,8": "iPhone SE",
  "iPhone13,1": "iPhone 12 mini",
  "iPhone13,2": "iPhone 12",
  "iPhone13,3": "iPhone 12 Pro",
  "iPhone13,4": "iPhone 12 Pro Max",
  "iPhone14,2": "iPhone 13 Pro",
  "iPhone14,3": "iPhone 13 Pro Max",
  "iPhone14,4": "iPhone 13 mini",
  "iPhone14,5": "iPhone 13",
  "iPhone14,6": "iPhone SE",
  "iPhone14,7": "iPhone 14",
  "iPhone14,8": "iPhone 14 Plus",
  "iPhone15,2": "iPhone 14 Pro",
  "iPhone15,3": "iPhone 14 Pro Max",
  "iPhone15,4": "iPhone 15",
  "iPhone15,5": "iPhone 15 Plus",
  "iPhone16,1": "iPhone 15 Pro",
  "iPhone16,2": "iPhone 15 Pro Max",
  "iPhone17,1": "iPhone 16 Pro",
  "iPhone17,2": "iPhone 16 Pro Max",
  "iPhone17,3": "iPhone 16",
  "iPhone17,4": "iPhone 16 Plus",
  "iPhone17,5": "iPhone 16e",
  "iPhone18,1": "iPhone 17 Pro",
  "iPhone18,2": "iPhone 17 Pro Max",
  "iPhone18,3": "iPhone 17",
  "iPhone18,4": "iPhone Air",
};

/**
 * The name this phone gives the engine: its model's name, such as "iPhone 17 Pro", from the
 * machine identifier iOS gives (`modules/clawtrate-fetch`), and "iPhone" for any it doesn't know.
 */
export function deviceNameFor(identifier: string | null | undefined): string {
  return (identifier && Object.hasOwn(MODELS, identifier) && MODELS[identifier]) || "iPhone";
}
