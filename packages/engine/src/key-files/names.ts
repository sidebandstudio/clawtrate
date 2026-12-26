// What a file's name says of it: a key or a store of sign-ins, whatever its letters' case and
// whatever a copy added behind it; one its contents have to decide; or neither.

/**
 * What a file is: a private key or a keystore, a store of sign-ins, a file with a password, a token
 * or another secret in it, or one that is packed or locked so that nobody can say.
 */
export type KeyKind = "private-key" | "sign-ins" | "secret" | "unreadable";

/**
 * A kind when the name alone says it. `hint`: the name speaks of one, so anything in the file that
 * reads as a key counts. `guide`: the same for a guide, a script or a picture among sign-ins, and a
 * password in its text counts as one in settings does. `plain`: only what is plainly a key does.
 */
export type NameSays = KeyKind | "hint" | "guide" | "plain";

/** What a copy, a backup or a wrapping adds behind a name. */
const COPY_END =
  /(?:\.(?:txt|text|bak\d*|backup|old|orig|save|sav|copy|tmp|temp|swp|prev|new|gz|zst|b64|base64|enc|\d{1,14})|~|\s*\(\d+\)|[-_ .]+(?:copy|kopie|backup|bak|old|orig)(?:[-_ ]?\d+)?)$/;

/** Files that are nothing but a key or a keystore, by their ending. */
const KEY_ENDS = new Set(
  (
    "pem key p8 p12 pfx pkcs12 ppk kdbx kdb jks jceks bks keystore keytab keychain keychain-db ovpn " +
    "agekey psafe3 1pux 1pif opvault agilekeychain gpg pgp"
  ).split(" "),
);

/** Files that programs keep their sign-ins in, by their ending. */
const SIGN_IN_ENDS = new Set("env envrc netrc npmrc pypirc pgpass".split(" "));

/** Names of sign-in stores, keys and settings that hold them, of common programs. */
const KEY_FILES = new Set(
  // Shells, package managers, clouds and tools.
  (
    "env envrc netrc _netrc npmrc _npmrc pypirc pgpass htpasswd dockercfg .dockerconfigjson s3cfg boto " +
    "kubeconfig kube.config git-credentials vault-token rclone.conf master.key credentials.toml " +
    "application_default_credentials.json adc.json legacy_credentials.db access_tokens.db " +
    "accesstokens.json azureprofile.json msal_token_cache.json msal_token_cache.bin terraformrc " +
    "auth.json auth.yaml auth.yml auth.toml hosts.yml.token wp-config.php wallet.dat " +
    // Browsers.
    "logins.json logins-backup.json key3.db key4.db cert9.db signons.sqlite cookies.sqlite " +
    "login_data storage_state.json storagestate.json storage-state.json " +
    // OpenClaw.
    "openclaw.json clawdbot.json moltbot.json openclaw-agent.sqlite openclaw.sqlite creds.json " +
    "auth-profiles.json auth-state.json device-auth.json paired.json exec-approvals.json " +
    // Hermes, by hermes/secrets.ts.
    "google_oauth_pending.json honcho.json mem0.json webhook_subscriptions.json " +
    "teams_pipeline_store.json gateway-connections.json bws_cache.json bws_cache.enc.json " +
    "op_cache.json photon-sidecar.json feishu_comment_pairing.json .copilot_jwt.json"
  ).split(" "),
);

const SSH_KEY = /^(?:ssh_host_)?id?_?(?:rsa|dsa|ecdsa|ed25519)(?:_sk|_key)?(?:[-_.].*)?$/;

/** Words that name a secret, in a file's name or as a value's own name. */
const SECRET_WORDS = new Set(
  (
    "password passwords passwd pwd passphrase passcode secret secrets token tokens apikey apikeys " +
    "credential credentials creds clientsecret accesstoken refreshtoken authtoken oauthtoken idtoken " +
    "accesskey secretkey privatekey bearer cookie cookies jwt authorization"
  ).split(" "),
);
const SECRET_PAIRS =
  /\b(?:api|access|private|secret|client|signing|encryption|master|deploy|auth|service|ssh|shared|account|storage|session|webhook)\s?keys?\b|\b(?:client|private) key data\b|\bnoise key\b|\bidentity key\b/;
