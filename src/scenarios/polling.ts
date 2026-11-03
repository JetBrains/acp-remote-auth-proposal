import { createLogin, removeLogin, waitForLoginApproval } from "../identity-provider-client.js";
import type { AuthAttempt } from "../scenarios.js";

/** Both variants poll the provider. The device variant also displays a code. */
export async function preparePollingAttempt(
  scenario: "device" | "polling",
  issuer: string,
  signal: AbortSignal,
): Promise<AuthAttempt> {
  const login = await createLogin(issuer, scenario, signal);
  const message = scenario === "device"
    ? `Open the page and confirm the code ${login.userCode}.`
    : "Approve the example login in your browser.";

  return {
    url: new URL(login.path, issuer).href,
    endpoints: [],
    message,
    waitForApproval: signal => waitForLoginApproval(issuer, login, signal),
    close: () => removeLogin(issuer, login),
  };
}
