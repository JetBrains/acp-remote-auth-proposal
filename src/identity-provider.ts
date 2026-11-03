import { randomUUID } from "node:crypto";
import { isLoopbackHost } from "./loopback.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isRecord,
  listen,
  readJson,
  requestUrl,
  sendJson,
  sendPage,
  sendRedirect,
  type HttpServer,
} from "./http.js";

type LoginKind = "device" | "polling" | "redirect";

interface Login {
  kind: LoginKind;
  secret: string;
  userCode: string;
  redirectUri: string | undefined;
  approved: boolean;
  expiresAt: number;
}

function isLoginKind(value: unknown): value is LoginKind {
  return value === "device" || value === "polling" || value === "redirect";
}

function parseCallback(value: unknown): string {
  const url = new URL(String(value));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const isLoopback = url.protocol === "http:" && isLoopbackHost(host) && url.port !== "";
  const hasState = url.searchParams.getAll("state").length === 1 && Boolean(url.searchParams.get("state"));
  const hasExtraFields = url.username || url.password || url.hash;
  if (!isLoopback || url.pathname !== "/callback" || !hasState || hasExtraFields) {
    throw new Error("Expected a loopback callback with one state value.");
  }
  return url.href;
}

async function createAttempt(
  request: IncomingMessage,
  response: ServerResponse,
  logins: Map<string, Login>,
): Promise<void> {
  const body = await readJson(request);
  if (!isRecord(body) || !isLoginKind(body.kind)) {
    return sendJson(response, { error: "Unknown login kind." }, 400);
  }

  let redirectUri: string | undefined;
  if (body.kind === "redirect") {
    try {
      redirectUri = parseCallback(body.redirectUri);
    } catch {
      return sendJson(response, { error: "Expected a loopback callback with one state value." }, 400);
    }
  }
  if (logins.size >= 1000) {
    return sendJson(response, { error: "Too many active attempts." }, 429);
  }

  const id = randomUUID();
  const login: Login = {
    kind: body.kind,
    secret: randomUUID(),
    userCode: randomUUID().slice(0, 8).toUpperCase(),
    redirectUri,
    approved: false,
    expiresAt: Date.now() + 300_000,
  };
  logins.set(id, login);
  const path = `/verify/${id}`;
  sendJson(response, {
    id,
    secret: login.secret,
    userCode: login.userCode,
    path: login.kind === "device" ? `${path}?user_code=${login.userCode}` : path,
  }, 201);
}

function handleAgentRequest(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
  login: Login,
  logins: Map<string, Login>,
): void {
  if (request.headers.authorization !== `Bearer ${login.secret}`) {
    return sendJson(response, { error: "Unauthorized." }, 401);
  }
  if (request.method === "DELETE") {
    logins.delete(id);
    return sendJson(response, {});
  }
  if (request.method === "GET") {
    return sendJson(response, { approved: login.approved });
  }
  sendJson(response, { error: "Method not allowed." }, 405);
}

function handleBrowserRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  id: string,
  login: Login,
): void {
  if (login.kind === "device" && url.searchParams.get("user_code") !== login.userCode) {
    return sendJson(response, { error: "Incorrect device code." }, 400);
  }
  if (request.method === "GET") {
    const instruction = login.kind === "device"
      ? `Your code is ${login.userCode}.`
      : "Approve this example login.";
    return sendPage(response, "Example identity provider", url.pathname + url.search, instruction);
  }
  if (request.method === "POST") {
    login.approved = true;
    if (login.redirectUri) {
      const callback = new URL(login.redirectUri);
      callback.searchParams.set("code", id);
      return sendRedirect(response, callback.href);
    }
    return sendPage(response, "Sign-in approved");
  }
  sendJson(response, { error: "Method not allowed." }, 405);
}

/** Runs a synthetic identity provider. It issues no real credentials. */
export async function startIdentityProvider(host = "127.0.0.1", port = 0): Promise<HttpServer> {
  const logins = new Map<string, Login>();

  return listen(async (request, response) => {
    for (const [id, login] of logins) {
      if (login.expiresAt <= Date.now()) {
        logins.delete(id);
      }
    }

    const url = requestUrl(request);
    if (request.method === "POST" && url.pathname === "/attempts") {
      return createAttempt(request, response, logins);
    }

    const route = /^\/(attempts|verify)\/([a-f0-9-]+)$/.exec(url.pathname);
    const id = route?.[2];
    const login = id ? logins.get(id) : undefined;
    if (!route || !id || !login) {
      return sendJson(response, { error: "Unknown or expired attempt." }, 404);
    }

    if (route[1] === "attempts") {
      return handleAgentRequest(request, response, id, login, logins);
    }
    handleBrowserRequest(request, response, url, id, login);
  }, host, port);
}
