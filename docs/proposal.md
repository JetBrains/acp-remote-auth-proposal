# Proposal: Browser Authentication for Remote ACP Agents

Status: Draft for agent vendors
Date: 2026-11-17

## The proposal

The user opens a project in their IDE, chooses an agent, and clicks Sign in.
They expect a browser tab to open on their laptop so they can sign in and return to their work.

With remote development, the agent may run in a container or on a development server.
The user's IDE and browser run on their laptop.
The agent tries to open a browser on the remote machine, or waits for a callback that the user's browser cannot reach.
A routine sign-in becomes a manual setup task: finding a URL in logs, copying it into a browser, or configuring port forwarding.

We propose that the agent send the sign-in URL and the addresses and ports of any required listeners to the IDE through ACP.
The IDE opens the URL in the user's browser and forwards connections to those ports on the remote machine.
The user completes sign-in in their browser, and the agent reports the result through ACP.

We ask vendors to expose their existing browser authentication flow through ACP:

1. Report the sign-in URL and any required loopback endpoints, each with a host and port.
2. Keep the authentication request active while the user signs in.
3. Report the result and handle cancellation through ACP.

JetBrains will implement the client support: opening the user's browser, forwarding the declared ports, and managing those connections.
Vendors keep their existing identity provider integration and credential handling.

The examples below use ACP v1 URL elicitation, as supported by TypeScript SDK 2.4.0.
`user-colocated` and `loopback-endpoints` are proposed [`_meta` extensions][ACP extensibility].

## When to use this flow

The agent receives the client capabilities in the `initialize` request:

```json
{
  "clientCapabilities": {
    "elicitation": { "url": {} },
    "_meta": {
      "user-colocated": false,
      "loopback-endpoints": true
    }
  }
}
```

When the agent receives `elicitation.url` and `user-colocated: false` from a client, it sends the browser flow through ACP.
If the flow needs loopback forwarding, the agent also requires `loopback-endpoints: true`.
This capability confirms that the client understands the endpoint format and forwarding rules below.

The authentication sequence is:

1. The agent sends the sign-in URL and required endpoints through an ACP URL elicitation request during `authenticate`.
2. The client opens the user's browser and forwards connections to the declared ports.
3. The agent waits for authentication to finish, then returns the result to the client.

## What vendors need to implement

The proposal builds on the agent's existing authentication method and `authenticate` handler.
The changes below let the client open the browser for that flow.

### 1. Send the sign-in URL and endpoints

Start your authentication flow. If it uses loopback listeners, wait until all required listeners accept connections.
Then send a request-scoped [URL elicitation]:

```json
{
  "jsonrpc": "2.0",
  "id": 42,
  "method": "elicitation/create",
  "params": {
    "mode": "url",
    "requestId": 3,
    "elicitationId": "browser-9c1e",
    "url": "http://127.0.0.1:53682/signin?nonce=example",
    "message": "Sign in to Example in your browser.",
    "_meta": {
      "loopback-endpoints": [
        { "host": "127.0.0.1", "port": 53682 }
      ]
    }
  }
}
```

| Field | What to provide |
| --- | --- |
| `requestId` | The exact ID of the active `authenticate` request. In this example, it is `3`. |
| `elicitationId` | A unique identifier for this browser interaction. |
| `url` | The initial URL the user needs to open, such as a provider authorization URL or an agent sign-in page. |
| `message` | Instructions for the user, including a verification code when required. |
| `_meta["loopback-endpoints"]` | The exact loopback destinations needed during this attempt, as `{ "host": "127.0.0.1", "port": 53682 }` objects. |

For each listener, report:

- `host`: the literal loopback IP address where the client must connect on the agent machine.
  Use an IPv4 address in `127.0.0.0/8`, or `::1` for IPv6. Write IPv6 without brackets in this field.
- `port`: the assigned TCP port, as a JSON integer from 1 to 65535.

