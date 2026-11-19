import { isLoopbackHost } from "./loopback.js";
import { prepareLoopbackAttempt } from "./scenarios/loopback.js";
import { preparePollingAttempt } from "./scenarios/polling.js";
import { prepareRedirectAttempt } from "./scenarios/redirect.js";

export const scenarios = ["loopback", "redirect", "device", "polling"] as const;
export type Scenario = typeof scenarios[number];

/** Owns the browser URL and every resource needed for one sign-in attempt. */
export interface AuthAttempt {
  url: string;
  ports: number[];
  message: string;
  waitForApproval(signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export function isScenario(value: string): value is Scenario {
  return scenarios.some(scenario => scenario === value);
}

export async function prepareAttempt(
  scenario: Scenario,
  issuer: string | undefined,
  signal: AbortSignal,
  loopbackHost = "127.0.0.1",
): Promise<AuthAttempt> {
  if (!isLoopbackHost(loopbackHost)) {
    throw new Error("The listener host must be 127.0.0.1 or ::1.");
  }
  if (scenario === "loopback") {
    return prepareLoopbackAttempt(loopbackHost);
  }
  if (!issuer) {
    throw new Error(`${scenario} requires --issuer.`);
  }

  switch (scenario) {
    case "redirect":
      return prepareRedirectAttempt(issuer, signal, loopbackHost);
    case "device":
    case "polling":
      return preparePollingAttempt(scenario, issuer, signal);
  }
}
