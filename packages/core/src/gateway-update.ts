// A newer OpenClaw, as the gateway's own update check reports it: `hello-ok`
// `snapshot.updateAvailable` and the `update.available` event, both
// `{currentVersion, latestVersion, channel}` or null, sent to every connection
// (docs/research/model-catalog.md, section 7).

export type OpenClawUpdate = {
  /** The version the gateway runs. */
  current: string;
  /** The newest version on the gateway's update channel. */
  latest: string;
  /** That channel's npm tag: `latest` for stable, or `beta`, `dev`, `extended-stable`. */
  channel: string | null;
};
