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
| Keys | `GET /brokers/:id/api-keys` | label + display prefix, scopes, status (active / expired / revoked), last used (date + IP), created (date + user). A live key has **Edit**, **Revoke** and **Delete**; a revoked key only **Delete**. |
| Edit a key | `PATCH /brokers/:id/api-keys/:keyId` | label, scope pills (pre-ticked with what the key has now), expiry (`expiresAt: ""` clears it), "hide prices". The form opens between the keys table and the issue form; at least one scope must stay ticked. |
| Revoke / delete | `DELETE /brokers/:id/api-keys/:keyId`, `DELETE /brokers/:id/api-keys/:keyId?purge=1` | **Revoke** keeps the row (it shows as revoked and is refused at once). **Delete** asks first and removes the row for good, together with the IP allowlist rows registered for that key (`ApiKeyId`), so keys no longer needed do not pile up. |
| Issue a new key | `POST /brokers/:id/api-keys` | label, scope pills (default set ticked; `insurance-requests:express` and the annulment writes are opt-in), optional expiry date, "hide prices for this key". |
| Allowed IP addresses | `GET/POST /brokers/:id/api-ips`, `DELETE /brokers/:id/api-ips/:ipId` | address/CIDR, comment, optional key (or "All keys of this broker"); active rows can be revoked. |
| Recent API activity | `GET /brokers/:id/api-events?limit=100` | collapsed audit log of the newest 100 requests/refusals. |

## Editing and deleting a key

An issued key keeps its plaintext for good, so what it **grants** can be changed
without re-issuing it: `PATCH /brokers/:id/api-keys/:keyId` writes the new scope
list (plus label, expiry and `HidePrices`) and the change applies to the key's
very next request. A key cannot be left with no scope at all (the server and
the form both refuse an empty list — revoke or delete it instead) and a revoked
key cannot be edited (409 `Revoked API key cannot be edited`).

A plain `DELETE /brokers/:id/api-keys/:keyId` only revokes: the row stays in the
list with its history. `DELETE ...?purge=1` deletes the row for good and revokes
the key-specific IP rows (`broker_api_ips` rows with that `ApiKeyId`); the
broker-wide rows (`ApiKeyId IS NULL`) are left alone because other keys may
still use them. Audit events already written for the key stay in the events
table.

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
