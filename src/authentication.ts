import { randomUUID } from "node:crypto";
import {
  RequestError,
  type AgentRequestContext,
  type AuthenticateRequest,
  type ClientCapabilities,
  type CreateElicitationRequest,
} from "@agentclientprotocol/sdk";
import { prepareAttempt, type AuthAttempt, type Scenario } from "./scenarios.js";
import { cleanup } from "./cleanup.js";

export interface AgentOptions {
  scenario: Scenario;
  issuer?: string;
  timeoutMs: number;
  loopbackHost?: string;
}

export function supportsRemoteAuth(capabilities: ClientCapabilities | undefined, scenario: Scenario): boolean {
  const needsForwarding = scenario === "loopback" || scenario === "redirect";
  return capabilities?.elicitation?.url != null &&
    capabilities?._meta?.["user-colocated"] === false &&
    (!needsForwarding || capabilities?._meta?.["loopback-ports"] === true);
}

/** Runs one authentication request and closes its resources before returning. */
export async function authenticate(
  context: AgentRequestContext<AuthenticateRequest>,
  options: AgentOptions,
): Promise<void> {
  if (context.params.methodId !== options.scenario) {
    throw RequestError.invalidParams(undefined, "Unknown authentication method.");
  }

  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = AbortSignal.any([context.signal, timeout]);
  let attempt: AuthAttempt | undefined;

  try {
    // All callback listeners must be ready before the client receives their ports.
    attempt = await prepareAttempt(options.scenario, options.issuer, signal, options.loopbackHost);
    signal.throwIfAborted();

    const elicitationId = randomUUID();
    const elicitation: CreateElicitationRequest = {
      mode: "url",
      requestId: context.requestId,
      elicitationId,
      message: attempt.message,
      url: attempt.url,
    };

    // Device omits port metadata. Other scenarios declare an array, even when it is empty.
    if (options.scenario !== "device") {
      elicitation._meta = { "loopback-ports": attempt.ports };
    }

    const response = await context.client.request("elicitation/create", elicitation, {
      cancellationSignal: signal,
      stopWaitingOnCancel: true,
    });

    if (response.action !== "accept") {
      throw RequestError.requestCancelled(undefined, "The client declined or cancelled sign-in.");
    }

    // Acceptance opens the browser flow. It does not confirm authentication.
    await attempt.waitForApproval(signal);
    signal.throwIfAborted();
    await context.client.notify("elicitation/complete", { elicitationId });
  } catch (error) {
    if (context.signal.aborted) {
      throw RequestError.requestCancelled();
    }
    if (timeout.aborted) {
      throw new RequestError(-32000, "The example sign-in timed out.");
    }
    throw error;
  } finally {
    await cleanup(() => attempt?.close());
  }

  if (context.signal.aborted) {
    throw RequestError.requestCancelled();
  }
}
