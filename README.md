# ACP remote authentication example

A runnable companion to the [remote sign-in proposal](docs/proposal.md).
The agent reports authentication through ACP URL elicitation. It uses no browser interception, output parsing, or provider-specific adapter.

This is a protocol prototype. It simulates authentication and issues no real credentials.

## Build and test

Install Node.js 24 or later, then run:

```sh
npm ci
npm test
```

`npm ci` installs the versions recorded in `package-lock.json`.
The SDK is the only direct runtime dependency. TypeScript and the Node.js types are development dependencies.
Node.js supplies the HTTP server and test runner.

```sh
npm run check
npm run build
node dist/src/cli.js --help
```

## Connect an ACP client

Configure a custom agent with the following command and arguments:

```text
command: node
arguments: /absolute/path/acp-remote-auth-example/dist/src/cli.js agent --scenario loopback
```

Use the absolute path to Node.js if it is not on the client's execution PATH.
The agent reserves stdout for newline-delimited ACP messages. Errors use stderr.

Start sign-in from the ACP client. On the browser page, select **Complete sign-in**.
After authentication, send a prompt. The mock returns a fixed confirmation message.

To use an IPv6 listener, add `--loopback-host ::1` to the agent arguments. The default is `127.0.0.1`.
The browser URL uses `[::1]`. The `loopback-ports` metadata contains only port numbers.
Agent listeners accept only `127.0.0.1` or `::1`.

For loopback and redirect scenarios, the client must advertise:

```json
{
  "elicitation": { "url": {} },
  "_meta": {
    "user-colocated": false,
    "loopback-ports": true
  }
}
```

Without the required capabilities, this remote-only example advertises no authentication method.
Device and polling scenarios do not require the forwarding capability.
A real vendor should preserve its existing colocated authentication flow.

## Choose an authentication scenario

Set `--scenario` in the agent arguments:

| Scenario | Browser flow | Declared ports |
| --- | --- | --- |
| `loopback` | Local sign-in page | One |
| `redirect` | Identity provider → local callback → local license page | Two |
| `device` | Verification page with a user code; agent polls | No metadata |
| `polling` | Approval page; agent polls | Empty list |

For `redirect`, `device`, or `polling`, start the simulated identity provider:

```sh
node dist/src/cli.js identity-provider --port 8787
```

Add `--issuer <origin>` to the agent arguments, using an address reachable by both the agent and the browser.
For example, when all components run on one machine:

```text
arguments: /absolute/path/acp-remote-auth-example/dist/src/cli.js agent --scenario redirect --issuer http://127.0.0.1:8787
```

The device scenario includes the verification code in both the URL and the elicitation message.

## Remote setup

Run the agent on the remote backend. Run the ACP client and browser on the user's machine.
Before opening the URL, the client prepares forwarding for every declared port on both loopback addresses.
Connections to `127.0.0.1` forward to `127.0.0.1` on the agent machine. Connections to `::1` forward to `::1`.
Each connection preserves its port. The client uses these fixed mappings without hostname resolution or address probing.
All listeners must remain available until the authentication request settles.

For `device`, `polling`, and `redirect`, run the identity provider at an address reachable by both machines.
Use `--host <address>` to select its interface. The default binds only to `127.0.0.1`.
Use a trusted HTTPS endpoint in front of it when testing a client's HTTPS URL policy.
The local HTTP endpoint is only a fixture. Do not weaken the client's production URL policy for it.

The issuer is not an agent callback listener and must not enter `loopback-ports`.
Never treat `127.0.0.1` on the remote backend as the browser's identity provider address.

## Cancel and retry

An elicitation response with `action: "decline"` or `action: "cancel"` ends authentication with error `-32800`.
After acceptance, cancel the original authentication request with `$/cancel_request`.
Cancelling `session/prompt` is a different operation.

Each attempt expires after 120 seconds. Set `--timeout-ms` to change this, up to 600000 milliseconds.
A timeout returns error `-32000`. Each retry uses new URLs, state values, and elicitation identifiers.
A completed browser response needs no scripts or further requests after the listeners close.

## How the agent implements the proposal

The ACP handlers in [src/agent.ts](src/agent.ts) check the client capabilities and delegate sign-in to [src/authentication.ts](src/authentication.ts).
That handler prepares the chosen scenario, sends its URL and ports through ACP, and waits for approval.
It then reports completion and releases the attempt's resources. It also handles cancellation and timeout.

For a simple example, see [src/scenarios/loopback.ts](src/scenarios/loopback.ts).
It supplies the sign-in page, the listener port, and the operations to wait for approval and close the listener.
