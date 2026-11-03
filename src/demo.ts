import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { client, CreateElicitationRequest, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { AgentOptions } from "./authentication.js";

/** Exercises ACP locally. It provides no remote forwarding. */
export async function runDemo(options: AgentOptions): Promise<void> {
  const args = [
    fileURLToPath(new URL("./cli.js", import.meta.url)),
    "agent",
    "--scenario", options.scenario,
    "--timeout-ms", String(options.timeoutMs),
    ...(options.loopbackHost ? ["--loopback-host", options.loopbackHost] : []),
    ...(options.issuer ? ["--issuer", options.issuer] : []),
  ];
  const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const app = client().onRequest("elicitation/create", ({ params }) => {
    if (!CreateElicitationRequest.isUrl(params)) {
      return { action: "cancel" };
    }
    console.log(params.message);
    console.log(`Open this URL: ${params.url}`);
    console.log(`Declared loopback endpoints: ${JSON.stringify(params._meta?.["loopback-endpoints"] ?? [])}`);
    return { action: "accept" };
  });

  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const connection = app.connect(stream);
  const stop = () => connection.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await connection.agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        elicitation: { url: {} },
        _meta: { "user-colocated": false, "loopback-endpoints": true },
      },
    });
    await connection.agent.request("authenticate", { methodId: options.scenario });

    const session = await connection.agent.buildSession(process.cwd()).start();
    try {
      await session.prompt("Confirm authentication.");
      console.log(await session.readText());
    } finally {
      session.dispose();
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    connection.close();
    child.stdin.end();

    // Allow normal cleanup before forcing a stuck child to exit.
    const killTimeout = setTimeout(() => child.kill("SIGKILL"), 3_000);
    try {
      await exited;
    } finally {
      clearTimeout(killTimeout);
    }
  }
}