const NAME_PAIRS =
  /\b(?:recovery|backup) codes?\b|\bauth (?:profiles?|state|cache)\b|\bstorage state\b/;
const NAME_WORDS = new Set("oauth oauth2 keystore keyring keychain".split(" "));

/** Words that name a secret where it stands beside its value, and say too little of a file. */
const VALUE_WORDS =
  /^pass$|(?:password|passwd|passphrase|passcode|secret|apikey|secretkey|accesskey|privatekey|authkey|apitoken|authtoken|accesstoken|bottoken)s?$/;

/** Words that make another kind of key: one that finds a row, a file or a text, or is for anyone. */
const FINDS = new Set(
  (
    "public cache hash object primary foreign sort partition idempotency dedupe dedup lookup group row " +
    "column item node content commit query map dict registry i18n translation locale message issue " +
    "project board epic ticket file figma document sheet page table sequence routing range composite " +
    "unique parent child event metric source config setting feature flag host shortcut hot keyboard arrow"
  ).split(" "),
);

/** Words that make a name speak about such a thing: a limit, a price, a rule, a design. */
const ABOUT = new Set(
  (
    "limit limits max maximum min minimum count counts counter total usage used price prices pricing cost " +
    "costs budget schema schemas scope scopes rule rules policy policies wordlist map design color colors " +
    "colour colours vocab vocabulary tokenizer added special type types report reports stats docs doc " +
    "guide help reset email prompt prompts question questions strength generator separator format " +
    "length size expiry expires expiration ttl name names field fields header headers label hint " +
    "description placeholder required enabled url uri endpoint path file filename dir folder env var " +
    "variable id ids algorithm issuer pattern regex per input output prefix index position start end " +
    "version versions recipe recipes jar banner consent mode method provider source ratio rate window context"
  ).split(" "),
);

const TEMPLATE = new Set(
  "example examples sample samples template templates dist tmpl tpl skeleton placeholder".split(
    " ",
  ),
);

/** Programs: in a folder named for sign-ins, one may be the code that handles them. */
const CODE_ENDS = new Set(
  (
    "py pyi js mjs cjs jsx ts mts cts tsx rb go rs java kt kts swift c cc cpp h hpp m cs pl lua r jl " +
    "scala css scss vue svelte dart ex exs clj hs map"
  ).split(" "),
);

/** Guides, a shell's scripts, pictures and sound: in such a folder, one may be about sign-ins. */
const GUIDE_ENDS = new Set(
  (
    "md mdx markdown rst adoc tex html htm pdf sh bash zsh fish ps1 psm1 bat cmd png jpg jpeg gif svg " +
    "webp ico bmp mp3 mp4 wav mov webm woff woff2 ttf otf"
  ).split(" "),
);

/** What a person or a program reads, not a list of values: its name says what it is about. */
const READ_ENDS = new Set([
  ...CODE_ENDS,
  ...GUIDE_ENDS,
  ..."php sql sass less ipynb graphql proto".split(" "),
]);

/** The words of a name, `clientSecret` and `CLIENT_SECRET` alike. */
export const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** A name longer than this is no value's name. */
const MAX_VALUE_NAME = 200;

/** Whether a value's own name says it is a secret: `apiKey`, `DB_PASSWORD`, not `max_tokens`. */
export function namesSecret(name: string): boolean {
  if (name.length > MAX_VALUE_NAME) return false;
  const words = wordsOf(name);
  if (words.some((word) => ABOUT.has(word))) return false;
  return (
    words.some((word) => SECRET_WORDS.has(word) || VALUE_WORDS.test(word)) ||
    SECRET_PAIRS.test(words.join(" "))
  );
}

