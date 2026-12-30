/**
 * Whether a page in a chat offers "Save as app" (#7032). Off for now: a page saved as an app sends
 * everything set on it at each change, and one that is open never reads what another device set
 * since, so the device that writes second takes away what the first one put in. Before this is true
 * again, a change has to carry only what changed, and an open page has to take in what was set
 * elsewhere. A page saved earlier still opens, keeps its values and can be deleted, and an app a
 * bot made is saved as before (`AppCard`).
 */
export const OFFERS_SAVE_AS_APP: boolean = false;
