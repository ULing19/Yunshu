# Relay account authorization

The broker creates a relay session only after it verifies the controller's account token. Every `Connect` request, including a reconnect request, is checked against the account service before any broker session or waiter is created. Missing tokens, invalid tokens, account service errors, redirects, malformed responses, missing configuration, and users outside the allowlist fail closed with `DirectRequired`.

Configure the broker process with:

- `AIRHAND_AUTH_URL` set to the HTTPS origin of the account service. The broker requests `/v1/me` below this origin.
- `AIRHAND_RELAY_USER_IDS` set to a comma-separated list of exact account IDs allowed to create relay sessions.

The account endpoint must return HTTP 200 and a JSON object with a string `id` for an authorized account. The broker sends the token only as a Bearer authorization header over HTTPS. Redirects are disabled. Authorization requests have bounded token and response sizes, a short timeout, and a concurrency limit. The broker does not log tokens.

When authorization is denied, no broker session is created, so no application streams or datagrams can be relayed for that request. Devices can still use native LAN or Tailscale direct listeners without creating a broker session.
