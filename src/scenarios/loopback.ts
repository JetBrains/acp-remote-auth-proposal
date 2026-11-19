import { randomUUID } from "node:crypto";
import type { AuthAttempt } from "../scenarios.js";
import { startApprovalPage } from "./approval-page.js";

/** The browser completes sign-in on one page hosted by the agent. */
export async function prepareLoopbackAttempt(host: string): Promise<AuthAttempt> {
  const signInPage = await startApprovalPage({
    host,
    path: "/signin",
    nonce: randomUUID(),
    title: "Example sign-in",
  });

  return {
    url: signInPage.url,
    ports: [signInPage.address.port],
    message: "Complete the example sign-in in your browser.",
    waitForApproval: signInPage.waitForApproval,
    close: signInPage.close,
  };
}
