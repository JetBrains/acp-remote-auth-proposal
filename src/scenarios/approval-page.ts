import { loopbackOrigin } from "../loopback.js";
import { waitFor } from "../cancellation.js";
import { listen, requestUrl, sendJson, sendPage } from "../http.js";

interface ApprovalPageOptions {
  host: string;
  path: string;
  nonce: string;
  title: string;
  canOpen?: () => boolean;
}

/** Keeps the final page open until its approval response has been sent. */
export async function startApprovalPage(options: ApprovalPageOptions) {
  const approval = Promise.withResolvers<void>();
  const server = await listen((request, response) => {
    const url = requestUrl(request);
    const validUrl = url.pathname === options.path && url.searchParams.get("nonce") === options.nonce;
    const allowed = options.canOpen?.() ?? true;
    if (!validUrl || !allowed) {
      return sendJson(response, { error: "Unknown login page." }, 404);
    }

    if (request.method === "GET") {
      return sendPage(response, options.title, `${options.path}?nonce=${options.nonce}`);
    }
    if (request.method === "POST") {
      // Do not close the listener before the browser receives the final page.
      response.once("finish", () => approval.resolve());
      return sendPage(response, "Sign-in complete");
    }
    sendJson(response, { error: "Method not allowed." }, 405);
  }, options.host);

  return {
    url: `${loopbackOrigin(server.address)}${options.path}?nonce=${options.nonce}`,
    address: server.address,
    waitForApproval: (signal: AbortSignal) => waitFor(approval.promise, signal),
    close: () => server.close(),
  };
}
