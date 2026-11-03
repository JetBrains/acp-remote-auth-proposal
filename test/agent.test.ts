import assert from "node:assert/strict";
import { test } from "node:test";
import { loopbackOrigin, type LoopbackEndpoint } from "../src/loopback.js";
import { scenarios } from "../src/scenarios.js";
import { startExample } from "./support/harness.js";

const authRequired = -32000;
const requestCancelled = -32800;
const invalidRequest = -32600;

async function visitPage(url: string, method = "GET", redirect: "follow" | "manual" = "follow") {
  return fetch(url, { method, redirect, signal: AbortSignal.timeout(2_000) });
}

async function assertPageClosed(url: string): Promise<void> {
  await assert.rejects(visitPage(url));
}

function hasErrorCode(expected: number) {
  return (error: unknown) => typeof error === "object" &&
    error !== null && "code" in error && error.code === expected;
}

async function completeRedirectFlow(approval: Response, endpoints: LoopbackEndpoint[]): Promise<void> {
  assert.equal(approval.status, 303);
  const callback = approval.headers.get("location");
  assert(callback);
  assert(endpoints.some(endpoint => loopbackOrigin(endpoint) === new URL(callback).origin));

  const invalidCallback = new URL(callback);
  invalidCallback.searchParams.set("state", "wrong");
  assert.equal((await visitPage(invalidCallback.href)).status, 400);

  const redirected = await visitPage(callback, "GET", "manual");
  assert.equal(redirected.status, 303);
  const licensePage = redirected.headers.get("location");
  assert(licensePage);
  assert(endpoints.some(endpoint => loopbackOrigin(endpoint) === new URL(licensePage).origin));
  assert.equal((await visitPage(licensePage)).status, 200);

  const completed = await visitPage(licensePage, "POST");
  assert.match(await completed.text(), /Sign-in complete/);
}

for (const scenario of scenarios) {
  test(`${scenario}: real stdio, HTTP, completion, and a prompt`, { timeout: 10_000 }, async test => {
    const example = await startExample(test, scenario);
    const agent = example.connection.agent;
    assert.equal(example.info.agentInfo?.name, "acp-remote-auth-example");
    await assert.rejects(
      agent.request("session/new", { cwd: process.cwd(), mcpServers: [] }),
      hasErrorCode(authRequired),
    );

    const authentication = agent.request("authenticate", { methodId: scenario });
    const { params, answer } = await example.elicitations.next();
    const authRequest = example.outgoing.find(message => "method" in message && message.method === "authenticate");
    assert(authRequest && "id" in authRequest);
    assert("requestId" in params);
    assert.equal(params.requestId, authRequest.id);

    const endpoints = (params._meta?.["loopback-endpoints"] ?? []) as LoopbackEndpoint[];
    const expectedPortCount = scenario === "loopback" ? 1 : scenario === "redirect" ? 2 : 0;
    assert.equal(endpoints.length, expectedPortCount);
    assert.equal(params._meta === undefined, scenario === "device");
    if (scenario === "device") {
      assert.match(params.message, /[A-F0-9]{8}/);
    }

    const page = await visitPage(params.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Complete sign-in/);
    answer({ action: "accept" });

    const approval = await visitPage(params.url, "POST", scenario === "redirect" ? "manual" : "follow");
    if (scenario === "redirect") {
      await completeRedirectFlow(approval, endpoints);
    } else {
      assert.equal(approval.status, 200);
    }
    await authentication;
    assert.deepEqual(example.completions, [params.elicitationId]);
    for (const endpoint of endpoints) {
      await assertPageClosed(`${loopbackOrigin(endpoint)}/`);
    }

    const session = await agent.buildSession(process.cwd()).start();
    await session.prompt("Hello");
    assert.match(await session.readText(), /Authentication succeeded/);
    session.dispose();
    assert.equal(example.stderr(), "");
  });
}

