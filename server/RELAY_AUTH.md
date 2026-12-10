# Relay account authorization

The broker creates a relay session only after it verifies the controller's account token. Every `Connect` request, including a reconnect request, is checked against the account service before any broker session or waiter is created. Missing tokens, invalid tokens, account service errors, redirects, malformed responses, missing configuration, and users outside the allowlist fail closed with `DirectRequired`.

Configure the broker process with the following environment variables.

- `AIRHAND_AUTH_URL` set to the HTTPS origin of the account service. The broker requests `/v1/me` below this origin.
- `AIRHAND_RELAY_USER_IDS` set to a comma-separated list of exact account IDs allowed to create relay sessions.

The account endpoint must return HTTP 200 and a JSON object with a string `id` for an authorized account. The broker sends the token only as a Bearer authorization header over HTTPS. Redirects are disabled. Authorization requests have bounded token and response sizes, a short timeout, and a concurrency limit. The broker does not log tokens.

When authorization is denied, no broker session is created, so no application streams or datagrams can be relayed for that request. Devices can still use native LAN or Tailscale direct listeners without creating a broker session.

## Direct connection negotiation

The version handshake advertises `direct_lookup` when the broker supports direct endpoint discovery. Controllers can request a short Noise rendezvous using a control code and the existing resume credential. The host applies its usual device identity and pairing gate before returning encrypted LAN and Tailscale listener candidates. Successful pairing is retained for the subsequent direct connection.

The rendezvous runs on the controller's persistent signal connection so offline notifications and resume handling survive the lookup. It creates no application session or media lanes. Each lookup expires after eight seconds and allows at most eight frames, four KiB per frame and sixteen KiB total. There are global, per-host and per-controller limits. Cancellation, disconnection and expiry release the pending state.

Controllers try saved device identities and discovered local endpoints first, followed by authenticated endpoint lookup. Authorized accounts can fall back to a broker session and its existing public NAT traversal. A controller outside the relay allowlist receives `DirectRequired` when its direct attempts fail.

## Account transfer rooms

Any valid account can obtain its account transfer room through the pinned TLS signal connection. Room credentials derive from the verified account ID and the broker's persistent key. This operation does not grant relay authorization. Keep the broker database and key when upgrading so device ownership and account room credentials remain stable.
