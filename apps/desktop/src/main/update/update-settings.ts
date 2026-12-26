// The app's own updates, as a bot the person asked from here sets, checks and downloads them
// (#3873), each with the call its own control in Settings › Updates makes. Downloading in the
// background, installing while the Mac is idle and restarting to update aren't here: only the
// person changes the first two, and the restart is theirs.
import {
  changeAppSetting,
  downloadBlocked,
  UPDATE_TRACK_NAMES,
  versionLabel,
  type AppSettingAnswer,
  type AppSettingValue,
  type AppUpdateAnswer,
  type DesktopUpdateReply,
  type DesktopUpdateSnapshot,
  type UpdateTrack,
} from "@clawtrate/core";
import type { AppSettingsPart } from "../../host/app-settings.ts";

export const UPDATE_SETTINGS = ["update_channel"] as const;

/**
 * What this asks of the update service (`service.ts`). Written out, not taken from its type: the
 * browser tests load this file, and must not reach the whole updater.
 */
interface Updates {
  readonly checkingWindowsInstallation?: boolean;
  get(): DesktopUpdateSnapshot;
  check(track: UpdateTrack | null, revision: number): Promise<DesktopUpdateReply>;
  download(offerId: string): Promise<DesktopUpdateReply>;
  chooseTrack(track: UpdateTrack): Promise<DesktopUpdateReply>;
}

const TRACKS = { stable: "stable", beta: "nightly" } as const satisfies Record<string, UpdateTrack>;
const channel = (track: UpdateTrack | null): AppSettingValue => ({
  value: track === "nightly" ? "beta" : "stable",
  name: UPDATE_TRACK_NAMES[track ?? "stable"],
});

/** Whether Settings › Updates shows Stable and Beta on this copy. */
const hasChannels = ({ tracks, selectedTrack }: DesktopUpdateSnapshot) =>
  tracks.length === 2 && tracks.some(({ track }) => track === selectedTrack);

export function updateSettings(
  updates: Updates,
): AppSettingsPart & Required<Pick<AppSettingsPart, "update">> {
  const now = () => channel(updates.get().selectedTrack);
  const windowsCheck = (): AppUpdateAnswer | undefined => {
    if (updates.checkingWindowsInstallation) return { state: "busy" };
    const { install } = updates.get();
    if (
      install.kind === "unavailable-in-this-build" &&
      install.reason === "windows-registration-failed"
    )
      return { state: "failed" };
  };
  return {
    settings: UPDATE_SETTINGS,
    async ask(ask): Promise<AppSettingAnswer> {
      const has = hasChannels(updates.get());
      if (ask.do === "read")
        return { settings: has ? [{ setting: "update_channel", name: now().name }] : [] };
      if (ask.setting !== "update_channel" || !Object.hasOwn(TRACKS, ask.value))
        return { refused: "not-found" };
      if (!has) return { refused: "not-here" };
      const answer = await changeAppSetting(
        now,
        async (value) => {
          await updates.chooseTrack(TRACKS[value as keyof typeof TRACKS]);
          // The service says a change was taken also where its file couldn't be written.
          return now().value === value;
        },
        ask.value,
        ask.do === "put-back" ? ask.was : undefined,
      );
      const { runningTrack, runningVersion } = updates.get();
      const leaves = ask.do === "set" && ask.value === "stable" && runningTrack === "nightly";
      return leaves && runningVersion !== null && "set" in answer
        ? { set: { ...answer.set, stays: versionLabel(runningVersion, runningTrack) } }
        : answer;
    },
    async update(act): Promise<AppSettingAnswer> {
      const pending = windowsCheck();
      if (pending) return { update: pending };
      const before = standing(updates.get());
      // A check would drop a downloaded update, and the one offered is there to download.
      if (before && (before.state !== "offered" || act === "download"))
        return { update: await downloaded(updates, before, act) };
      const { selectedTrack, revision } = updates.get();
      const { outcome } = await updates.check(selectedTrack, revision);
      const checked = windowsCheck();
      if (checked) return { update: checked };
      const at = updates.get();
      const found = standing(at);
      if (found) return { update: await downloaded(updates, found, act) };
      if (at.state.kind === "nothing-newer")
        return {
          update: {
            state: "none",
            version: versionLabel(at.runningVersion ?? "", at.runningTrack),
          },
        };
      return {
        update: { state: outcome === "accepted" || outcome === "invalid" ? "failed" : "busy" },
      };
    },
  };
}

/** The update there is: offered, downloading, or ready for the restart; undefined for none. */
function standing(at: DesktopUpdateSnapshot): AppUpdateAnswer | undefined {
  const { state, install } = at;
  const as = (kind: "offered" | "downloading" | "ready", version: string) => ({
    ...{ state: kind, version: versionLabel(version, at.selectedTrack) },
    ...(kind === "ready" && at.installsByItself && { byItself: true as const }),
  });
  switch (state.kind) {
    case "offered":
    case "downloading":
      return as(state.kind, state.version);
    case "verified":
      // One that can't be installed here isn't ready: Settings says why.
      if (install.kind === "restart-available") return as("ready", state.version);
      return install.reason === "artifact-changed" ? undefined : { state: "failed" };
    case "preparing":
    case "handing-off":
    case "handed-to-system":
    case "handoff-unconfirmed":
      return as("ready", state.version);
    default:
      return undefined;
  }
}

/** `found`, or its download begun where that was asked. It isn't waited for: it can take minutes. */
async function downloaded(
  updates: Updates,
  found: AppUpdateAnswer,
  act: "check" | "download",
): Promise<AppUpdateAnswer> {
  const at = updates.get();
  const { state, install } = at;
  if (act !== "download" || state.kind !== "offered" || downloadBlocked(install)) return found;
  const run = updates.download(state.offerId).then(({ outcome }) => outcome);
  // Give an immediate refusal time to arrive, then check what actually started.
  const refused = await Promise.race([
    run,
    new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined))),
  ]);
  if (refused !== undefined && refused !== "accepted") return { state: "busy" };
  const after = updates.get();
  if (after.state.kind !== "downloading") return standing(after) ?? { state: "busy" };
  const byItself = at.installsByItself && { byItself: true as const };
  return { ...found, state: "downloading", started: true, ...byItself };
}
