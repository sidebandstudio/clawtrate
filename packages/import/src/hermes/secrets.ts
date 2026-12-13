// What holds sign-ins, keys and tokens in a Hermes profile, as Hermes lists it to keep out of an
// export: PROFILE_CREDENTIAL_PATHS and the store-copy pattern (hermes_cli/profiles.py), with
// HOME_ENV_FILES, CREDENTIAL_STORE_DIRS and SECRET_CACHE_STORES (hermes_cli/home_data_layout.py),
// GATEWAY_CONNECTION_STORES (hermes_cli/profiles_export_scrub.py) and HOME_CREDENTIAL_DIRS
// (agent/file_safety.py). Names are compared with their case folded, as Hermes does.
const CREDENTIAL_PATHS = [
  "auth.json",
  "auth/google_oauth.json",
  ".env",
  ".op.env",
  "npmrc",
  ".anthropic_oauth.json",
  "google_token.json",
  "google_oauth_pending.json",
  "google_client_secret.json",
  "google_chat_user_tokens",
  "google_chat_user_client_secret.json",
  "google_chat_user_oauth_pending.json",
  "google_chat_user_token.json",
  "google_chat_user_oauth_pending",
  "slack_tokens.json",
  "honcho.json",
  "mem0.json",
  "webhook_subscriptions.json",
  "teams_pipeline_store.json",
  "mcp-tokens",
  "vault",
  "pairing",
  "platforms/pairing",
  "whatsapp/session",
  "platforms/whatsapp/session",
  "matrix/store",
  "platforms/matrix/store",
  "backend_migration",
  "browser-profile",
  "browser_auth",
  "bot-desktop",
  "webapp",
  "browser-profiles",
  "browser_profiles",
  "feishu_comment_pairing.json",
  "bws_cache.json",
  "bws_cache.enc.json",
  "op_cache.json",
  "photon-sidecar.json",
  "cache/bws_cache.json",
  "cache/bws_cache.enc.json",
  "cache/op_cache.json",
  "runtime/photon-sidecar.json",
  "workspace/meetings/node_token.json",
  "weixin/accounts",
  ".copilot_jwt.json",
  "proxy",
  "chrome-debug",
  "home",
  "backups",
  "state-snapshots",
  "backend_migration.json",
  "gateway-connections.json",
  "gateway-connection-tokens.json",
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".docker",
  ".azure",
  ".config/gh",
  ".config/gcloud",
  ".envrc",
];

/** Copies Hermes's writers leave beside a store at a profile's root, matched with case folded. */
const STORE_COPY =
  /^(?:auth\.json\..+|\.env\.bak.*|gateway-connections?(?:-tokens)?\.json\..+|config\.yaml\.(?:bak-\d{8}t\d{6}z(?:\.\d+)?|bak\.\d+|corrupt\..*|bak-pre-migrate-.*))$/;

/**
 * The names at a profile's root that are a store, and the folders that hold only stores and are
 * never opened (`auth`, `platforms`, `whatsapp`, `matrix`, `weixin`). A folder that holds one store
 * among the person's other files, such as `workspace`, is not one.
 */
const AT_ROOT = new Set([
  ...CREDENTIAL_PATHS.filter((path) => !path.includes("/")),
  "auth",
  "platforms",
  "whatsapp",
  "matrix",
  "weixin",
]);

/** True for an entry at a profile's root that holds sign-ins or keys. */
export function holdsSecrets(name: string): boolean {
  const folded = name.toLowerCase();
  return AT_ROOT.has(folded) || STORE_COPY.test(folded);
}
