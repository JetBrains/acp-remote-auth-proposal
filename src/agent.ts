import { randomUUID } from "node:crypto";
import { agent, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import { authenticate, supportsRemoteAuth, type AgentOptions } from "./authentication.js";

/** Creates one ACP v1 connection. Authentication lasts only for this process. */
export function createAuthAgent(options: AgentOptions) {
  let remoteAuthSupported = false;
  let authenticated = false;
  const sessions = new Set<string>();
  const pendingAuthentication = new Set<Promise<void>>();

  const app = agent({ name: "ACP remote auth example" })
    .onRequest("initialize", ({ params }) => {
      remoteAuthSupported = supportsRemoteAuth(params.clientCapabilities, options.scenario);
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: "acp-remote-auth-example", version: "0.1.0" },
        agentCapabilities: {},
        authMethods: remoteAuthSupported
          ? [{ id: options.scenario, name: `Example: ${options.scenario}` }]
          : [],
      };
    })
    .onRequest("authenticate", async context => {
      if (!remoteAuthSupported) {
        throw RequestError.invalidRequest(undefined, "The client did not advertise the capabilities required by this authentication flow.");
      }

      const authentication = authenticate(context, options);
      pendingAuthentication.add(authentication);
      try {
        await authentication;
        authenticated = true;
        return {};
      } finally {
        pendingAuthentication.delete(authentication);
      }
    })
    .onRequest("session/new", () => {
      if (!authenticated) {
        throw RequestError.authRequired();
      }
      const sessionId = randomUUID();
      sessions.add(sessionId);
      return { sessionId };
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      if (!sessions.has(params.sessionId)) {
        throw RequestError.sessionNotFound(params.sessionId);
      }
      await client.notify("session/update", {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "Authentication succeeded. This example does not run a language model.",
          },
        },
      });
      return { stopReason: "end_turn" };
    })
    .onNotification("session/cancel", () => {});

  return {
    app,
    waitForCleanup: () => Promise.allSettled([...pendingAuthentication]),
  };
}
