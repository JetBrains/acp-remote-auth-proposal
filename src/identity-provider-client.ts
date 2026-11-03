import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "./http.js";

export interface ProviderLogin {
  id: string;
  secret: string;
  path: string;
  userCode: string;
}

function isProviderLogin(value: unknown): value is ProviderLogin {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.secret === "string" &&
    typeof value.path === "string" &&
    typeof value.userCode === "string";
}

export async function createLogin(
  issuer: string,
  kind: "device" | "polling" | "redirect",
  signal: AbortSignal,
  redirectUri?: string,
): Promise<ProviderLogin> {
  const response = await fetch(new URL("/attempts", issuer), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, redirectUri }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`The identity provider refused the attempt (${response.status}).`);
  }

  const login: unknown = await response.json();
  if (!isProviderLogin(login)) {
    throw new Error("Invalid response from the example identity provider.");
  }
  const pageUrl = new URL(login.path, issuer);
  if (pageUrl.origin !== new URL(issuer).origin) {
    throw new Error("The verification page changed origin.");
  }
  return login;
}

export async function waitForLoginApproval(
  issuer: string,
  login: ProviderLogin,
  signal: AbortSignal,
): Promise<void> {
  while (true) {
    const response = await fetch(new URL(`/attempts/${login.id}`, issuer), {
      headers: { Authorization: `Bearer ${login.secret}` },
      signal,
    });
    if (!response.ok) {
      throw new Error(`Login polling failed (${response.status}).`);
    }
    const status: unknown = await response.json();
    if (!isRecord(status) || typeof status.approved !== "boolean") {
      throw new Error("Invalid login status.");
    }
    if (status.approved) {
      return;
    }
    await delay(100, undefined, { signal });
  }
}

export async function removeLogin(issuer: string, login: ProviderLogin): Promise<void> {
  const response = await fetch(new URL(`/attempts/${login.id}`, issuer), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${login.secret}` },
    // Cleanup must still run after the authentication request is cancelled.
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Login cleanup failed (${response.status}).`);
  }
}