/**
 * Whether a value's name ends in `key`, `auth` or `private`: `bare` when that is all of it, `whose`
 * when it says whose key it is, as `elevenlabs_key` does; undefined for any other name and for a
 * key that only finds something, such as `cache_key`.
 */
export function namesKey(name: string): "bare" | "whose" | undefined {
  if (name.length > MAX_VALUE_NAME) return undefined;
  const words = wordsOf(name);
  if (!/^(?:key|auth|private)$/.test(words.at(-1) ?? "")) return undefined;
  if (words.some((word) => FINDS.has(word) || ABOUT.has(word))) return undefined;
  return words.length === 1 ? "bare" : "whose";
}

export const endOf = (name: string): string => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

/** The name with what a copy added taken off, also where it stands before the ending. */
export function ownName(name: string): string {
  let own = name.toLowerCase();
  for (let before = ""; before !== own;) {
    before = own;
    own = own.replace(COPY_END, "") || own;
  }
  const end = endOf(own);
  const stem = end === "" ? own : own.slice(0, -end.length - 1);
  const bare = stem.replace(COPY_END, "") || stem;
  return end === "" ? bare : `${bare}.${end}`;
}

export function fileNameSays(name: string): NameSays {
  const words = wordsOf(name);
  if (words.some((word) => TEMPLATE.has(word))) return "hint";
  const own = ownName(name);
  const end = endOf(own);
  const plain = own.replace(/^\./, "");
  if (KEY_FILES.has(own) || KEY_FILES.has(plain) || /^\.env/.test(own) || SIGN_IN_ENDS.has(end))
    return "sign-ins";
  if (KEY_ENDS.has(end) || KEY_ENDS.has(endOf(name)) || (SSH_KEY.test(own) && end !== "pub"))
    return "private-key";
  if (READ_ENDS.has(end)) return "plain";
  const joined = words.join(" ");
  const speaks =
    words.some((word) => SECRET_WORDS.has(word) || NAME_WORDS.has(word)) ||
    SECRET_PAIRS.test(joined) ||
    NAME_PAIRS.test(joined);
  if (speaks) return words.some((word) => ABOUT.has(word)) ? "hint" : "secret";
  if (/\bservice\s?account\b/.test(joined)) return "hint";
  return /^(?:auth|login|logins|sessions?|private)$|(?:^|[-_ ])keys?$/.test(
    plain.replace(/\..*$/, ""),
  )
    ? "hint"
    : "plain";
}

/**
 * What a folder's name says of every file in it. `.ssh` or `.aws` is a program's own; the same name
 * without its dot is as often a folder of notes about it.
 */
export function folderNameSays(name: string): NameSays {
  if (/^\.(?:ssh|aws|gnupg|kube|docker|azure)$/.test(ownName(name))) return "sign-ins";
  const own = ownName(name).replace(/^\./, "");
  if (/^(?:credentials?|creds|secrets?|passwords?|mcp-tokens|google_chat_user_tokens)$/.test(own))
    return "sign-ins";
  return /^(?:tokens?|cookies|keys|auth|oauth|sessions?|private|backups?|ssh|gnupg)$/.test(own)
    ? "hint"
    : "plain";
}

/** What the names on the way to a file say of it, the strongest of them; `parts` ends with its own. */
export function nameSays(parts: readonly string[]): NameSays {
  const end = endOf(parts.at(-1) ?? "");
  const among = CODE_ENDS.has(end) ? "hint" : GUIDE_ENDS.has(end) ? "guide" : "sign-ins";
  const says = [
    ...parts.slice(-1).map(fileNameSays),
    ...parts
      .slice(0, -1)
      .map(folderNameSays)
      .map((each) => (each === "sign-ins" ? among : each)),
  ];
  const weak = ["guide", "hint", "plain"] as const;
  const kind = says.find((each) => !weak.some((one) => one === each));
  return kind ?? weak.find((one) => says.includes(one)) ?? "plain";
}
