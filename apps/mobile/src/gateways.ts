import { GATEWAY_SWITCH_WAITING, type ClawtrateClient } from "@clawtrate/core";
import type { SetupCodeProblem } from "./setup-code.ts";
import { MAX_GATEWAYS, savedConnectAddress, type GatewayStore } from "./host/gateways.ts";

type Client = Pick<
  ClawtrateClient,
  | "state"
  | "start"
  | "connect"
  | "disconnect"
  | "eraseDesktopSignIn"
  | "eraseDevicePairing"
  | "requireNoPendingGatewayMessages"
>;
type Status = {
  loading: boolean;
  problem: "load" | "save" | "switch" | "remove" | "waiting" | null;
  busy: boolean;
  removed: boolean;
};

export function manageGateways(
  store: GatewayStore,
  client: Client,
  installedBefore: boolean,
  markInstalled: () => void,
  eraseLocal: (gatewayId: string) => Promise<void>,
  loadDrafts?: () => Promise<void>,
) {
  let status: Status = { loading: true, problem: null, busy: false, removed: false };
  let confirmation = "";
  let retry: (() => Promise<boolean>) | undefined;
  const listeners = new Set<() => void>();
  const publish = (change: Partial<Status>) => {
    status = { ...status, ...change };
    for (const listener of listeners) listener();
  };

  const perform = (problem: NonNullable<Status["problem"]>, work: () => Promise<void>) => {
    const execute = async () => {
      if (status.busy) return false;
      retry = execute;
      publish({ busy: true, loading: problem === "load", problem: null, removed: false });
      try {
        await work();
        return true;
      } catch (error) {
        publish({
          problem:
            error instanceof Error && error.message === GATEWAY_SWITCH_WAITING
              ? "waiting"
              : problem,
        });
        return false;
      } finally {
        publish({ busy: false, loading: false });
      }
    };
    return execute();
  };

  const open = async (url: string) => {
    const settings = store.settings(url);
    if (!settings) return;
    await client.connect({
      url: savedConnectAddress(url),
      ...(settings.token === null ? {} : { token: settings.token }),
    });
    markInstalled();
  };

  const start = () =>
    perform("load", async () => {
      await store.load();
      await loadDrafts?.();
      await client.start({ resume: installedBefore ? true : "disconnected" });
    });

  const observe = () => {
    const { connection } = client.state;
    if (connection.status !== "connected" || !connection.paired || !connection.gatewayUrl) return;
    const observed = JSON.stringify([
      connection.target,
      connection.gatewayUrl,
      connection.gatewayId,
    ]);
    if (observed === confirmation) return;
    confirmation = observed;
    const save = () => store.confirm(connection);
    void save().catch(() => {
      if (confirmation !== observed) return;
      if (!status.busy) retry = () => perform("save", save);
      publish({ problem: "save" });
    });
  };

  return {
    start,
    observe,
    store,
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    retry: () => retry?.(),
    prepareSetup(): SetupCodeProblem | void {
      if (status.busy || !store.writable()) return "failed";
      try {
        client.requireNoPendingGatewayMessages();
      } catch {
        return "switch-waiting";
      }
      if (store.entries().length >= MAX_GATEWAYS) return "gateway-limit";
    },
    choose: (url: string) => perform("switch", () => open(url)),
    remove: (url: string, erasePairing = true) =>
      perform("remove", async () => {
        if (!store.writable()) throw new Error("The saved gateways could not be verified.");
        const { connection } = client.state;
        if (connection.paired) await store.confirm(connection);
        if (connection.gatewayUrl === url) {
          if (!erasePairing) client.requireNoPendingGatewayMessages();
          await client.disconnect(url, undefined, { deferDesktopSignInCleanup: true });
        }
        const kept = store
          .entries()
          .filter((entry) => entry.url !== url)
          .map((entry) => entry.url);
        if (erasePairing) {
          await client.eraseDevicePairing(url, kept);
        }
        const identities = store
          .identitiesToErase(url)
          .filter((gatewayId) => client.state.connection.gatewayId !== gatewayId);
        await client.eraseDesktopSignIn(url, identities, store.identitiesToKeep(url));
        for (const gatewayId of identities) await eraseLocal(gatewayId);
        await store.remove(url);
        if (erasePairing && !client.state.connection.gatewayUrl) {
          const next = store.entries()[0];
          if (next) await open(next.url);
        }
        publish({ removed: erasePairing });
      }),
  };
}

export type Gateways = ReturnType<typeof manageGateways>;
