# Proposal: Browser Authentication for Remote ACP Agents

Status: Draft for agent vendors
Date: 2026-11-19

## The proposal

The user opens a project in their IDE, chooses an agent, and clicks Sign in.
They expect a browser tab to open on their laptop so they can sign in and return to their work.

With remote development, the agent may run in a container or on a development server.
The user's IDE and browser run on their laptop.
The agent tries to open a browser on the remote machine, or waits for a callback that the user's browser cannot reach.
A routine sign-in becomes a manual setup task: finding a URL in logs, copying it into a browser, or configuring port forwarding.

We propose that the agent send the sign-in URL and any required loopback ports to the IDE through ACP.
The IDE opens the URL in the user's browser and forwards connections to those ports on the remote machine.
The user completes sign-in in their browser, and the agent reports the result through ACP.

We ask vendors to expose their existing browser authentication flow through ACP:

1. Report the sign-in URL and any required loopback ports.
2. Keep the authentication request active while the user signs in.
3. Report the result and handle cancellation through ACP.

JetBrains will implement the client support: opening the user's browser, forwarding the declared ports, and managing those connections.
Vendors keep their existing identity provider integration and credential handling.

The examples below use ACP v1 URL elicitation, as supported by TypeScript SDK 2.4.0.
`user-colocated` and `loopback-ports` are proposed [`_meta` extensions][ACP extensibility].

## When to use this flow

The agent receives the client capabilities in the `initialize` request:

```json
{
  "clientCapabilities": {
    "elicitation": { "url": {} },
    "_meta": {
      "user-colocated": false,
      "loopback-ports": true
    }
  }
}
```

When the agent receives `elicitation.url` and `user-colocated: false` from a client, it sends the browser flow through ACP.
If the flow needs loopback forwarding, the agent also requires `loopback-ports: true`.
This capability confirms that the client understands the port format and forwarding rules below.

The authentication sequence is:

1. The agent sends the sign-in URL and required ports through an ACP URL elicitation request during `authenticate`.
2. The client opens the user's browser and forwards connections to the declared ports.
3. The agent waits for authentication to finish, then returns the result to the client.

## What vendors need to implement

The proposal builds on the agent's existing authentication method and `authenticate` handler.
The changes below let the client open the browser for that flow.

### 1. Send the sign-in URL and ports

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
    "_meta": { "loopback-ports": [53682] }
  }
}
```

| Field | What to provide |
| --- | --- |
| `requestId` | The exact ID of the active `authenticate` request. In this example, it is `3`. |
| `elicitationId` | A unique identifier for this browser interaction. |
| `url` | The initial URL the user needs to open, such as a provider authorization URL or an agent sign-in page. |
| `message` | Instructions for the user, including a verification code when required. |
| `_meta["loopback-ports"]` | A JSON array of the loopback ports needed during this attempt, such as `[53682]`. |

Report the assigned TCP ports as JSON integers from 1 to 65535. List each port once.
Include the callback port and any ports for later pages, such as account selection, license approval, or confirmation.
For example, a callback on port `53682` followed by a license page on port `53683` requires `[53682, 53683]`.

Agent listeners and their browser URLs must use only `127.0.0.1` or `::1`.
Use brackets around IPv6 in URLs, for example `http://[::1]:53682/callback`.
`localhost`, wildcard addresses, and other loopback addresses are outside this contract.
This restriction applies to agent listeners. The initial sign-in URL can point to an external identity provider.
For a flow with no loopback listeners, use an empty array or omit the metadata.
Delegate browser opening to the client for this flow.

JetBrains will implement these client rules:

- Prepare IPv4 and IPv6 loopback forwarding for each declared port before opening the browser or returning `accept`.
- Forward `127.0.0.1:port` to `127.0.0.1:port` on the agent machine.
- Forward `[::1]:port` to `[::1]:port` on the agent machine.
- Preserve the address family and port. Use these fixed mappings without hostname resolution or address probing.
- Return a JSON-RPC error with code `-32602` (Invalid params) for invalid ports.

If forwarding setup fails, the client returns a JSON-RPC error for `elicitation/create` with code `-32603` (Internal error).
The message explains the cause, for example: "Cannot forward local port 53682: port already in use."
The client displays the failure to the user and releases any forwarding connections already prepared.
The agent ends the authentication attempt with an error and releases its listeners and polling tasks.
This response reports a client failure. The `decline` and `cancel` actions describe the user's choices.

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
- If a retry resumes a pending provider flow, report its current URL and complete port list again.

## How this applies to your authentication flow

| Existing flow | URL to report | Ports to report |
| --- | --- | --- |
| Agent-hosted sign-in page | The sign-in page URL | The page's port and any later loopback ports |
| Provider redirects to an agent callback | The provider authorization URL | The callback port and any later loopback ports |
| Browser approval with agent polling | The provider approval URL | Empty list |
| Device authorization | The verification URL, with the user code in `message` | Empty list or omitted metadata |

For [OAuth device authorization][RFC 8628], use `verification_uri_complete` when available. Otherwise, use `verification_uri`.
Include `user_code` in the message in both cases. Continue polling according to your provider's device authorization rules.

All these flows use the same ACP interaction. Choose the flow your identity provider supports for your application.

## Reference implementation

The [TypeScript mock agent](../README.md) demonstrates the vendor-side changes with simulated authentication.
Its `loopback`, `redirect`, `device`, and `polling` scenarios correspond to the flows above.
Start with [`src/authentication.ts`](../src/authentication.ts) to see the request, completion, cancellation, and cleanup sequence.

The mock reports ports from its running listeners. Set `--loopback-host` to `127.0.0.1` or `::1` to choose the listener address.

[RFC 8628]: https://datatracker.ietf.org/doc/html/rfc8628
[URL elicitation]: https://agentclientprotocol.com/rfds/elicitation
[ACP extensibility]: https://agentclientprotocol.com/protocol/extensibility
