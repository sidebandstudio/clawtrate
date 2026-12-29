// Keeps this computer awake while a bot works on it (#6095). The engine says when; here it is held
// only while it is plugged in. Only its idle sleep is held off: the screen still turns off and
// locks, and closing the lid or choosing Sleep still puts it to sleep.
import type { PowerMonitor, PowerSaveBlocker } from "electron";

/** The systems where the app does this. Windows once it has been tried on a PC. */
export const keepsAwakeOn = (platform: NodeJS.Platform): boolean => platform === "darwin";

/** What takes the engine's word (`EngineProcessOptions.keepAwake`): one hold at most, its own. */
export function stayAwake(
  power: Pick<PowerMonitor, "on" | "onBatteryPower">,
  blocker: Pick<PowerSaveBlocker, "start" | "stop">,
): (on: boolean) => void {
  let wanted = false;
  let hold: number | undefined;
  const look = () => {
    const holds = wanted && !power.onBatteryPower;
    if (holds && hold === undefined) hold = blocker.start("prevent-app-suspension");
    if (holds || hold === undefined) return;
    blocker.stop(hold);
    hold = undefined;
  };
  power.on("on-battery", look);
  power.on("on-ac", look);
  // Unplugged while it slept.
  power.on("resume", look);
  return (on) => {
    wanted = on;
    look();
  };
}
