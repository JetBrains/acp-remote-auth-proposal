import { isIP } from "node:net";

/** An exact forwarding destination on the agent machine. */
export type LoopbackEndpoint = {
  host: string;
  port: number;
};

export function isLoopbackHost(host: string): boolean {
  return (isIP(host) === 4 && host.startsWith("127.")) || host === "::1";
}

export function loopbackOrigin(endpoint: LoopbackEndpoint): string {
  if (!isLoopbackHost(endpoint.host)) {
    throw new Error("Expected a literal loopback address.");
  }
  const host = isIP(endpoint.host) === 6 ? `[${endpoint.host}]` : endpoint.host;
  return `http://${host}:${endpoint.port}`;
}
