export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1";
}

/** Builds a browser URL for one of the protocol's two loopback addresses. */
export function loopbackOrigin(address: { host: string; port: number }): string {
  if (!isLoopbackHost(address.host)) {
    throw new Error("The listener host must be 127.0.0.1 or ::1.");
  }
  const host = address.host === "::1" ? "[::1]" : address.host;
  return `http://${host}:${address.port}`;
}