Read these values after the listener starts. For a wildcard listener, report a concrete loopback address that reaches it.
Each port has one destination per attempt. List each endpoint once.
Include the callback listener and any listeners for later pages, such as account selection, license approval, or confirmation.
For example, a callback and a later license page require two entries:

```json
"loopback-endpoints": [
  { "host": "127.0.0.1", "port": 53682 },
  { "host": "::1", "port": 53683 }
]
```

Pass the existing sign-in URL unchanged. It can point to the provider or an agent page.
For a flow with no loopback listeners, use an empty array or omit the metadata.
Delegate browser opening to the client for this flow.

JetBrains will implement these client rules:

- Prepare forwarding before opening the browser. Preserve the declared port numbers.
- Forward each port to its exact declared `host` on the agent machine.
- Accept local browser connections on the declared host and the standard loopback addresses supported by the client machine, at that port.
  These addresses include `127.0.0.1` and `::1`. All connections forward to the declared destination, including connections from URLs that use `localhost`.
  The client does not resolve `localhost` on the agent machine.
- Reject invalid endpoints, conflicting destinations for one port, or failed forwarding setup. Report the failure and release any connections already prepared.

### 2. Complete authentication

The client answers the elicitation with an action:

```json
{
  "jsonrpc": "2.0",
  "id": 42,
  "result": { "action": "accept" }
}
```

After `accept`, keep the `authenticate` request pending while your agent waits for the callback or polls the provider.
Acceptance confirms that the client presented the browser flow. Authentication succeeds when your agent verifies the provider's result.

On success, send `elicitation/complete` with the same `elicitationId`, then return a successful `authenticate` response.
On failure or expiry, return an authentication error with a useful message.
Set a finite timeout for each attempt.
Release the attempt's listeners and polling tasks when the attempt ends.

If your agent serves a confirmation page, finish writing that response before reporting success.
Make the final page self-contained so it remains visible after the listeners close.
Our client will allow pending responses to finish when it closes the forwarding connections.

### 3. Handle cancellation and retry

- If the elicitation response is `decline` or `cancel`, stop the flow and end authentication with an error.
- Handle `$/cancel_request` for the owning `authenticate` request, including cancellation after elicitation acceptance.
- Stop polling and release listeners when the request is cancelled, expires, or the ACP connection closes.
- Send a new elicitation for every retry, using the new authentication request ID and a new elicitation ID.
- If a retry resumes a pending provider flow, report its current URL and complete endpoint list again.

## How this applies to your authentication flow

| Existing flow | URL to report | Endpoints to report |
| --- | --- | --- |
| Agent-hosted sign-in page | The sign-in page URL | The page's listener and any later loopback listeners |
| Provider redirects to an agent callback | The provider authorization URL | The callback listener and any later loopback listeners |
| Browser approval with agent polling | The provider approval URL | Empty list |
| Device authorization | The verification URL, with the user code in `message` | Empty list or omitted metadata |

For [OAuth device authorization][RFC 8628], use `verification_uri_complete` when available. Otherwise, use `verification_uri`.
Include `user_code` in the message in both cases. Continue polling according to your provider's device authorization rules.

All these flows use the same ACP interaction. Choose the flow your identity provider supports for your application.

## Reference implementation

The [TypeScript mock agent](../README.md) demonstrates the vendor-side changes with simulated authentication.
Its `loopback`, `redirect`, `device`, and `polling` scenarios correspond to the flows above.
Start with [`src/authentication.ts`](../src/authentication.ts) to see the request, completion, cancellation, and cleanup sequence.

The mock reports addresses from its running listeners and supports IPv4 and IPv6 through `--loopback-host`.

[RFC 8628]: https://datatracker.ietf.org/doc/html/rfc8628
[URL elicitation]: https://agentclientprotocol.com/rfds/elicitation
[ACP extensibility]: https://agentclientprotocol.com/protocol/extensibility
