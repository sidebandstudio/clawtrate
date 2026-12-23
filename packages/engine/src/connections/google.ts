import { googleIdentity, IdentityUnavailable } from "./identity.ts";
import { googleScopes, scopeUrl, type GoogleScope, type ConnectionScope } from "../wire/frames.ts";
import { mailbox } from "./record.ts";

export interface GoogleToken {
  access: string;
  refresh: string;
  expires: number;
  address: string;
  clientId: string;
}

const scopeUrlEmail = "https://www.googleapis.com/auth/userinfo.email";
const endpoints = {
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  keys: "https://www.googleapis.com/oauth2/v3/certs",
};

export class Revoked extends Error {}
/** Consent came back with no permission a bot could use: nothing was kept. */
export class NothingGranted extends Error {}

function credential(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,4096}$/.test(value);
}

export function validToken(value: GoogleToken): boolean {
  return (
    credential(value.access) &&
    credential(value.refresh) &&
    Number.isSafeInteger(value.expires) &&
    mailbox(value.address) &&
    credential(value.clientId)
  );
}

/**
 * The test server replaces every endpoint together. No URL comes from the socket. The client secret
 * goes to the token endpoint alone.
 */
export function googleProvider(clientId: string, clientSecret: string, testOrigin?: string) {
  if (testOrigin !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(testOrigin))
    throw new Error();
  const request = (kind: keyof typeof endpoints, signal: AbortSignal, options: RequestInit) =>
    fetch(testOrigin ? testOrigin + "/" + kind : endpoints[kind], {
      ...options,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });

  async function token(
    fields: Record<string, string>,
    requested: readonly ConnectionScope[],
    signal: AbortSignal,
  ) {
    const response = await request("token", signal, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }),
    });
    const data = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      if (
        (response.status === 400 || response.status === 401) &&
        (data.error === "invalid_grant" || data.error === "invalid_token")
      )
        throw new Revoked();
      throw new Error();
    }
    const access = data.access_token;
    const refresh = data.refresh_token ?? fields.refresh_token;
    const seconds = data.expires_in;
    if (
      !credential(access) ||
      !credential(refresh) ||
      typeof seconds !== "number" ||
      !Number.isSafeInteger(seconds) ||
      seconds <= 0 ||
      seconds > 31_536_000 ||
      typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== "bearer"
    )
      throw new Error();
    // An omitted scope on refresh means unchanged. A fresh consent must name its grants.
    if (typeof data.scope !== "string" && !(data.scope === undefined && fields.refresh_token))
      throw new Error();
    const returned =
      typeof data.scope === "string"
        ? data.scope
            .trim()
            .split(/\s+/)
            .filter((url) => url !== "openid" && url !== "email" && url !== scopeUrlEmail)
        : undefined;
    const scopes = googleScopes.filter(
      (scope) => requested.includes(scope) && (!returned || returned.includes(scopeUrl(scope))),
    );
    // Do not retain a wider credential than the owner requested, even on re-consent.
    if (returned?.some((url) => url && !scopes.some((scope) => scopeUrl(scope) === url)))
      throw new Error();
    return {
      value: { access, refresh, expires: Date.now() + seconds * 1000, clientId },
      scopes,
      idToken: data.id_token,
    };
  }

  return {
    async exchange(
      code: string,
      verifier: string,
      nonce: string,
      redirect: string,
      requested: GoogleScope[],
      signal: AbortSignal,
    ) {
      const { scopes, value, idToken } = await token(
        {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
        },
        requested,
        signal,
      );
      if (!scopes.length) throw new NothingGranted();
      const { address, subjectKey } = await googleIdentity(idToken, clientId, nonce, () =>
        request("keys", signal, {}),
      ).catch(() => {
        signal.throwIfAborted();
        throw new IdentityUnavailable();
      });
      if (
        [code, verifier, value.refresh, value.access].some((secret) =>
          address.includes(secret.toLowerCase()),
        )
      )
        throw new IdentityUnavailable();
      return { scopes, subjectKey, value: { ...value, address } };
    },
    async refresh(previous: GoogleToken, scopes: ConnectionScope[], signal: AbortSignal) {
      const { scopes: granted, value } = await token(
        {
          grant_type: "refresh_token",
          refresh_token: previous.refresh,
        },
        scopes,
        signal,
      );
      return { scopes: granted, value: { ...value, address: previous.address } };
    },
    /**
     * True once Google ends the account's access. False if this sign-in was already invalid, which
     * says nothing of the access: it can stop working by itself, or a newer one can hold it.
     */
    async revoke(value: GoogleToken, signal: AbortSignal) {
      const response = await request("revoke", signal, {
        method: "POST",
        body: new URLSearchParams({ token: value.refresh }),
      });
      if (response.status === 200) return true;
      if (
        response.status === 400 &&
        ((await response.json()) as { error?: unknown }).error === "invalid_token"
      )
        return false;
      throw new Error();
    },
  };
}
