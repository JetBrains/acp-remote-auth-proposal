import { randomUUID } from "node:crypto";
import { cleanup } from "../cleanup.js";
import { loopbackOrigin } from "../loopback.js";
import { listen, requestUrl, sendJson, sendRedirect, type HttpServer } from "../http.js";
import { createLogin, removeLogin, type ProviderLogin } from "../identity-provider-client.js";
import type { AuthAttempt } from "../scenarios.js";
import { startApprovalPage } from "./approval-page.js";

function isValidCallback(url: URL, state: string, login: ProviderLogin | undefined): boolean {
  return url.pathname === "/callback" &&
    url.searchParams.getAll("state").length === 1 &&
    url.searchParams.get("state") === state &&
    url.searchParams.getAll("code").length === 1 &&
    login !== undefined &&
    url.searchParams.get("code") === login.id;
}

/** The provider redirects through an agent callback to a separate license page. */
export async function prepareRedirectAttempt(issuer: string, signal: AbortSignal, host: string): Promise<AuthAttempt> {
  const state = randomUUID();
  const servers: HttpServer[] = [];
  let login: ProviderLogin | undefined;
  let callbackVisited = false;

  async function close(): Promise<void> {
    await cleanup(
      ...servers.map(server => () => server.close()),
      () => login ? removeLogin(issuer, login) : undefined,
    );
  }

  try {
    const licensePage = await startApprovalPage({
      host,
      path: "/license",
      nonce: state,
      title: "Example license selection",
      canOpen: () => callbackVisited,
    });
    servers.push(licensePage);

    const callback = await listen((request, response) => {
      const url = requestUrl(request);
      if (request.method !== "GET" || !isValidCallback(url, state, login)) {
        return sendJson(response, { error: "Invalid example callback." }, 400);
      }
      callbackVisited = true;
      sendRedirect(response, licensePage.url);
    }, host);
    servers.push(callback);

    const redirectUri = `${loopbackOrigin(callback.address)}/callback?state=${state}`;
    login = await createLogin(issuer, "redirect", signal, redirectUri);

    return {
      url: new URL(login.path, issuer).href,
      ports: [licensePage.address.port, callback.address.port],
      message: "Approve the login, then complete the license page.",
      waitForApproval: licensePage.waitForApproval,
      close,
    };
  } catch (error) {
    // Setup can fail before the authentication handler receives this attempt.
    await close();
    throw error;
  }
}