for (const action of ["decline", "cancel"]) {
  test(`${action} closes the page and permits a fresh retry`, { timeout: 10_000 }, async test => {
    const example = await startExample(test, "loopback");
    const agent = example.connection.agent;
    const authentication = agent.request("authenticate", { methodId: "loopback" });
    const rejected = assert.rejects(authentication, hasErrorCode(requestCancelled));

    const first = await example.elicitations.next();
    first.answer({ action });
    await rejected;
    await assertPageClosed(first.params.url);

    const retry = agent.request("authenticate", { methodId: "loopback" });
    const next = await example.elicitations.next();
    assert.notEqual(next.params.elicitationId, first.params.elicitationId);
    assert.notEqual(next.params.url, first.params.url);
    next.answer({ action: "accept" });
    await visitPage(next.params.url, "POST");
    await retry;
  });
}

for (const scenario of scenarios) {
  for (const accepted of [false, true]) {
    const phase = accepted ? "after" : "before";
    test(`${scenario}: request cancellation ${phase} elicitation acceptance`, { timeout: 10_000 }, async test => {
      const example = await startExample(test, scenario);
      const agent = example.connection.agent;
      const controller = new AbortController();
      const authentication = agent.request("authenticate", { methodId: scenario }, {
        cancellationSignal: controller.signal,
      });
      const rejected = assert.rejects(authentication, hasErrorCode(requestCancelled));

      const request = await example.elicitations.next();
      if (accepted) {
        request.answer({ action: "accept" });
        await example.acceptances.next();
      }
      controller.abort();
      await rejected;

      if (scenario === "loopback") {
        await assertPageClosed(request.params.url);
      } else {
        assert.equal((await visitPage(request.params.url)).status, 404);
      }
      const endpoints = (request.params._meta?.["loopback-endpoints"] ?? []) as LoopbackEndpoint[];
      for (const endpoint of endpoints) {
        await assertPageClosed(`${loopbackOrigin(endpoint)}/`);
      }
      await assert.rejects(
        agent.request("session/new", { cwd: process.cwd(), mcpServers: [] }),
        hasErrorCode(authRequired),
      );
      assert.deepEqual(example.completions, []);
    });
  }
}

test("concurrent attempts retain distinct request identities", { timeout: 10_000 }, async test => {
  const example = await startExample(test, "loopback");
  const agent = example.connection.agent;
  const firstAuth = agent.request("authenticate", { methodId: "loopback" });
  const rejected = assert.rejects(firstAuth, hasErrorCode(requestCancelled));
  const first = await example.elicitations.next();

  const secondAuth = agent.request("authenticate", { methodId: "loopback" });
  const second = await example.elicitations.next();
  assert("requestId" in first.params && "requestId" in second.params);
  assert.notEqual(first.params.requestId, second.params.requestId);

  first.answer({ action: "cancel" });
  await rejected;
  second.answer({ action: "accept" });
  await visitPage(second.params.url, "POST");
  await secondAuth;
});

test("timeout closes an accepted login", { timeout: 10_000 }, async test => {
  const example = await startExample(test, "loopback", 300);
  const authentication = example.connection.agent.request("authenticate", { methodId: "loopback" });
  const rejected = assert.rejects(
    authentication,
    (error: unknown) => error instanceof Error && /timed out/.test(error.message),
  );
  const request = await example.elicitations.next();
  request.answer({ action: "accept" });
  await rejected;
  await assertPageClosed(request.params.url);
});

test("disconnect releases active listeners", { timeout: 10_000 }, async test => {
  const example = await startExample(test, "loopback");
  const authentication = example.connection.agent.request("authenticate", { methodId: "loopback" });
  const rejected = assert.rejects(authentication);
  const request = await example.elicitations.next();
  request.answer({ action: "accept" });
  await example.close();
  await rejected;
  await assertPageClosed(request.params.url);
});

const unsupportedCapabilities = [
  {},
  { elicitation: { url: {} } },
  { elicitation: { url: {} }, _meta: { "user-colocated": true } },
];
for (const capabilities of unsupportedCapabilities) {
  test(`remote auth requires the advertised capabilities: ${JSON.stringify(capabilities)}`, { timeout: 10_000 }, async test => {
    const example = await startExample(test, "loopback", 5_000, capabilities);
    assert.deepEqual(example.info.authMethods, []);
    await assert.rejects(
      example.connection.agent.request("authenticate", { methodId: "loopback" }),
      hasErrorCode(invalidRequest),
    );
  });
}
