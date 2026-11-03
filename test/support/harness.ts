import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import {
  client,
  CreateElicitationRequest,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AnyMessage,
  type ClientCapabilities,
  type CreateElicitationResponse,
} from "@agentclientprotocol/sdk";
import { startIdentityProvider } from "../../src/identity-provider.js";
import type { Scenario } from "../../src/scenarios.js";
import { waitFor } from "../../src/cancellation.js";

type UrlRequest = Extract<CreateElicitationRequest, { mode: "url" }>;

interface Elicitation {
  params: UrlRequest;
  answer(response: CreateElicitationResponse): void;
}

/** Retains events until the test is ready to inspect them. */
class Inbox<T> {
  private items: Array<{ value: T }> = [];
  private readers: Array<(item: T) => void> = [];

  push(item: T): void {
    const reader = this.readers.shift();
    if (reader) {
      reader(item);
    } else {
      this.items.push({ value: item });
    }
  }

  next(): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) {
      return Promise.resolve(item.value);
    }
    return new Promise(resolve => this.readers.push(resolve));
  }
}

const remoteCapabilities: ClientCapabilities = {
  elicitation: { url: {} },
  _meta: { "user-colocated": false, "loopback-endpoints": true },
};

/** Connects an SDK client to a real agent process and records the wire messages. */
export async function startExample(
  test: TestContext,
  scenario: Scenario,
  timeoutMs = 5_000,
  capabilities = remoteCapabilities,
) {
  let issuer: string | undefined;
  if (scenario !== "loopback") {
    const provider = await startIdentityProvider();
    issuer = `http://127.0.0.1:${provider.address.port}`;
    test.after(() => provider.close());
  }

  const args = [
    fileURLToPath(new URL("../../src/cli.js", import.meta.url)),
    "agent",
    "--scenario", scenario,
    "--timeout-ms", String(timeoutMs),
    ...(issuer ? ["--issuer", issuer] : []),
  ];
  const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => {
    stderr += chunk;
  });

  const elicitations = new Inbox<Elicitation>();
  const acceptances = new Inbox<void>();
  const completions: string[] = [];
  const outgoing: AnyMessage[] = [];
  const incoming: AnyMessage[] = [];
  const app = client()
    .onRequest("elicitation/create", async ({ params, signal }) => {
      assert(CreateElicitationRequest.isUrl(params));
      const answer = Promise.withResolvers<CreateElicitationResponse>();
      elicitations.push({ params, answer: answer.resolve });
      try {
        return await waitFor(answer.promise, signal);
      } catch {
        return { action: "cancel" };
      }
    })
    .onNotification("elicitation/complete", ({ params }) => {
      completions.push(params.elicitationId);
    });

  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const writer = stream.writable.getWriter();
  const connection = app.connect({
    readable: stream.readable.pipeThrough(new TransformStream({
      transform(message, controller) {
        incoming.push(message);
        controller.enqueue(message);
      },
    })),
    writable: new WritableStream({
      async write(message) {
        outgoing.push(message);
        await writer.write(message);
        // Tests can cancel after the acceptance reaches the transport.
        if (isAcceptance(message)) {
          acceptances.push(undefined);
        }
      },
    }),
  });

  async function close(): Promise<void> {
    connection.close();
    child.stdin.end();
    const killTimeout = setTimeout(() => child.kill("SIGKILL"), 3_000);
    try {
      await exited;
    } finally {
      clearTimeout(killTimeout);
    }
  }
  test.after(close);

  const info = await connection.agent.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: capabilities,
  });
  return {
    connection,
    info,
    elicitations,
    acceptances,
    completions,
    incoming,
    outgoing,
    close,
    stderr: () => stderr,
  };
}

function isAcceptance(message: AnyMessage): boolean {
  return "result" in message &&
    typeof message.result === "object" &&
    message.result !== null &&
    "action" in message.result &&
    message.result.action === "accept";
}
