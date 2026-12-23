// Les appareils reliés à ce Mac : dans l'app, la socket locale de la
// passerelle (src-tauri/src/remote_gateway.rs) ; dans un navigateur, sa page
// d'administration, avec le jeton que l'opérateur y colle.
import { invoke } from "@tauri-apps/api/core";

export type RemoteDevice = {
  deviceId: string;
  name: string;
  /** Secondes Unix, comme la passerelle les donne ; 0 = jamais. */
  lastSeenAt: number;
  revoked: boolean;
};

export type Pairing = {
  code: string;
  /** Secondes Unix. */
  expiresAt: number;
  /** Adresse Tailscale de ce Mac, vide hors de l'app. */
  gatewayUrl: string;
};

export type RemoteDevicesApi = {
  list: () => Promise<RemoteDevice[]>;
  pair: () => Promise<Pairing>;
  revoke: (deviceId: string) => Promise<unknown>;
};

const CONNECTED_WINDOW_MS = 2 * 60 * 1000;

export const isConnected = (device: RemoteDevice, now = Date.now()) =>
  now - device.lastSeenAt * 1000 < CONNECTED_WINDOW_MS;

/** Le lien que l'app iPhone sait ouvrir ou coller. */
export const pairingLink = ({ gatewayUrl, code }: Pairing) => gatewayUrl
  && `atelier-native://pair?address=${encodeURIComponent(gatewayUrl)}&code=${encodeURIComponent(code)}`;

export function localSocketApi(): RemoteDevicesApi {
  const act = <T,>(action: string) => invoke<T>("remote_device_action", { action });
  return {
    list: async () => (await act<{ devices?: RemoteDevice[] }>("devices")).devices ?? [],
    pair: () => act<Pairing>("pair"),
    revoke: (deviceId) => act(`revoke ${deviceId}`),
  };
}

export function adminPageApi(url: string, token: string): RemoteDevicesApi {
  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${url.replace(/\/$/, "")}/remote/admin/${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-atelier-admin-token": token },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(body.error || body.code || response.statusText));
    return body;
  };
  return {
    list: async () => (await call("devices")).devices ?? [],
    pair: async () => ({ ...(await call("pairing/start", { method: "POST", body: "{}" })), gatewayUrl: "" }),
    revoke: (deviceId) => call(`devices/${encodeURIComponent(deviceId)}/revoke`, { method: "POST" }),
  };
}
