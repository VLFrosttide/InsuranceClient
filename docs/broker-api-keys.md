# Broker API keys (office client)

The broker machine API (`/api/broker/v1` on InsuranceServer) is not an office
session: a broker's own client sends `X-Api-Key: brapi_...` and is only accepted
from an IP/CIDR registered for that broker (default deny).

The **admin** Brokers tab has an **API keys** row action that opens the
credentials modal for that broker (`brokerApiView` in
`renderer/WorkPage/WorkPage.js`). Employees (role 2) do not get the action, and
the modal itself refuses a non-admin before any request — the server routes are
`requireRole(1)` (`Requests/BrokerApiKeys.js`).

## What the modal does

| Section | Calls | Notes |
| --- | --- | --- |
| Keys | `GET /brokers/:id/api-keys` | label + display prefix, scopes, status (active / expired / revoked), last used (date + IP), created (date + user). Active and expired keys have a **Revoke** button (`DELETE /brokers/:id/api-keys/:keyId`, asks first). |
| Issue a new key | `POST /brokers/:id/api-keys` | label, scope pills (default set ticked; `insurance-requests:express` and the annulment writes are opt-in), optional expiry date, "hide prices for this key". |
| Allowed IP addresses | `GET/POST /brokers/:id/api-ips`, `DELETE /brokers/:id/api-ips/:ipId` | address/CIDR, comment, optional key (or "All keys of this broker"); active rows can be revoked. |
| Recent API activity | `GET /brokers/:id/api-events?limit=100` | collapsed audit log of the newest 100 requests/refusals. |

## The plaintext key is shown once

The server stores only the key's SHA-256 hash (plus a 12-character display
prefix), so the plaintext exists only in the `POST /brokers/:id/api-keys`
response. The modal keeps it in memory (the `revealedKey` closure variable) and
renders it in the `.api-key-reveal` box at the top of the modal with a **Copy
key** button and an *I have copied it* dismiss button. Closing the modal or
dismissing the box discards it — if it is lost, the admin revokes the key and
issues a new one. The list endpoint never carries a plaintext key.

`Copy key` uses `navigator.clipboard.writeText` and falls back to a temporary
`<textarea>` + `document.execCommand("copy")` because `file://` pages are not
always treated as a secure context in Electron.

## Mirrored constants

`BROKER_API_SCOPES` and `BROKER_API_DEFAULT_SCOPES` in `WorkPage.js` mirror
`ALLOWED_SCOPES` / `DEFAULT_SCOPES` in `InsuranceServer/Requests/ApiKeys.js`.
`test/client/brokerApiUi.test.cjs` pins both lists and checks the wiring,
styles and EN/BG translations.
