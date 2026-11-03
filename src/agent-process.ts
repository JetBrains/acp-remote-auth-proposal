import { Readable, Writable } from "node:stream";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { createAuthAgent } from "./agent.js";
import type { AgentOptions } from "./authentication.js";

/** Reserves stdout for ACP and waits for authentication cleanup on disconnect. */
export async function runAgent(options: AgentOptions): Promise<void> {
  const example = createAuthAgent(options);
  const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
  const connection = example.app.connect(stream);
  const stop = () => connection.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await connection.closed;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await example.waitForCleanup();
    process.stdin.destroy();
  }
}
