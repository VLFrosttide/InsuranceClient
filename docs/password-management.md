# Passwords: admin set, self-service change, broker requests

Passwords are stored **only as bcrypt hashes** (`users.Password`, bcryptjs, cost
12). There is no plaintext password anywhere in the database, so a forgotten
password is always *reset*, never recovered. Three flows cover every case:

| Who | Where | Endpoint | What happens |
| --- | --- | --- | --- |
| Admin (office) | Users tab → **Set password** | `POST /admin/users/:username/password` | Admin types the new password (≥ 6 chars, typed twice). The server hashes it, signs the account out everywhere and supersedes any waiting broker request. |
| Any account | Office: **Settings** card; BrokerClient: **Settings → Account password** | `POST /account/password` | Self-service: the current password must match. Every **other** session of the account ends; the session making the change stays signed in. |
| Broker (role 3) | BrokerClient: **Settings → Ask the office to change it** | `POST /account/password-request` | The broker sends the new password; the server keeps only its hash. A second request replaces the one still pending. |
| Admin (office) | **Password requests** tab | `GET /admin/password-requests`, `POST /admin/password-requests/:id/approve`, `POST /admin/password-requests/:id/reject` | Lists the pending requests (username, broker, when). Approving copies the stored hash into `users.Password` and ends the account's sessions; rejecting leaves the password untouched. |

## Storage

`password_change_requests` (created by `db/setup.js`):

| Column | Meaning |
| --- | --- |
| `id` | request id |
| `Username` | the broker account that asked |
| `PasswordHash` | bcrypt hash of the requested password — **never** the plaintext, and it is never sent to the office client |
| `Status` | `pending` → `approved` / `rejected` |
| `RequestedAt`, `DecidedAt`, `DecidedBy` | audit trail; decided rows are kept |

## Notes

- A manual **Set password** marks the account's pending request `rejected`
  (`DecidedBy` = the admin), so the office never approves a request it already
  replaced.
- `GET /account` returns `passwordRequest: { status, requestedAt, decidedAt }`
  (or `null`) for the signed-in account, which is what the broker client shows
  ("Waiting for the office…" / "Rejected by the office"). Installing the table
  is optional for old databases: `ER_NO_SUCH_TABLE` is treated as "no request".
- An admin setting **their own** password keeps the current session; every other
  session of that account ends.
- Server tests: `node Test/passwordChange.test.cjs` (InsuranceServer). Client
  tests: `test/client/passwordManagement.test.cjs` (office) and
  `test/client/passwordSettings.test.cjs` (BrokerClient).
