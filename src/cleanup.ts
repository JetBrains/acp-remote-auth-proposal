/** Attempts every cleanup task and logs failures without changing the authentication result. */
export async function cleanup(...tasks: Array<() => void | Promise<void>>): Promise<void> {
  const results = await Promise.allSettled(tasks.map(async task => task()));
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Authentication cleanup failed:", result.reason);
    }
  }
}
