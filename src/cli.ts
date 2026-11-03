import { parseArgs } from "node:util";
import { isLoopbackHost } from "./loopback.js";
import { runAgent } from "./agent-process.js";
import type { AgentOptions } from "./authentication.js";
import { runDemo } from "./demo.js";
import { startIdentityProvider } from "./identity-provider.js";
import { isScenario } from "./scenarios.js";

const help = `ACP remote auth example

node dist/src/cli.js agent [--scenario loopback|redirect|device|polling] [--issuer URL] [--timeout-ms 120000] [--loopback-host 127.0.0.1|::1]
node dist/src/cli.js identity-provider [--host 127.0.0.1] [--port 8787]
node dist/src/cli.js demo [--scenario loopback|redirect|device|polling] [--issuer URL] [--timeout-ms 120000] [--loopback-host 127.0.0.1|::1]

The agent uses standard input and output for ACP only.
The demo prints a URL for you to open. It tests a local process and does not forward remote ports.
All scenarios except loopback require the example identity provider.
`;

function parseInteger(value: string, name: string, min: number, max: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return number;
}

function validateIssuer(issuer: string): void {
  const url = new URL(issuer);
  const isHttp = url.protocol === "http:" || url.protocol === "https:";
  const hasExtraFields = url.username || url.password || url.search || url.hash || url.pathname !== "/";
  if (!isHttp || hasExtraFields) {
    throw new Error("issuer must be an HTTP(S) origin without credentials, a path, a query, or a fragment.");
  }
}

function waitForShutdown(): Promise<void> {
  return new Promise(resolve => {
    const stop = () => {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

async function runIdentityProvider(host: string, port: number): Promise<void> {
  const server = await startIdentityProvider(host, port);
  console.log(`Example identity provider listening on ${host}:${server.address.port}`);
  await waitForShutdown();
  await server.close();
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      scenario: { type: "string" },
      issuer: { type: "string" },
      "timeout-ms": { type: "string" },
      "loopback-host": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(help);
    return;
  }

  const command = positionals[0];
  const validCommand = command === "agent" || command === "identity-provider" || command === "demo";
  if (positionals.length !== 1 || !validCommand) {
    throw new Error("Expected agent, identity-provider, or demo. Use --help for usage.");
  }

  if (command === "identity-provider") {
    if (values.scenario || values.issuer || values["timeout-ms"] || values["loopback-host"]) {
      throw new Error("Agent options do not apply to the identity provider.");
    }
    const host = values.host ?? "127.0.0.1";
    const port = parseInteger(values.port ?? "8787", "port", 0, 65535);
    await runIdentityProvider(host, port);
    return;
  }

  if (values.host || values.port) {
    throw new Error("Listener options apply only to the identity provider.");
  }
  const scenario = values.scenario ?? "loopback";
  if (!isScenario(scenario)) {
    throw new Error(`Unknown scenario: ${scenario}`);
  }
  if (scenario !== "loopback" && !values.issuer) {
    throw new Error(`${scenario} requires --issuer.`);
  }
  if (values.issuer) {
    validateIssuer(values.issuer);
  }

  const loopbackHost = values["loopback-host"] ?? "127.0.0.1";
  if (!isLoopbackHost(loopbackHost)) {
    throw new Error("loopback-host must be a literal IPv4 loopback address or ::1.");
  }

  const options: AgentOptions = {
    scenario,
    loopbackHost,
    timeoutMs: parseInteger(values["timeout-ms"] ?? "120000", "timeout-ms", 1, 600000),
    ...(values.issuer ? { issuer: values.issuer } : {}),
  };
  if (command === "demo") {
    await runDemo(options);
  } else {
    await runAgent(options);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
