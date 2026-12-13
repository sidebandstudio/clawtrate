type Camera = {
  available(): Promise<boolean>;
  requestAccess(): Promise<{ granted: boolean }>;
};

export type ScannerStatus = "ready" | "no-camera" | "camera-off" | "unavailable";

export async function prepareScanner(
  camera: Camera,
  canInspect: boolean,
  current: () => boolean,
): Promise<ScannerStatus> {
  if (!(await camera.available())) return "no-camera";
  if (!canInspect || !current()) return "unavailable";
  return (await camera.requestAccess()).granted ? "ready" : "camera-off";
}
