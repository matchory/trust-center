# Self-hosting the Trust Center

The whole deployment is one application container and one Postgres. At
runtime it contacts your OIDC issuer and your mail server. Everything else it
can send — telemetry (§11), webhooks and notification channels (§12), the audit log sink (§13) — is
off until you configure it, and goes only to destinations you name (§9).

## 1. What you need

- **Docker** with Compose v2.
- **Postgres 19.** `compose.yaml` provides one; point `DATABASE_URL` at
  your own instead if you already run a managed database. The database must be
  created with UTF8 encoding: a migration and library search normalise text with `normalize()`,
  which Postgres refuses in any other.
- **An OIDC issuer** that can return group memberships — Keycloak, Authentik,
  Entra ID, Okta, and Google Workspace all work. Staff roles come from groups,
  so there is no local account store and no password to manage.
- **A reverse proxy that terminates TLS.** The container speaks plain HTTP on
  port 3000 and binds to localhost in the supplied compose file.
- **Somewhere to keep uploaded files:** an S3-compatible bucket (§6), or a
  persistent volume on a single host.
- **An SMTP server** for `SMTP_URL`. The links a requester confirms their
  address and signs in with arrive by mail, as do decisions, invitations,
  expiry reminders, signed agreements, and staff notice of new requests.
  Without it mail is queued and never sent (§7a): a supported configuration
  for a build or a trial, but on a public portal nobody can complete a request.

## 2. Quick start

```bash
cp .env.example .env
# Set at least: POSTGRES_PASSWORD, BASE_URL, the OIDC_* values, SMTP_URL and
# MAIL_FROM. The example's mail values point at the development Mailpit.
docker compose up -d
```

Compose pulls the published image, `ghcr.io/matchory/trust-center`, built for
`linux/amd64` and `linux/arm64`. `latest` follows the newest release; for a
deployment you upgrade on purpose, pin a version in `.env`:

```bash
TRUST_CENTER_IMAGE=ghcr.io/matchory/trust-center:0.1.0
```

Each release's notes give the image digest and the command that verifies the
image was built from this repository by its release workflow
(`gh attestation verify`).

The application applies its own database migrations at start, so there is no
separate setup step. Open `${BASE_URL}/auth/sso/login` and sign in.

There is **no seeded administrator and no setup wizard**: the first person in
your `OIDC_ADMIN_GROUP` who signs in becomes an admin, because that is where
the authority already lives. Anyone in neither mapped group is refused, and the
refusal is recorded in the audit log.

## 3. Every environment variable

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | — | Postgres connection string. At start the app waits up to a minute for it to become reachable, logging `database not reachable yet (…)` meanwhile, so a network or a Postgres that comes up second does not fail the boot. A wrong password or database name fails at once. |
| `DATABASE_POOL_MAX` | no | `10` | Connections each instance opens for requests and background jobs. The job runner holds one more of its own for its locks (§7a), so an instance uses up to this plus one. Keep the sum over all instances below Postgres's `max_connections`. |
| `BASE_URL` | yes | — | The public origin this deployment is reached at. Used for the OIDC redirect URI, canonical URLs, and the sitemap. Must match what visitors type, including the scheme. A trailing slash is ignored. |
| `LOCALES` | no | `de,en` | Locales this deployment serves. Must be a subset of the locales compiled into the image — the app refuses to start otherwise. See §5. |
| `DEFAULT_LOCALE` | no | `de` | The locale an unprefixed request negotiates to, and the fallback shown when content is untranslated. Must be one of `LOCALES`. |
| `STORAGE_DIR` | no | `/data/storage` | Where uploaded documents and branding assets are written when no bucket is configured. Must be a persistent volume. Nothing here is ever served directly; every read goes through the audited download endpoint. Ignored once `STORAGE_S3_BUCKET` is set. |
| `STORAGE_S3_BUCKET` | no | — | An S3-compatible bucket for uploads, in place of `STORAGE_DIR`. Required together with `_REGION`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY`; setting some and not others refuses to boot. See §6. |
| `STORAGE_S3_REGION` | with a bucket | — | Region for request signing. |
| `STORAGE_S3_ACCESS_KEY_ID` | with a bucket | — | Access key. It needs get, put and delete on objects in the bucket, and to list it — see §6 for why. |
| `STORAGE_S3_SECRET_ACCESS_KEY` | with a bucket | — | Secret for the access key. |
| `STORAGE_S3_ENDPOINT` | no | — | An `http://` or `https://` URL for a store other than AWS (MinIO, Cloudflare R2, Hetzner, Wasabi and the like), addressed path-style. Leave unset for AWS S3. |
| `STORAGE_S3_PREFIX` | no | — | A path inside the bucket that every object is written under, for a bucket shared with something else. Segments of letters, digits, `.`, `_` and `-`, separated by `/`; leading and trailing slashes are ignored. This and `STORAGE_S3_ENDPOINT` refuse to boot without a bucket. |
| `MAX_UPLOAD_MB` | no | `25` | Largest accepted upload. Keep `BODY_SIZE_LIMIT` above this (see its row for agent uploads). |
| `MAX_PDF_PAGES` | no | `1000` | Largest accepted PDF, in pages. Bytes are not what a watermarked download costs — see §7b. Applies to new uploads only. |
| `OIDC_ISSUER` | yes | — | Issuer URL. Discovery is fetched from `${OIDC_ISSUER}/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | yes | — | Confidential client id. |
| `OIDC_CLIENT_SECRET` | yes | — | Confidential client secret. |
| `OIDC_ADMIN_GROUP` | yes | — | Group whose members get the `admin` role. |
| `OIDC_APPROVER_GROUP` | no | — | Group whose members get the `approver` role: they decide requests and edit content; access configuration, agreements, requesters, API clients, settings, the audit log, the company report and the CSV export of requests stay with admins. Leave unset if you do not separate the two. |
| `OIDC_CONTRIBUTOR_GROUP` | no | — | Group whose members get the `contributor` role: they read the answer library and, through an agent when agents are enabled, report gaps. Besides the library they reach only their own Agents page and an agent's consent page. Leave unset if nobody needs it. |
| `OIDC_GROUPS_CLAIM` | no | `groups` | Claim your IdP returns group memberships under. Entra ID uses `roles` for app roles. |
| `OIDC_USERNAME_CLAIM` | no | `preferred_username` | Claim holding the sign-in name that SCIM's `userName` is matched against. Stored at every sign-in, so SCIM can reach someone who signed in before it was set up, though not a session from before the upgrade that added SCIM — see §15. |
| `OIDC_SCOPES` | no | `openid email profile` | Scopes requested at sign-in, space-separated. Must include `openid`. Add `groups` for issuers that release group memberships only under that scope, such as Authentik and Dex; Entra ID refuses it. |
| `SESSION_TTL_HOURS` | no | `12` | Hours a staff session stays valid before requiring a fresh login. |
| `RUN_MIGRATIONS` | no | `true` | Whether the server applies migrations at start. Set to `false` when running more than one replica — see §7. Anything but `true` or `false` refuses to boot. |
| `RUN_JOBS` | no | `true` | Whether the server runs background jobs — see §7a. Anything but `true` or `false` refuses to boot. |
| `SMTP_URL` | for mail | — | e.g. `smtp://user:pass@host:587`. Unset means queued mail is never sent. |
| `MAIL_FROM` | for mail | `trust-center@localhost` | Envelope sender for every message. |
| `MAIL_RETENTION_DAYS` | no | `90` | After this many days a delivered or failed notification is deleted, with its address and payload. |
| `STAFF_NOTIFICATION_EMAIL` | no | — | Where "a new request is waiting for triage" notices go. Unset means none are sent. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | — | Your OTLP/HTTP collector, e.g. `https://otel.internal:4318`. Unset means no telemetry is exported and no OpenTelemetry SDK is loaded. See §11. |
| `OTEL_SERVICE_NAME` | no | `trust-center` | The `service.name` attached to exported traces and metrics. |
| `OTEL_EXPORTER_OTLP_HEADERS` | no | — | Collector authentication, as `key=value` pairs separated by commas. |
| `OTEL_TRACES_SAMPLER_ARG` | no | `1` | Fraction of traces sampled, 0 to 1. The default keeps all of them. |
| `REQUESTER_SESSION_TTL_HOURS` | no | `72` | How long a verified requester stays signed in. |
| `MAGIC_LINK_TTL_MINUTES` | no | `30` | Lifetime of a single-use verification or sign-in link. |
| `ACCESS_GRANT_DEFAULT_DAYS` | no | `90` | Default expiry when staff approve without naming one. |
| `ACCESS_GRANT_REMINDER_DAYS` | no | `7` | How long before expiry the requester is reminded. The grant lapses on its own either way. |
| `NDA_ACCEPTANCE_DUE_DAYS` | no | `14` | Default days a requester has to accept an outstanding agreement before the approval lapses, when staff approve without naming one. Overridden at `/admin/settings/access`. |
| `NDA_FONT_DIR` | no | `./assets/fonts` | Directory holding the four typefaces the acceptance record and the download watermark embed — `regular.ttf`, `bold.ttf`, `italic.ttf`, `bold-italic.ttf`. See §7c. |
| `EVENT_EGRESS_ENABLED` | no | `false` | Whether webhooks and notification channels actually send. Unset, nothing leaves the container however many are set up. See §12. |
| `EVENT_SIGNING_KEY` | for webhooks | — | Root key, minimum 32 characters, from which each webhook's signing secret is derived. Never stored. Required before a webhook can be saved; notification channels do not need one. Changing it re-keys every webhook and halts all sending until the stored canary matches. See §12. |
| `EVENT_EGRESS_ALLOW` | no | — | Comma-separated `host:port` entries permitting delivery to private address ranges, for a receiver inside your own network. Loopback and link-local are refused regardless. See §12. |
| `SLACK_BOT_TOKEN` | for Slack channels | — | The bot token (`xoxb-…`) of your own Slack app. See §12. |
| `SLACK_SIGNING_SECRET` | no | — | Your Slack app's signing secret. Set, people can approve and deny requests from Slack messages in the channels where you allow it. Needs `SLACK_BOT_TOKEN`. See §12. |
| `TEAMS_APP_ID` | for Teams channels | — | The application (client) id of your own Teams bot. Set all three Teams variables or none. See §12. |
| `TEAMS_APP_SECRET` | with `TEAMS_APP_ID` | — | A client secret of that application. |
| `TEAMS_TENANT_ID` | with `TEAMS_APP_ID` | — | The directory (tenant) id it is registered in. |
| `AUDIT_SINK_ENABLED` | no | `false` | Whether the audit log is shipped to external storage. Unset, no batch is cut and nothing leaves the container. Setting it with no sink configured refuses to boot. See §13. |
| `AUDIT_SINK_BATCH_ROWS` | no | `1000` | Maximum audit events per shipped batch. See §13. |
| `AUDIT_SINK_BATCH_MAX_AGE` | no | `15` | Minutes before a partly filled batch is shipped anyway, so a quiet deployment still ships. See §13. |
| `AUDIT_SINK_BATCH_MAX_BYTES` | no | `8388608` | Byte ceiling per batch, for deployments whose events carry large `meta`. See §13. |
| `AUDIT_SINK_ATTEST_INTERVAL` | no | `24` | Hours between attestation objects. A gap in the series is the signal that the sink was not running. See §13. |
| `AUDIT_SINK_S3_BUCKET` | with a sink | — | Bucket the batches are written to. Required together with `_REGION`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY`; setting some and not others refuses to boot. See §13. |
| `AUDIT_SINK_S3_REGION` | with a sink | — | Region for request signing. |
| `AUDIT_SINK_S3_ACCESS_KEY_ID` | with a sink | — | Access key. A write-only policy is what §13 documents and recommends. |
| `AUDIT_SINK_S3_SECRET_ACCESS_KEY` | with a sink | — | Secret key. |
| `AUDIT_SINK_S3_ENDPOINT` | no | — | For an S3-compatible store. Omit for Amazon S3. Addressed path-style. |
| `AUDIT_SINK_S3_PREFIX` | no | — | Key prefix, if one bucket holds more than one deployment. |
| `AUDIT_SINK_SYSLOG_URL` | with a sink | — | `tls://host:6514` or `tcp://host:514`, the receiver batches are streamed to. The port may be omitted. There is no UDP scheme. See §13. |
| `AUDIT_SINK_SYSLOG_CA` | no | — | PEM of the CA that signed the receiver's certificate, for the private CA an internal SIEM almost always uses. Accepts `\n` escapes. See §13. |
| `AUDIT_SINK_SYSLOG_CLIENT_CERT` | no | — | PEM client certificate, for a receiver requiring mutual TLS. Set with `_CLIENT_KEY` or neither; one alone refuses to boot. See §13. |
| `AUDIT_SINK_SYSLOG_CLIENT_KEY` | no | — | PEM private key for that client certificate. See §13. |
| `AUDIT_SINK_SYSLOG_FACILITY` | no | `local0` | Syslog facility the messages claim. One of `user`, `daemon`, `auth`, `syslog`, `authpriv`, `ftp`, `local0`–`local7`. See §13. |
| `AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES` | no | `8192` | Largest single framed message, matching rsyslog's default. A row above it fails the batch rather than being truncated. See §13. |
| `API_RATE_LIMIT_PER_MINUTE` | no | `120` | Authenticated `/api/v2` calls one API client or connected agent may make per minute, the activity feed and facts included — each, not per deployment. Between 1 and 60,000; no value disables the limiter. See §14. |
| `MCP_ENABLED` | no | `false` | Lets staff connect AI agents through OAuth to the MCP server (`/mcp`). Off, `/mcp` and its resource metadata answer 404; the OAuth endpoints, the consent page and the Agents page answer while this or `API_ENABLED` is on (`/auth/oauth/revoke` always does). See "Agents and MCP". |
| `API_ENABLED` | no | `false` | Lets staff connect AI agents through OAuth to the JSON API (`/api/v2`), a REST API, and lets API clients (service principals, registered under **API clients**) obtain tokens and call it. Off, every `/api/v2` path and its resource metadata answer 404; the OAuth endpoints, the consent page and the Agents page answer while this or `MCP_ENABLED` is on (`/auth/oauth/revoke` always does). See "Agents and MCP". |
| `SCIM_ENABLED` | no | `false` | Serves SCIM provisioning at `/auth/scim`, so your identity provider can switch staff off and on and change their roles through groups. Off, its paths answer 404. Independent of the two switches above. See §15. |
| `GOOGLE_FONTS_ENABLED` | no | `true` | Offers the Google Fonts picker on the branding page, for which this server fetches Google's family list and a chosen family's files. Off, the server never contacts Google and typefaces are uploaded only. Visitors' browsers never contact Google either way. See "Typeface". |
| `AGENT_SIGNIN_MAX_AGE_DAYS` | no | `7` | How long a connected agent keeps working after its person last signed in; then the person signs in again to reconnect it. Between 1 and 90. |
| `MCP_RATE_LIMIT_PER_MINUTE` | no | `120` | Calls one connected agent may make per minute through MCP. Between 1 and 60,000. |
| `AGENT_TRUSTED_ISSUERS` | no | — | Claude issuers trusted to connect your people's agents without a consent page, separated by whitespace or commas. Read only while `MCP_ENABLED` or `API_ENABLED` is on. See "Connecting Claude automatically". |
| `AGENT_EMAIL_DOMAINS` | with `AGENT_TRUSTED_ISSUERS` | — | Email domains a trusted issuer may vouch for, e.g. `example.com`. Issuers without a domain refuse to boot. See "Connecting Claude automatically". |
| `PORT` | no | `3000` | Port the server listens on. |
| `BODY_SIZE_LIMIT` | no | `40M` | Largest request body `adapter-node` accepts, uploads included. An agent uploads a file through MCP as base64, a third larger, so it must be at least `MAX_UPLOAD_MB × 4/3 + 1M` for agent uploads to work at the ceiling; the `25` default needs 35M. The JSON API's upload sends the file's own bytes, which that also allows. The branding page sends up to 30 MB of font files in one save, beside its logos; under a lower limit, a save past it is refused with a bare error. Forms sent without a staff session are capped at 64 KiB and 1,000 fields regardless. |
| `ADDRESS_HEADER` | behind a proxy | — | Header to read the client address from. Set to `X-Forwarded-For`. See §8 — without it every audit event records your proxy's address. A value that cannot be a header's name refuses to boot. |
| `XFF_DEPTH` | behind a proxy | `1` | How many proxies you trust in front of the app. Read only with `ADDRESS_HEADER=X-Forwarded-For`; there, anything but a whole number from 1 refuses to boot, an empty value included. |
| `ORIGIN` | serving plain HTTP | — | The origin the app is reached at, e.g. `http://trust.example.com`. Needed only when TLS is **not** terminated in front of the container — see §8, where leaving it unset refuses every form POST. |
| `PROTOCOL_HEADER` | alternative to `ORIGIN` | — | Header carrying the original scheme. Set to `X-Forwarded-Proto`. A value that cannot be a header's name refuses to boot. See §8. |

`POSTGRES_PASSWORD` is read by `compose.yaml` only, to build
`DATABASE_URL` and to initialise the bundled Postgres.

**Any setting can be read from a file** by adding `_FILE` to its name, which is
how Docker and Swarm secrets arrive: `OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc`
reads the secret from that file, so its value never appears in the
environment. One trailing newline is dropped. Setting both `NAME` and
`NAME_FILE` refuses to boot, and so does a file that cannot be read. The
exceptions are the settings `adapter-node` reads itself (`PORT`,
`BODY_SIZE_LIMIT`, `ADDRESS_HEADER`, `XFF_DEPTH`, `ORIGIN`,
`PROTOCOL_HEADER`). None of those is a secret.

**HTTPS is required.** Session cookies use the `__Host-` and `__Secure-`
prefixes, which browsers only accept over HTTPS. Reaching the application over
plain HTTP — other than at `localhost` — means nobody can sign in, staff or
requester, with no error message beyond a login that loops back to the login
page. Terminate TLS at your proxy and set `BASE_URL` to the `https://` origin.

## 4. Setting up the OIDC issuer

Whatever the issuer, you need: a **confidential** client, the redirect URI
`${BASE_URL}/auth/sso/callback`, and a mapper that puts group names into the ID
token. The application requests the scopes `openid email profile`, and more if
you set `OIDC_SCOPES`.

### Keycloak

1. **Clients → Create client.** Client type `OpenID Connect`, client ID
   `trust-center`.
2. Enable **Client authentication** (this makes it confidential) and the
   **Standard flow**. Disable direct access grants.
3. **Valid redirect URIs**: `https://trust.example.com/auth/sso/callback`.
4. **Client scopes → trust-center-dedicated → Add mapper → By configuration →
   Group Membership.** Token Claim Name `groups`, **Full group path off** —
   otherwise the claim contains `/trust-center-admins` and will not match
   `OIDC_ADMIN_GROUP`. Tick *Add to ID token* and *Add to access token*.
5. **Credentials** tab → copy the secret into `OIDC_CLIENT_SECRET`.
6. Create the groups `trust-center-admins` and `trust-center-approvers` and add
   your staff.

`OIDC_ISSUER` is `https://keycloak.example.com/realms/<realm>`.

### Authentik

1. **Applications → Providers → Create → OAuth2/OpenID Provider.** Client type
   `Confidential`, redirect URI `https://trust.example.com/auth/sso/callback`.
2. Scopes: `openid`, `email`, `profile`, plus a **Scope mapping** named
   `groups` with the expression:

   ```python
   return {"groups": [group.name for group in request.user.ako_groups.all()]}
   ```

3. Add that scope mapping to the provider's selected scopes, and set
   `OIDC_SCOPES=openid email profile groups`: Authentik applies the mapping
   only when the `groups` scope is requested.
4. **Applications → Create**, bind the provider, and restrict access with a
   policy if you want more than group-based authorisation.
5. Copy the client ID and secret.

`OIDC_ISSUER` is the provider's issuer URL, typically
`https://authentik.example.com/application/o/<slug>/`.

### Microsoft Entra ID

1. **App registrations → New registration.** Add a **Web** redirect URI
   `https://trust.example.com/auth/sso/callback`, then create a client secret
   under **Certificates & secrets**.
2. **App roles:** create two roles whose **Value** is, for example,
   `trust-center-admins` and `trust-center-approvers`, and assign users or
   groups to them under **Enterprise applications → Users and groups**. The ID
   token lists each assigned role's value under `roles`. A third role, with
   **Value** `trust-center-contributors`, is optional: create it the same way
   if some people should only read the answer library, and leave
   `OIDC_CONTRIBUTOR_GROUP` out of the example below if you do not.
3. **Token configuration → Add optional claim → ID → `email`.** Sign-in is
   refused without an `email` claim, and Entra only sends one for accounts
   with a mail address.

```
OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
OIDC_GROUPS_CLAIM=roles
OIDC_ADMIN_GROUP=trust-center-admins
OIDC_APPROVER_GROUP=trust-center-approvers
OIDC_CONTRIBUTOR_GROUP=trust-center-contributors
```

Leave `OIDC_SCOPES` at its default: Entra refuses a sign-in that asks for a
scope it does not define, such as `groups`.

### Other issuers

If your issuer names the claim something else, set `OIDC_GROUPS_CLAIM`. If it
releases group memberships only under a scope of their own, add that scope to
`OIDC_SCOPES`.

## 5. Locales

Locales work in two layers, and the distinction matters when you add a
language:

- **Compiled catalogs** are a build input. The image contains a message catalog
  per locale in `messages/`, fixed when the image is built.
- **`LOCALES`** selects the subset this deployment serves, and must be a subset
  of what was compiled. A misconfiguration exits the process at start rather
  than failing every request.

So switching a running deployment from `de,en` to `de` is a setting. **Adding a
language is a rebuild**, because it needs a catalog a human has translated. If
you use agreements, read "Writing one" in §7c first: adding a language takes
them out of force until you publish new versions.

```bash
# 1. Add the catalog, translating every key present in messages/en.json.
cp messages/en.json messages/fr.json

# 2. List the locale so Paraglide compiles it.
#    project.inlang/settings.json → "locales": ["de", "en", "fr"]

# 3. Build your own image under a local name, and enable the locale.
#    In .env, so every later command uses them:
#      TRUST_CENTER_IMAGE=trust-center:local
#      LOCALES=de,en,fr
docker compose build app
docker compose up -d
```

The local name matters: under the default name, `docker compose pull` would
replace your build with the published image, which does not have your catalog,
and the next start would refuse the locale.

Every page lives at a locale-prefixed URL (`/de/documents`), and the unprefixed
root negotiates once from `Accept-Language` and redirects.

## 6. Storage and backups

Two things hold state, and **a restore needs both**:

- **Postgres** — all content, the audit log, staff users and sessions, and the
  branding record.
- **The uploaded files** — documents, branding assets, signed agreements and
  mail attachments, in a bucket or on the `storage` volume. The database
  stores only an opaque key, a digest, and a size.

A database restored without its objects leaves documents that list on the
portal but fail to download.

### Object storage (recommended)

Set `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`, `STORAGE_S3_ACCESS_KEY_ID` and
`STORAGE_S3_SECRET_ACCESS_KEY` (§3), plus `STORAGE_S3_ENDPOINT` for any store
that is not AWS. Uploads then go to the bucket and `STORAGE_DIR` is not used,
so the container needs no volume and can be replaced or moved freely.

- **Keep the bucket private.** The app never hands out a link to an object:
  every read goes through its own download endpoints, which check access,
  watermark where the tier requires it, and write the audit event. A public
  bucket would let anyone who learns a key skip all three.
- **Permissions:** the keys need get, put and delete on objects in the bucket
  (on AWS, `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject`), and to list
  it (`s3:ListBucket` on the bucket itself). The daily `storage:sweep` job
  (§7a) lists the bucket, under `STORAGE_S3_PREFIX` when one is set; without
  the permission it fails and logs the error every day. Without it AWS also
  answers a request for a missing object with *access denied* instead of
  *not found*, so a document whose file has gone missing fails with a server
  error rather than a plain "not found", and the error looks the same as wrong
  credentials.
- **One deployment per bucket or prefix, and one database per store.** The
  sweep deletes objects older than a day that this deployment's database does
  not name. Two deployments sharing a bucket under the same prefix, or a
  `STORAGE_DIR`, would delete each other's files, and so would one started
  against an empty or a different database, or a database restored without
  its files: to it, those files are ones no row names. It guards against the
  last three: a run that finds the database naming none of the old files, or
  more than 100 unnamed, deletes nothing and logs `storage:sweep` at level
  `error`. Under that bound it cannot tell, so restore the database and the
  files from the same moment.
- **Checked at startup.** The app writes a one-byte object and deletes it
  again before it serves anything. If either fails, it logs
  `Storage check failed for bucket "…"` with the HTTP status (or `timeout`,
  or `network` with the system code, such as `ENOTFOUND` or
  `CERT_HAS_EXPIRED`) and exits, so a wrong bucket, region, endpoint or key
  stops the deploy rather than the first upload.

Back up the bucket with your provider's own tools — versioning, replication,
or a scheduled copy — and take the database dump at the same time:

```bash
docker compose exec -T postgres pg_dump -U trustcenter trustcenter \
  | gzip > trustcenter-$(date +%F).sql.gz
```

**With versioning on, add a lifecycle rule that expires noncurrent versions**
(on AWS, `NoncurrentVersionExpiration`), after as many days as your backups
need. Deleting an object in a versioned bucket only hides it: the signed NDA
record a requester purge deletes stays in the bucket as an old version, and
the erasure is complete only once that version expires. The same holds for
copies a replication target or a scheduled copy keeps.

### A volume on a single host

Without a bucket, uploads are written to `STORAGE_DIR`, which `compose.yaml`
mounts as the `storage` volume. That ties the deployment to the host holding
the volume. Back the volume up together with the database:

```bash
docker compose exec -T postgres pg_dump -U trustcenter trustcenter \
  | gzip > trustcenter-$(date +%F).sql.gz

docker run --rm \
  -v trust-center_storage:/data:ro \
  -v "$PWD":/backup \
  busybox tar czf /backup/storage-$(date +%F).tar.gz -C /data .
```

Restoring is the same in reverse, with the application stopped.

### After a restore, or a move to another database server

Whenever the app's database was loaded from a dump (`pg_dump`, then `psql` or
`pg_restore`) or moved to another Postgres server by logical replication, run
one more command before you start the app again:

```bash
docker compose run --rm app tools/rebuild-activity-ids.js
```

The activity API (§14), the webhooks (§12) and the audit log sink (§13) all read
events in the order of the number Postgres gave the transaction that wrote each
one, and remember the last number they read. Those numbers count up per database
server, and a dump or a replicated copy keeps the old server's numbers while the
new server counts on from its own. When the new server's count is lower, every
new event would be numbered below what the readers have already read, and they
would pass over it. The command makes every new event follow the stored ones and
gives a place to the events written since the restore. The stored numbers do not
change, so the webhooks and the sink go on exactly where they stopped: nothing is
sent again and nothing is left out. When the numbers already fit it changes
nothing, so running it when it was not needed, or twice, is harmless. It prints
which of the two it did. It needs only `DATABASE_URL`; from a checkout the same
is `pnpm db:rebuild-activity-ids`.

**If you forget.** The readers stop instead of guessing. The app checks the
numbers when it starts, after its migrations, and before every read. While they
do not fit:

- the log carries an error naming this command, at start and on every run of the
  webhook and sink jobs;
- the console shows it on the overview, next to **Integrations** in the
  navigation, and on that page;
- `/api/v2/activity` answers `503` with the same explanation;
- no webhook is queued and no batch is cut for a new event. What was queued or
  cut before the dump still goes out;
- the console does not create a webhook or switch one on without its backlog,
  as the end of the backlog is not known until the command has run.

Everything else keeps working. Events written in the meantime are marked, so
this does not pass by itself once the new server has counted far enough. Run the
command and all three readers go on, those events included; no restart is
needed. With `RUN_MIGRATIONS=false` there is no check at start, only the ones
before each read. A feed that answers but stops advancing is a different matter,
usually a transaction left open elsewhere on the Postgres server (§14).

**Run it with the app stopped.** The command locks the audit log while it works.
If the app is running and another transaction holds the log, it waits five
seconds, then stops with `could not lock the audit log` and changes nothing:
stop the app, or run it again. A rebuild that does run is written to the audit
log as one `activity_ids.rebuilt` event by the system, carrying the number of
events the log then held.

`pg_upgrade` and a physical backup (a copy of the data directory,
`pg_basebackup`, a volume snapshot) keep the server's own count, so the numbers
fit and the command reports nothing to rebuild.

**Going back in time: add `--force`.** When what you restored is older than the
database it replaces (last night's dump, a volume snapshot, point-in-time
recovery, a failover to a replica that had fallen behind), run

```bash
docker compose run --rm app tools/rebuild-activity-ids.js --force
```

Events written after the backup are gone, and API consumers hold cursors that
point past the end of what was restored. Nothing in the database records that,
and after a physical restore the numbers fit, so neither the command nor the
checks can see it. `--force` makes every cursor issued so far invalid. Without
it, the app refuses only the cursors that name no event; one that happens to name
an event written since is accepted, and that consumer never sees the events
before it.

The webhooks and the sink need nothing more: their positions are in the database
and went back with it. What they had sent after the backup was taken and is
still in the restored log, they send again. A webhook sent again can carry a new
delivery id; its event id is the same.

**Restoring data only, into a database the app has already set up.** Dump with
`pg_dump --data-only --disable-triggers --exclude-schema=drizzle`, load it as a
database superuser (the `trustcenter` user of the bundled `compose.yaml` is
one), then run the command above. Left on, the triggers stop the load at
`audit_event_xid` with `audit_event_xid is written only by the insert trigger on
audit_event`: only the database itself writes that table, and it already did so
while `audit_event` loaded. `--exclude-schema=drizzle` leaves out the record of
applied migrations, which the database you load into already has. If the
database you load into has itself been through a rebuild, the load stops at
`audit_event_xid_generation` with a duplicate key: empty that table first
(`TRUNCATE audit_event_xid_generation`).

**What an API consumer must do.** Every rebuild, forced or not, makes the
cursors issued before it invalid: `/api/v2/activity` answers them with `422` and
a message saying to start again without a cursor, and the consumer does that.
A backup also lacks the events written after it was taken, and their `seq`
numbers are given to new events again, so a consumer holding events from before
a restore must not assume that an event with a `seq` it already holds is one it
has seen. After a move that the command reports as needing no rebuild, nothing
was lost and cursors stay valid.

The audit log is append-only at the database level: `DELETE`, `TRUNCATE`, and
any `UPDATE` other than clearing `ip`, `ua`, `actor_id` and the subject of an
event about a requester or their acceptance are refused by triggers. A restore that expects to prune it will fail.

## 7. Upgrading

```bash
# With TRUST_CENTER_IMAGE pinned, raise the version in .env first.
docker compose pull app
docker compose up -d
```

A deployment that builds its own image (see adding a language, above) runs
`git pull` and `docker compose build app` in place of the pull.

Migrations run at start, so this is the whole procedure for the
single-container deployment.

**More than one replica:** two replicas racing the same migration is a real
failure mode, and there is no advisory lock around it. Set
`RUN_MIGRATIONS=false` on every replica, and bring exactly one instance up with
migrations enabled first — the server applies them before it starts serving:

```bash
# Apply migrations once, then exit. Nothing starts serving.
docker compose run --rm app tools/migrate.js

# Then the replicas, migrations off.
RUN_MIGRATIONS=false docker compose up -d --scale app=3
```

`tools/migrate.js` imports nothing from the application — it needs
`DATABASE_URL` and the `drizzle` folder and no other configuration — so it works
in the distroless image, which has no shell to exec into. Locally the same thing
is `pnpm db:migrate:prod`.

Take a database backup before upgrading. Migrations are not reversible.

## 7a. Background jobs

The server runs fourteen jobs in-process on a timer. There is nothing to install and
no scheduler to configure. Each runs first a minute after the server starts, or
after its interval if that is shorter, and then on its interval.

| Job | Every | What it does |
|---|---|---|
| `mail:drain` | 15s | Sends queued mail from `outbound_email`. A mail the server does not accept is tried again for seven days (see below). |
| `records:draw` | 1m | Creates the PDF record of an agreement accepted in the last 15 minutes, and queues its emails, where the server that took the acceptance has not done so within a minute (§7c). |
| `records:retry` | 15m | The same for acceptances older than that. |
| `egress:deliver` | 15s | Sends events to webhooks and notification channels (§12), when sending is on. |
| `auditsink:batch` | 1m | Cuts and ships batches of the audit log to the sink (§13), when it is on. |
| `sessions:cleanup` | 1h | Deletes expired staff and requester sessions, expired sign-in and verification links, and agents' expired tokens. |
| `agents:expire` | 15m | Records as lapsed an agent's pending action nobody decided within 24 hours (§16). |
| `requests:sweep` | 15m | Deletes access requests whose verification link expired unused, with the address, IP address and user agent their submission recorded. |
| `grants:remind` | 6h | Mails a requester once shortly before their access expires, unless there is nothing for them to download; nudges once before an outstanding agreement's deadline; and closes approvals whose agreement was not accepted by its deadline, each with an `access_grant.closed` event. One accepted in time starts, even if that is noticed later. An approval whose documents ask for no agreement, or for none that can be accepted right now, is not closed: it starts if its documents can be downloaded, and the requester is mailed; its deadline moves on otherwise. |
| `content:remind` | 6h | Reminds staff 60, 30 and 7 days before a published certificate, or the current file of a published document, reaches the end of its validity, once it has expired, and when the review of a certificate, document, control or subprocessor is due (see "Content that expires or needs a review" below). |
| `retention:sweep` | 6h | Drops spent rate-limit counters, deletes settled notifications past `MAIL_RETENTION_DAYS`, withdraws a "Send a question" mail still unsent seven days after it was queued, deletes unconfirmed subscriptions whose confirmation token has expired, with the IP address and user agent the audit log recorded for them, and deletes agents' clients that were asked about but never connected. |
| `updates:record` | 1m | Records `update.published` in the audit log for an update whose publication date has come. |
| `subscriptions:notify` | 15m | Mails confirmed subscribers about update posts published since they were last notified about that kind, and advances each subscription's cursors. |
| `storage:sweep` | 24h | Deletes stored files that no database row names and that are more than a day old: a file whose deletion failed after its row was removed, or an upload whose save failed after the file was written. Recorded in the audit log as one event with the count. It deletes nothing, and logs an error, when the database names none of the old files or leaves more than 100 of them unnamed (§6). It lists the bucket or `STORAGE_DIR`, so an S3 key needs `s3:ListBucket` (§6). |

Every tick takes a Postgres advisory lock named for its job, so running more
than one replica is safe: a second instance whose tick overlaps skips that round
rather than doing the work twice. The locks are held on one connection of their
own for as long as the job runs, so `DATABASE_URL` must reach Postgres directly
or through a pooler in session mode: a pooler in transaction mode hands the
lock and its release to different server connections. Each job starts at a
random point in the first minute after start, then runs on its interval. Set `RUN_JOBS=false` if you would rather run a
dedicated worker instance.

**A failing job shows in three places.** The server log has one JSON line per
failed run, with `"level":"error"`, the job's name in `job` and the error; a
failed database query is logged by its statement and error code, without the
values in it. The console's overview lists, under **Needs attention**, every job
whose last run failed and since when, and drops it after the next run that
succeeds, whichever instance ran it. With telemetry on (§11),
`trustcenter.job.tick` counts runs by job and `outcome`. A run counts as failed
when any part of it did, the deliveries of `egress:deliver` and
`auditsink:batch` that follow the locked part included; a single endpoint or
mail that could not be delivered is not a failed run, and is retried on its own.

**Mail is queued, never sent inline.** A request or a staff decision is never
held up by, or failed by, an unreachable mail server. With `SMTP_URL` unset the
queue accepts work and never drains it — correct for a build or a test run, and
silent in production. If mail is not arriving, look at `outbound_email`:
`status` is `pending`, `sent`, or `failed`, and `last_error` records why the
most recent attempt failed, as one of these reasons followed by the server's
reply code where there was one, such as `recipient_rejected (550 5.1.1)`.

**A mail that fails is tried again for seven days**, after one minute, then
two, four and so on up to once an hour, so a mail server that is down over a
long weekend loses nothing. The seven days run from when the mail was queued,
but no mail is given up on before its tenth attempt. Four things end it sooner:

- The server refuses the recipient with a permanent (5xx) reply, or the attached
  file is gone. Trying again would change neither, so the mail fails at once.
  Any other refusal, wrong credentials included, is retried, as you can fix it.
- The mail is only a link, as for confirming a request or a subscription or for
  signing in, and that link has expired (`MAGIC_LINK_TTL_MINUTES`). The person
  asks for a new one.
- The mail names a day, such as the end of somebody's access, and that day has
  passed.
- The mail is about access that has been revoked, or an update for somebody who has
  unsubscribed.

A decision or an invitation that goes out late carries a new sign-in link, valid
from then.

**Mail that was not delivered is listed in the console**, under **Needs
attention**, with the reason: what has failed five times and is still being
retried, and what was given up on in the last seven days. The overview shows how
many there are. **Send again** queues one that was given up on as if it were
new, and the audit log records `mail.resent`. It is not offered for an expired
link, for a question from "Send a question", which you can ask again on the
request, or once the address has been erased. A confirmation or sign-in mail to
an address the server refuses is not listed: it is usually a typing error on a
public form.

The reasons in `last_error`:

| `last_error` | Meaning |
| --- | --- |
| `recipient_rejected` | The server refused the recipient's address. |
| `auth_failed` | The server refused the credentials in `SMTP_URL`. |
| `rejected` | Any other refusal: relaying, policy, size or content. |
| `connection` | No conversation at all: refused, unresolvable, reset, or TLS. |
| `timeout` | The server stopped answering. |
| `attachment_missing` | The attached file was gone at send time, usually after a purge. |
| `other` | Anything else. |
| `requester purged` | Stopped before sending because the person was purged. |

A failed row with no `last_error` was stopped, not refused: a question from "Send
a question" whose request was approved or denied first or that had waited seven days without
being tried, a mail about access or a subscription that has ended, or a mail that was out of
date before it was first tried, as after a mail server is configured late.

The server's own sentence is never stored: a bounce names the recipient, and
this column is outside what a purge erases. The database refuses any other
value. For the full wording, ask the mail provider for its log of the message.

### Content that expires or needs a review

A certificate and a document's file can carry an end date. The console's
**Needs attention** page lists every published certificate and every current
file of a published document that has expired or expires within 60 days, and the
overview shows how many there are. An entry leaves the list when the certificate
gets a later date, the file is replaced, or the item is no longer published.
The end date is the last valid day: an item counts as expired from the next day,
in UTC. Nothing is withdrawn by itself: the portal goes on showing the item,
marked as expired.

60, 30 and 7 days before the end, and when the item has expired,
`content:remind` reminds once: it mails the
item's owner, chosen in its editor, or every admin when it has no owner, or one
who is disabled or no longer an approver or admin. Items that fall due together
share one mail. An item that is already inside several of these periods when it
is first seen is reminded of once, and so is one that has already expired. A new
end date or a new file starts over.

Certificates, documents, controls and subprocessors can also carry a **review
interval**, set in the editor. Without one, an item has no regular review. With
one, a published item is listed on the same page once 80 percent of the interval
has passed since it was last marked reviewed, or at once if it never was, and is
overdue when the interval has passed. A subprocessor that has ended is left out.
**Mark reviewed** in the editor starts the interval again; editing the item does
not. The owner is reminded once when the review falls due and once when it is
overdue, in the same mail and by the same rules as above.

Each reminder is also an event which an endpoint can subscribe to (§12):
`certification.expiring` or `document.expiring` before the end,
`certification.expired` or `document.expired` after it, and
`<type>.review_due`. The page and the events work without `SMTP_URL`; the mail does not. FAQ answers keep a list of
their own, under **Needs attention** in the FAQ, and are not mailed about.

### Update notifications

Subscribers are mailed about update posts every 15 minutes. Two consequences of
how "published" is decided are worth knowing before they surprise you.

**A back-dated post notifies nobody.** Each subscription remembers, for every kind
of update it covers, the date of the last one it was mailed, and a post is sent
if its date is later. A kind added later starts at the time it was added. Setting
`published_at` to a date in the past means "this was already announced", so the
post appears on the updates page and no mail goes out. That is intended — the
alternative is mailing people about a change they were told about last week.

**Re-dating a live post forward notifies again.** The mirror of the above: moving
an already-published post's date to a later time steps it back over the cursors
that had passed it, so it is sent a second time. Edit the date of a post that has
already gone out only if you mean to.

**An update without text is mailed once it has some.** When an update's date
arrives and it has no text in a subscriber's language or the default one, that
subscriber hears of it at the first run after the text is added. Later updates
are not held back meanwhile. Moving or clearing the date ends this, and the two
rules above apply to the new one.

**Management links do not expire, and they appear in URLs.** Every notification
carries a link that lets its recipient change topics or unsubscribe without
signing in. It is valid indefinitely, by design — a dead unsubscribe link is a
compliance problem. It follows that if your reverse proxy logs full request
lines, those logs accumulate working management tokens. Treat them accordingly:
either do not log query strings for `/*/subscribe/*`, or hold those logs to the
same retention and access rules as the database. A queued mail, link included,
stays in `outbound_email` until it has been sent or has failed and is
`MAIL_RETENTION_DAYS` old.

**Unsubscribing leaves nothing about the person in the audit log.** It deletes
the subscription with its address, and clears the IP address and user agent from
every event the subscription recorded. The events stay, naming only the random id
of the subscription that is gone. With the audit log sink on, copies already
shipped keep both ([§13](#13-audit-log-sink)).

## 7b. Access governance

A prospect finds a gated document on the public portal and asks for it at
`/{locale}/request`, naming the documents they want. Nothing is stored against
a person until they confirm the address: the submission holds the email inline
and a magic link goes out. A submission nobody confirms is deleted four link
lifetimes after it was made. Following the link renders a confirmation page and
consumes nothing — enterprise mail gateways prefetch links to scan them, and
the POST is what spends the token. Confirming creates the requester, evaluates
the access rules, and either mints a grant or leaves the request in the staff
queue at `/admin/requests`. A grant makes the documents downloadable at
`/{locale}/access`, each copy watermarked with the recipient's name, company,
and the moment it was issued. The watermark deters and helps trace a leaked
copy; it is not tamper-proof. Every one of those steps writes an audit event.

**Access rules** live at `/admin/rules` and are matched against the email
domain by ascending priority; the first match decides. A pattern is either an
exact domain (`acme.example`) or a single leading wildcard
(`*.acme.example`) — deliberately not a general glob, because a pattern nobody
can reason about at decision time is worse than no rule. A wildcard directly over
a **public suffix**, under which unrelated organizations have their domains, is
refused: `*.co.uk` and `*.github.io` are, `*.acme.co.uk` is not. The list of
suffixes ships with the release, so a newer list arrives with an upgrade; the
rules page then marks an existing rule that the newer list would refuse, and the
rule stays in force until somebody changes it. The action is
`auto_approve`, `review`, or `deny`. A rule also names the **tiers** it may
approve — whole tiers, ticked individually — which applies to `auto_approve`
only. The tiers bound the documents a request names as well as any blanket it
asks for: a request naming a document at a tier the rule does not name goes to
the queue rather than being approved without it, so a rule that names none
approves no blanket and no document. An address matching no rule becomes a
pending request. A rule never decides a request whose scope
carries an agreement — an `nda`-tier document, or one in a group that carries
an agreement, whether named or reached through a tier: that request goes to the
queue for a person to decide.

**What a grant covers** is three independent sets: the documents named on it,
whole tiers, and whole **document groups**. None of the three implies the others.
A tier or a group means "including documents that join later", so a document
published at a granted tier, or added to a granted group, becomes downloadable
to everyone holding that grant without anybody revisiting it. That is the point
of them, and it is the thing to weigh before granting one.

**Document groups** live at `/admin/groups`. A group is a named, reusable bundle
of documents — a saved scope — not a group of people: an approver grants
"Customer pack" by name instead of ticking eleven boxes. Each group carries a
name and description per locale, which only staff read. **Membership is edited
from either side**: in the document's editor, beside the tier and category, or
on the group's own page. A group cannot be deleted while a
grant still includes it — the admin page says so and refuses — because deleting
it would silently narrow live access with nothing recording why. Revoke or
re-scope those grants first. Groups are invisible to the public portal: the
request form offers documents and per-tier blankets, never your internal
bundling.

**No new environment variables ship with document groups.** Everything about them
is content, edited in the admin surface.

**How long access lasts** comes from `ACCESS_GRANT_DEFAULT_DAYS`, overridden by
the value stored at `/admin/settings/access` — change it there and it takes
effect immediately, including for rule auto-approvals. Staff name a term in
days on any individual decision, and the expiry is derived from it. `ACCESS_GRANT_REMINDER_DAYS`
decides how long before expiry the requester is mailed; the reminder is sent
once per grant, and only while the grant has a document to download. Nothing expires the grant itself: every download path filters
on the expiry date, so access ends on its own with no job and no window in
which a lapsed grant still works. Revoking a grant at `/admin/grants` works the
same way — the next download attempt is a 404, with no restart and no cache to
invalidate.

**Why there is a page limit as well as a size limit.** Watermarking loads the
whole document, stamps every page, and re-saves it, so what a gated download
costs tracks page count rather than file size. Measured at the 25 MB
`MAX_UPLOAD_MB` ceiling: 16,200 pages take 9.1 seconds and 1.4 GB of resident
memory to serve once, while 100 pages of the same 25 MB take 0.4 seconds and
77 MB. `MAX_PDF_PAGES` is what bounds that. It is enforced when a file is
uploaded, so a document already in storage from before you lowered it keeps
working — re-upload it if you need the new limit applied.

**Two PDFs are worked on at a time.** Each container stamps watermarks, draws
acceptance records and company reports and checks uploaded PDFs in two threads
beside the one that answers requests, so a long document slows no page down.
Leave memory for two of the largest files at once: two of 19 MB and 1,000 pages
took about 700 MB, which the process may keep afterwards. They start with the
first PDF and end after half a minute without one. What asks while both are busy
waits its turn, uploads first. A PDF that takes longer
than a minute is given up: the download fails and is not recorded as one, and a
line with `"scope":"delivery"` in the container's log names the file. An
acceptance counts whether or not its record can be drawn: the record is tried
again (§7c). An upload whose check is given up is answered with a server error and
stores nothing: that is no verdict on the file, so it can be tried again.

**To erase a requester,** see [§10](#10-erasure-requests).

## 7c. Agreements and the NDA tier

A document at the **`nda` tier** is one nobody sees until they have accepted an
agreement. The tier alone is not the whole rule: a document group can carry an
agreement too, and then every document in that group requires it whatever tier
it sits at.

### Writing one

Agreements live at `/admin/agreements`. A **template** is the agreement as a
thing — "Mutual NDA" — with a name and description per locale. What people
actually sign is a **version** of it, and a version has a body per locale.

The body is Markdown, restricted to headings, paragraphs, bold, italic, ordered
and unordered lists, and horizontal rules. No tables, images, or raw HTML. The
restriction is checked when you save, not when somebody reads: an agreement that
cannot be rendered must never become one a person is asked to sign. The preview
on the version page is the same renderer the requester sees and the same one the
record PDF is laid out from — there is no second implementation for the two to
drift apart in.

**Publishing is all-or-nothing across your locales.** A version with a body in
German but not English cannot be published while both are enabled. Half a
contract is not a contract, and the alternative — showing somebody the other
language — is worse than showing them nothing. The version page names which
locale is blocking.

The **effective version** is the newest published, non-retired one that is
complete in every enabled locale. That is what a requester is shown and what an
approver may require. **Enabling a new locale therefore takes your agreements
out of force**: a version published without a body in the new language stops
being effective, and cannot be given one, because a published text is fixed.
Nobody can accept until you publish a new version, and the documents that need the agreement stay closed
until then, except to people you waived it for. The agreement page says so, and
its "New version" starts from the text published last, so only the new language
is left to write. Everyone who accepted before has to accept the new version, so
have the translation ready before you add the locale to `LOCALES`.

**A version becomes immutable the moment it is published**, whether or not
anybody has accepted it. After that nobody can edit its body, in the console,
through an agent or through the API — you publish a new version instead, and the
new version is a *new agreement* for the purposes of coverage: someone who
accepted version 2 does not thereby hold version 3. Everyone who needs the new
one will be asked to accept it. Weigh that before publishing over a wording
tweak, and read a draft through before you publish it.

**Versions retire; nothing is deleted.** Retiring a published version, from its
own page, takes it out of force: the newest published version that is still in
force and complete in every enabled locale takes its place, and if there is none,
grants that require the agreement are blocked until another version is
published. It does not touch the records of people who already accepted it, and
it cannot, because those records are the evidence the agreement exists for. An
agreement as a whole has no retirement of its own.

### Requiring one

When a request reaches `/admin/requests`, the decision page lists the agreements
the requested scope currently requires — the union of the agreements carried by
the groups those documents are in, plus the default agreement for anything at
the `nda` tier, restricted answers included once
[the portal shows them](#access-settings-visitors-see). **The default is set at
`/admin/settings/access`**, and an `nda`-tier document with no default
configured cannot be approved at all: the page says so rather than quietly
granting an ungated document.

For each agreement the approver either **confirms** it or **waives** it with a
reason. A waiver is recorded as a row, not as an omission — "we have this on
paper, signed last year" is a decision somebody made, and the record of it is
what stops the requirement being silently re-imposed later. What the page lists
is a proposal for the scope as requested; the decision itself works out again
what the scope you approve carries, so an agreement you did not see — because
you widened the scope, or the page was open while a colleague changed a group —
is required rather than left out. Only a waiver is ever taken from the form.

**An agreement can also be waived afterwards, on the grant.** A grant's page
lists the agreements it needs now, and each one nobody has accepted has a
**Waive** action with a reason, as long as the grant has not ended. This is the
way out when a grant waits on an agreement the requester holds on paper, or on
one with no version in force. If the grant was waiting for nothing else, its
term starts at that moment and the mail that tells the requester is queued. A
waiver cannot be taken back; to require the agreement again, revoke the grant
and decide a new request.

**The clock starts at acceptance, not at approval.** An approval with an
outstanding agreement mints a grant that confers nothing yet: it has no expiry,
and the requester has `NDA_ACCEPTANCE_DUE_DAYS` (or the value at
`/admin/settings/access`) to accept before the approval lapses. They get one
reminder before that deadline. When they accept, the term you chose starts
running from that moment — a prospect who took a week to read the agreement does
not lose a week of access. The grants page shows such a grant as *pending
acceptance* with no end date, and as *unaccepted* once the deadline passes.

**Requirements are frozen at approval, and re-checked at delivery.** What the
approver confirmed is what the grant waits on. But a document can gain an
agreement afterwards — you add it to a group that carries one, or move it to the
`nda` tier — and from that moment it stops being downloadable to anyone who has
not accepted, without you revisiting a single existing grant. This only ever
takes documents away, never adds them.

### What a person signs, and what is kept

The requester reads the agreement at `/{locale}/access/agreements`, types their
name, and accepts. Only an agreement something asks of them can be accepted
there — a grant of theirs, or a request of theirs still waiting for a decision;
any other agreement is neither shown nor recorded, so signing is never a way
for a person to let themselves in. That produces an **acceptance record**: a PDF carrying the
exact text they were shown, their typed name, email, company, the timestamp in
UTC, the IP address, and the SHA-256 of the text. It is stored, mailed to them,
mailed to `STAFF_NOTIFICATION_EMAIL` if you have set one, and downloadable from
their access page afterwards.

The acceptance counts, and the access it opens starts, before the PDF exists. The
server that took it creates the record right afterwards, usually within seconds;
until then the access page says that the record is not ready. If that fails, or
the server stops in between, the jobs `records:draw` and `records:retry` (§7a) try
again for as long as it takes, so with `RUN_JOBS=false` everywhere such a record
stays missing. The record states the text, name, company, address, time and IP
address of the acceptance, whenever it is created; the agreement's name in its
heading is the one it has at that moment. Records missing after 15 minutes are
listed under **Needs attention** in the console, and a failure is logged with
`"scope":"acceptance-records"` and the ids of the acceptances. An erasure cancels
a record that is still to be created.

The hash is what makes it evidence: the record pins the exact bytes that person
saw, and a published version can no longer be edited, so the two agree
permanently.

**An erasure request does not erase the acceptance.** The name, address, company
and hash on it stay — either the record identifies the counterparty or it should
not be retained at all, and a record saying somebody once typed a name is the
same as not keeping one. The *rendered PDF* is deleted, because it says the same
things in richer form and the columns already hold what the exemption needs.
Everything else about that person is erased as usual. See
[§10](#10-erasure-requests).

### Per person or per company

`/admin/settings/access` offers an **acceptance scope**: `person` or `domain`.

`person` is the default and means what it says — each individual signs.

`domain` means one signature covers everyone at that company's email domain.
This is what DACH practice usually expects and what Conveyor defaults to, and it
is a real widening: a colleague of the person who signed gets access without
signing anything, and without a record naming them. It is bounded to domains an
`auto_approve` rule matches, so a free-mail address that reached you through a
hand-approval cannot spread coverage to everybody else on that provider. It
only ever widens: a person's own acceptance still counts for them at a domain no
rule matches, so switching to `domain` takes access away from nobody. Turn it
on deliberately, not by default.

### Typefaces

The acceptance record and the download watermark embed four faces of Source Sans
3 (SIL OFL 1.1, bundled), covering Latin, Latin Extended, Greek and Cyrillic in
about 1.2 MB. A standard PDF font would mangle `Łukasz` or `Şule` into question
marks, and on a contract the mangled string is the typed name standing in for a
signature.

If your signatories write in a script that is not covered — CJK, for instance —
put four TTFs named `regular.ttf`, `bold.ttf`, `italic.ttf` and `bold-italic.ttf`
into a directory and point `NDA_FONT_DIR` at it. Four faces, not one: the
Markdown subset admits bold and italic, and therefore both at once, and a
bold-italic run with no face to draw it is a silent substitution inside a
contract.

Text outside the loaded font's coverage does not fail anything. Each run of
characters the face cannot draw is replaced **in the rendering** by the code
points themselves — `[U+7530 U+4E2D U+592A U+90CE]`, at most six named per run —
so the output stays legible, stays attributable, and says plainly which
characters it could not draw. This applies to both PDFs the product generates:
the per-recipient **watermark** on a gated download, and the **acceptance
record** emailed to both parties, where the signatory's name, the agreement title
and the company are all affected.

That degradation is deliberately visible. Before, such text was drawn as
anonymous `.notdef` boxes — which looks like a watermark rather than like a
problem, and would have vanished altogether under a face whose `.notdef` is
empty. Nothing stored or hashed ever degrades: the recorded name is the name the
signatory typed, and the template SHA-256 is taken over the template body, not
over the rendering. Supply the four faces before you need them and you will never
see an escape.

## 7d. The portal's look, and what visitors see

Everything in this section is set in the console under **Settings → Branding** and
**Settings → Access**, and takes effect on the next page load. The theme reaches
pages through `/branding.css`, which a shared cache in front of the deployment
may hold for up to five minutes (`s-maxage=300`), so behind such a cache a theme
change can take that long to appear. None of it needs a restart or an
environment variable. Changes are recorded in the audit log like every other
setting.

### Theme fields

| Field | What a visitor sees | When you set nothing |
| ----- | ------------------- | -------------------- |
| Organisation name | In the header and footer when there is no logo, and in the home page title, "{name} Trust Center". Up to 120 characters. | "Trust Center", and the title reads "Trust Center". |
| Home page heading and introduction | The home page's main heading and the paragraph under it, which is also the page's description for search engines. Set per language; up to 120 and 400 characters. | The portal's own heading in that language, with no paragraph under it; search engines get a short general description. |
| Primary colour (the accent) | Links, the focus ring, the current navigation entry, status pills and the tinted bands. It is darkened automatically where needed so text and the focus ring stay readable, and lightened in dark mode, keeping its hue. | A deep teal-blue, `#1c6b80`. |
| Main button colour | The background of the one main button on each screen, such as "Request access". It is never darkened; the text on it is your text colour or white, whichever reads better. | The primary colour. |
| Background and text colour | The page ground and body text in the light colour scheme. The footer is drawn in your text colour. | White and near-black. |
| Corners | Crisp (4 px) or soft (8 px) rounding on cards, buttons and fields. Status pills are always round. | Soft. |
| Body text weight | Light (300) or regular (400) for paragraphs. Light suits a fine typeface and is harder to read. | Regular. |
| Typeface | The whole portal set in your face. | Atkinson Hyperlegible Next, bundled. |
| Logo | The header, on light grounds. PNG, SVG or WebP. | The organisation name as text. |
| Logo for dark backgrounds | The footer, and the header in dark mode. | Your logo on a small light tile wherever the ground is dark, so a dark wordmark never sits on a dark ground. |
| Imprint and privacy links | Footer links; the privacy link also appears in the request form's privacy line. | Not shown. |
| Contact email | Offered where a visitor may be stuck: the search page when nothing matches, and a signed-in visitor's page when nothing is shared with them. | Not shown. |
| Security contact email | "Report a vulnerability" in the footer, and `security.txt` (below). | Neither. |
| Vulnerability policy link | Where "Report a vulnerability" leads. Without it the link opens a mail to the security contact. | — |
| Status page link | "Service status" in the footer and as a row in the home page's "At a glance" panel. | Not shown. |

The portal follows the visitor's light or dark setting and nothing else. Your
background and text colours define the light scheme only: two colours say
nothing about how a brand should look on a dark ground, so the dark scheme comes
from the product's own palette with your primary and button colours carried
over.

The console takes only the logo and the organisation name. Its colours,
typeface and corners stay the product's own, whatever the theme says; the
branding settings page says so ("Not this console"), and each staff member
chooses the console's light or dark look from its top bar.

### Colour checks

The settings screen refuses a theme that would make the portal hard to read, and
says which field and why:

- **The main button colour** must reach a contrast of 4.5:1 with either your
  text colour or white. If neither does, choose a darker or lighter colour.
- **The background** must be light (relative luminance of at least 0.85).
  Panels are white and the footer uses your text colour, so a dark background
  breaks the light scheme.
- **The text colour** must reach 7:1 against both your background and white,
  because the same colour is the footer's ground.

### Typeface

Choose a family from **Google Fonts**, or upload the font files yourself.

**Google Fonts.** The picker lists Google's open-source families. When you
save a choice, this server downloads the family's faces in the weights the
portal uses (300 to 700 upright, 400 and 700 italic, as far as the family has
them), checks them as it checks uploads, and stores them like uploaded files; the settings page then shows a sample from those copies. The
family list is fetched once a day. If this server cannot reach Google, the
picker offers the fifty most used families from a list bundled with the
release, and a download that fails says so; upload the files instead. Families
no web font can carry (Chinese, Japanese and Korean faces, and any whose file
is several megabytes) are not offered: upload a subset with the scripts you
need. Every face, downloaded or uploaded, is stored and served as WOFF2. The
server's requests go to `fonts.google.com`, `fonts.googleapis.com` and
`fonts.gstatic.com`, and only to addresses it has checked are public. The
console and the portal themselves never contact Google. Set
`GOOGLE_FONTS_ENABLED=false` for a server that must not reach out at all: the
picker then disappears and upload is the only way.

**Upload.** Drop any number of `woff2`, `woff`, `ttf` or `otf` files at once,
each at most 4 MB as uploaded and 1 MB once re-wrapped as WOFF2 (a TrueType
file shrinks to about a third), up to twelve per typeface and 30 MB in one
save; more than that goes in two saves. Each file's weight and style are
read from the file itself (`OS/2` and, for a variable font, its `wght` axis),
so a variable font covers its whole weight range and an italic is used for
italic text. A file whose weight cannot be read, or that covers a weight and
style another file already covers, is refused with a sentence saying which.
**One file must cover weight 400, upright**: the portal sets its text in it. A
weight without a file of its own is drawn with the nearest one there is.
Uploaded files join those already uploaded; they replace a Google Fonts family.

Each face has its own remove button, and "Use the product's typeface" removes
them all. The face that covers 400 can only go last.

The files are served from your own deployment (`/api/branding/font/{face}`),
cached long under an address that changes with each new file, so no visitor's
browser contacts a font service. **You need a licence for web use of every file
you upload.** A desktop licence usually does not cover serving the file to
browsers. Google Fonts families are published under licences that allow it
(the SIL Open Font License, the Apache License or the Ubuntu Font Licence), and
the settings page names the one that applies.

### Security contact and `security.txt`

When a security contact email is set, the deployment serves
`/.well-known/security.txt` ([RFC 9116](https://www.rfc-editor.org/rfc/rfc9116))
with your contact, your vulnerability policy if set, the enabled languages, its
own canonical address, and an `Expires` date **one year after the branding
settings were last saved**. Without a contact the address answers 404.

The settings page shows that expiry date. Re-save the branding form before it
passes to renew it: an expired file is not served at all, because the RFC says an
expired file must not be used. A contact stored before this feature existed has
no save date to count from, so the file appears only after the first save.

### Access settings visitors see

- **Typical response time** (none, one, two, three or five working days). When
  set, the request page's "We review your request" step says how long it usually
  takes. When it is "Not stated", the page makes no promise about time.
- **Tell visitors that personal email addresses are not accepted.** This only
  adds a sentence to the request form's email hint. It declines nothing: to
  actually refuse such addresses, add an access rule for them
  ([§7b](#7b-access-governance)).
- **Show restricted answers to people with access.** Off by default. An answer
  published on the `request` or `nda` tier is never on the FAQ page or in the
  search. With this on, a signed-in requester reads such answers at
  `/{locale}/access/answers`, linked from their documents. Existing answers
  appear at once, so read through them before you turn it on.
  - Only a grant for the **whole tier** opens answers. One that names documents
    or groups opens none.
  - An `nda` answer needs the default agreement, accepted or waived, and with no
    default agreement none is shown. It needs it as an `nda` document does: an
    approval of the whole tier lists the agreement even when no document needs
    it, access starts once it is accepted or waived, and a request that an
    access rule would approve by itself goes to a person instead.
  - Turning this on, or publishing the first `nda` answer, therefore also asks
    people who already have access to the whole `nda` tier for the agreement.
    Access that has started keeps running; what else it covers stays open.
  - Every time somebody opens the page, the audit log gets one
    `requester.answers_viewed` event with the number of answers, their tiers and
    the language, not which answers they were.

### Search

Every portal page offers a search field leading to `/{locale}/search`. It
searches **published, public content only**: document names and summaries (of
every access level, because a restricted document's name and summary are already
on the documents page), security controls, public answers, subprocessors and
updates, in the visitor's language with the usual fallback. Internal answers,
drafts and file contents are never searched. Results are capped at 50, and each
address may search 60 times a minute. The results page is marked `noindex` and
`robots.txt` disallows it, so search engines do not index it, and it sets no
cookie.

### The portal as text, for AI assistants

`/llms.txt` is the whole portal as one Markdown file, for assistants and other
programs that read text better than pages: certifications, documents, security
controls, subprocessors, public answers, the latest ten updates and the contact
links. It holds **published, public content only**, under the same rules as the
pages: a document shared on request appears with its name, its summary and a
link to the request form, as on the documents page, and never with a download.
There is nothing to turn on.

`/llms.txt` is in the default language and links to the other enabled ones at
`/{locale}/llms.txt`. It is cached like the pages and sets no cookie. A program
that follows a "Download PDF" link in it is counted as a download, as it would be
from the documents page; `robots.txt` asks crawlers not to.

### Watermarked downloads

A signed-in visitor's single download is read into memory and watermarked for
them before it is sent. Each container takes at most four at a time, of which two
are being stamped and the others wait (§7b); a fifth request in that moment is answered `503 Service Unavailable` with
`Retry-After: 10`. A place is freed as soon as the watermarked copy exists, so a
download that is not read never keeps anyone else waiting. It is cut off after
the time a 1 Mbit/s line needs for it plus half a minute, as an archive is
below.

### "Download all"

A signed-in visitor with two or more ready documents can download them as one
ZIP file. Each file in it is watermarked exactly as a single download would be,
and each is recorded in the audit log as its own download. It is all or
nothing: if any file cannot be delivered, or the archive would exceed 200 MB,
nothing is sent and nothing is recorded, and the single downloads still work.
Each address and each person may build ten archives an hour.

**Allow 1 GB of temporary disk space.** Each file is written to the temporary
directory as soon as it is watermarked, and the archive is sent from there. A
container makes at most two archives at a time, and sends as many as there is
room for: all archives being made or sent take at most 1 GB per container. One
that is being made counts with the full 200 MB, and with its real size once it
is complete. When two are being made already, or there is no room for another,
the person is sent back to the page, which asks them to try again shortly or
download the files one by one.

The directory is `/tmp`, which in the published image is part of the container's
writable layer, so there is nothing to set up. Outside the image, `TMPDIR` can
name another. The files have no name: `ls` and `du` do not show them, `df`
counts them, and the system frees their space when a download ends or the
process stops, however it stops.

**A container with a read-only file system needs a writable `/tmp`** for this:

```yaml
services:
  app:
    read_only: true
    tmpfs:
      - /tmp:size=1g
```

A `tmpfs` is memory, and what is written to it counts towards the container's
memory limit. Mount a volume that user 65532 can write to at `/tmp` instead if
that is too much; no backup needs it.

**Without a writable temporary directory, or when its disk is full, the
watermarked files stay in memory.** The archive then keeps one of the two places
until its download has finished, so size memory for two of them, about 400 MB on
top of ordinary use. The container's log has a line with `"scope":"delivery"`:
once per start when no file can be created, and each time the disk is full.

**A download that is not read is cut off** after the time a 1 Mbit/s line needs
for it plus half a minute, about 28 minutes at 200 MB.

**One person has at most one archive at a time.** Whoever starts a second
archive while their first is being built or sent is sent back to the page, which
says so; that start does not count towards the ten an hour. They can start again
as soon as the download has finished, failed or been cancelled. When a
connection breaks off without the server noticing, they can after the time limit
above. An archive given up while it is being built still counts until it is
built. This is counted per container, so with several replicas a person can have
one on each.

### "Download all public documents"

The home page offers the public documents as one ZIP file, with a button that
posts to `/{locale}/documents/pack`, whenever at least one of them has a file to offer
and the files together stay within the ceiling below. The archive holds one file per public document: the one in the visitor's
language or, where there is none, the one in the default language, or else in
another enabled one. The documents page offers the same file and says when it is
in another language. No sign-in is needed. The files are the ones the single downloads serve,
untouched, and each is recorded in the audit log as its own download, with no
person attached. The same all-or-nothing rule and 200 MB ceiling apply: every
file is read through once before the first byte is sent. The archive is then sent
straight from storage and never held in memory, so any number of visitors can
download it at a time, and a slow one keeps nobody waiting. A download is cut off
after the same time limit. Each address may build ten an hour;
an IPv6 address is counted by its /64 network. The response is `no-store` and
sets no cookie: every download is recorded, so no cache may answer in its
place. Only a `POST` builds the archive, so a crawler, a link preview or a
prefetch cannot record downloads nobody made: `GET` and `HEAD` are answered
`405` and build, record and count nothing. The button carries no token, so the
home page stays cacheable; a form posted from another site is refused by the
app's cross-site check.

## 8. Reverse proxy

The container serves plain HTTP. Terminate TLS in front of it and forward both
`X-Forwarded-For` and `X-Forwarded-Proto`.

**Set `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH` to the number of proxies
you trust.** Without them every audit event records the proxy's address instead
of the visitor's, which makes the download trail worthless — and that trail is
most of why this product exists. The portal's per-address rate limits read the
same address, counting an IPv6 client by its /64 network and an IPv4 client by
its address, so without the header every visitor shares the proxy's allowance:
one visitor who uses it up can stop everyone from signing in, requesting access,
searching or connecting an agent until it resets.

### If you serve plain HTTP, set `ORIGIN`

`adapter-node` compares every form POST against the origin it believes it is
serving, and with neither `ORIGIN` nor `PROTOCOL_HEADER` set it **assumes
`https`** plus the `Host` header. Behind a TLS-terminating proxy — the setup
above — that assumption is correct and there is nothing to configure.

Serve the container over plain HTTP without either variable and every form
submission is refused as a CSRF origin mismatch: the access request form, the
magic-link verification POST, and every admin form. `GET`s are unaffected, so the
portal looks perfectly healthy and nothing can be submitted, which is a hard
failure to read from the outside. Either:

- `ORIGIN=http://trust.example.com` — pin the origin outright; or
- `PROTOCOL_HEADER=X-Forwarded-Proto` — derive the scheme from the proxy, which is
  the better choice when one deployment answers on more than one hostname.

**`BASE_URL` will not do this for you.** It is this application's own setting, for
canonical URLs, the sitemap and the OIDC redirect; the adapter never reads it. The
two can disagree, and when they do, `BASE_URL` is what appears in links while
`ORIGIN` is what decides whether a POST is accepted.

### Caddy

```caddy
trust.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Caddy sets both forwarded headers by default. With Caddy directly in front of
the app, `XFF_DEPTH=1`.

### nginx

```nginx
server {
	listen 443 ssl http2;
	server_name trust.example.com;

	ssl_certificate     /etc/letsencrypt/live/trust.example.com/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/trust.example.com/privkey.pem;

	# At or above BODY_SIZE_LIMIT, or uploads fail at the proxy.
	client_max_body_size 40m;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_set_header Host              $host;
		proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}
}
```

If a CDN sits in front of nginx, raise `XFF_DEPTH` to match.

### Health checks

`GET /healthz` answers `200 ok` once the server is listening, which it does
only after the configuration, the storage check and the migrations have passed.
The image declares it as its `HEALTHCHECK`, so Docker, Compose and Swarm use it
without further configuration; elsewhere, point a liveness or readiness probe at
it. It deliberately does not query the database: a check that fails while
Postgres is down would restart every replica at once, which cures nothing.

## 9. What this deployment does not send anywhere

- **No telemetry by default.** Nothing reports usage, versions, or errors to us
  or to anyone else, and with `OTEL_EXPORTER_OTLP_ENDPOINT` unset the
  application loads no OpenTelemetry SDK at all. If you set it, traces and
  metrics go to **your** collector and nowhere else — never to us — and they
  carry no personal data by design (§11).
- **No third-party requests from the portal.** No CDN, no web fonts, no
  analytics. A Content-Security-Policy with every source at `'self'` and no
  `unsafe-inline` makes the browser enforce it. A typeface chosen from Google
  Fonts is downloaded by the server once, when it is saved, and served from
  your deployment like an uploaded one (`GOOGLE_FONTS_ENABLED`).
- **No cookies for public visitors.** The product sets exactly two session
  cookies, both after someone signs in and neither on a public page: the staff
  session, which the `__Host-` prefix requires be scoped to the whole site, and
  the requester session, scoped to `/{locale}/access`. A staff sign-in in
  progress also holds a few short-lived cookies. A visitor who never signs in
  is never given one.

- **Google Fonts, from the server, unless you turn it off.** When someone opens
  the branding settings page, this server fetches Google's list of font
  families from `fonts.google.com/metadata/fonts`, about 3 MB of JSON, at most
  once a day; while Google cannot be reached it asks again at most every ten
  minutes, and only when that page is opened. Nothing else in the product asks
  for it. Saving a family from the picker downloads that family's files from
  `fonts.googleapis.com` and `fonts.gstatic.com` once. The requests carry
  nothing about your deployment, your staff or your visitors beyond the server's
  own address and the family's name. `GOOGLE_FONTS_ENABLED=false` stops all of
  it: the picker disappears and typefaces are uploaded only.
- **A vendor's website, from the server, when staff ask for its logo.** On a
  subprocessor's page in the console, entering the vendor's website domain
  makes this server look for that site's own icon: its home page, the icons
  its head declares on the same site, and `/favicon.ico`, over HTTPS and only
  at public addresses: a few small requests, given up on after eight seconds. It
  happens only when a person enters a domain or presses the button for it, at
  most 30 times in ten minutes per person, and never for an agent. The logo is
  stored when the subprocessor is saved and served from your deployment, so
  visitors' browsers never contact the vendor. The requests carry nothing about
  your deployment, your staff or your visitors beyond the server's own address.
- **No outbound events unless you configure them.** `EVENT_EGRESS_ENABLED` is
  unset by default, and with it unset nothing is delivered to anywhere, no
  matter what is set up in the database. If you turn it on and add a webhook,
  this deployment POSTs events to **your** URL; if you add a notification
  channel, it posts messages to Slack (`slack.com`) or Microsoft
  (`login.microsoftonline.com`, `smba.trafficmanager.net` and, once Teams reports
  a click, `login.botframework.com`). It sends nothing
  anywhere else, and never to us (§12). The first three bullets above are
  unchanged by that: egress is
  server-to-server, so the portal still makes no third-party request from a
  visitor's browser, still loads no foreign origin, and still sets no cookie
  for a public visitor.

These are not promises to take on faith. `tests/e2e/security.spec.ts` asserts
each of them on every run: it records every request the portal makes and fails
on any foreign origin, checks the policy header, and checks the cookie jar is
empty. Run `pnpm test:e2e` against your own build. That spec covers the
browser-side claims, which is the whole of what it ever claimed to cover —
enabling egress does not weaken it, because what egress sends leaves the
container, not the page.

## 10. Erasure requests

A requester — someone who asked for a gated document and confirmed their email
address — can be erased from `/admin/requesters/{id}`. Purging is immediate and
**cannot be undone**; nothing in this database keeps a copy of what it cleared.

**If you have enabled the audit log sink (`AUDIT_SINK_ENABLED`), read this
before you tell anyone their data is gone.** Audit events shipped to the sink
before the purge are already in your object storage, carrying the IP address,
user agent, actor id and subject id this clears. The purge does reach the sink:
each pseudonymized row ships again with those columns nulled, so the sink ends up
holding both the original and the corrected copy. Removing the original is a
deletion in your bucket, and whether you can perform it depends on the lock mode
you chose — under the recommended governance mode you can, under compliance mode
nobody can until the retention period expires. See
[§13](#13-audit-log-sink).

**What it removes**

- The person's name, company, company domain, notes, and email address on their
  `requester` row. The email is replaced with a unique unusable placeholder
  rather than emptied, because the column is unique and NOT NULL.
- Their name, IP address, and user agent from every notification queued or sent
  to them, and the payload of every one of those notifications. A notification
  still waiting to go out is stopped.
- Their actor id, IP address, and user agent from every audit event they caused.
- Their id, and the id of every agreement acceptance of theirs, from every audit
  event about them, whoever caused it. The acceptance record itself is kept (see
  below) and names them, so its id would lead back to them.
- The purpose they wrote on each of their requests, and the text of every
  question staff asked about one.
- Their place in the queue: a request nobody has decided is closed. No mail is
  sent, the log records `access_request.closed`, and the insights count it as
  neither approved nor denied.
- Their subscription to update notifications, if that address has one, and the IP
  address and user agent on its audit events.
- What a notification channel shows of them in Slack or Teams, shortly afterwards
  ([§12](#messages-that-change-after-they-are-sent)).
- Every session of theirs, with the IP address and user agent it was opened from,
  and every sign-in link sent to them.

**What it deliberately keeps**

- **The audit events themselves.** They are pseudonymized, not deleted: the
  record that a document was downloaded at a particular moment survives, without
  the record of who downloaded it. Only an erasure modifies `audit_event`: this
  purge, the end of a subscription, and the sweep of requests nobody confirmed.
  All are column-scoped to the identifiers above — a database trigger refuses
  every other change, and every DELETE.
- **The company's domain on the events of their requests and invitations.** The
  audit log treats it as company data: it says which company asked, not who. If
  you give access to people whose domain is their own name, weigh that before you
  promise them otherwise.
- **The `requester` row itself**, blanked. Their grants and requests reference
  it, and dropping the row would take that history with it.
- **Their grants and requests**, which continue to show what was asked for and
  what was decided, including the reason staff gave for a decision.
- **The identifying columns on any agreement they accepted** — the typed name,
  address, company, domain, and the hash of the text. This is the one exception
  to everything above, and it is confined to `nda_acceptance`: either the record
  identifies the counterparty or it should not be retained at all, and a record
  saying somebody once typed a name is the same as not keeping one. The rendered
  PDF of that record *is* deleted, since it says the same things in richer form.
  Keeping the company domain is also what lets a colleague stay covered under
  `domain` acceptance scope when the one person who signed is erased. See
  [§7c](#7c-agreements-and-the-nda-tier).

**What it does not do**

It does not revoke their grants. A purged requester holds no session and cannot
sign in, so the grants are unreachable, but revoke them explicitly from
`/admin/grants` if your retention policy calls for it.

The purge writes its own audit event, `requester.purged`, naming the staff
member who performed it and how many events were pseudonymized. It does not say
who was erased; the blanked `requester` row holds the time of its erasure.

**What can still be connected afterwards**

- **The events of one access request, or of one grant.** They keep that
  request's or grant's id, so that the log still shows who approved what. The
  log alone does not say whose request it was, and the request's row no longer
  does either.
- **Through the database, a request or grant to the person's other requests, and
  to an agreement they accepted.** Those rows still reference the same blanked
  `requester` row. Somebody with access to the database can go from a request to
  the acceptance record, which keeps the name; where the person accepted no
  agreement, the path ends at the blanked row.
- **Events written in the same moment.** Events of one HTTP request share a time
  and, with telemetry on, a `request_id`. The requests a purge closes are
  recorded together with it.
- **A watermarked copy to its download.** A `document.downloaded` event keeps the
  random id stamped into the file, so a copy that turns up can be traced to its
  download. The copy itself names its recipient.

## 11. Telemetry

Off unless you set `OTEL_EXPORTER_OTLP_ENDPOINT`. With it set, the application
exports traces and metrics to your own OTLP/HTTP collector — never to us, and
never anywhere you have not configured.

**What it sends.** One span per HTTP request, named for the matched route; one
per background job tick and per mail send; two per document download — the
mediated read out of storage, with the watermarking nested inside it, so a slow
download tells you whether the time went to storage or to stamping, and its
`document.queued_ms` how much of that was waiting for a free thread; and one
around the migration step at boot, so a deploy that is slow to come up tells you
whether the migration is the reason. The
metrics are request duration, job tick duration and outcome, the depth of the
outbound mail queue, the mail given up on, and what event egress (§12) and the
audit sink (§13) deliver. Every audit event written during a request carries that
request's trace id in `request_id`, so an access in the audit log and the trace
that produced it are the same identifier.

**What it never sends.** No email address, requester name, company, IP address,
user agent, session or magic-link token, URL query string, or SQL parameter.
This is a hard boundary, not a setting: telemetry leaves the reach of the
erasure path in §10, so it carries nothing that erasure would need to reach.
`tests/unit/telemetry-request.test.ts` asserts it on every run. The server's
error log holds to the same line: an unexpected error is logged by its name and
code, never by its message, which can quote what a visitor sent.

**The two mail gauges are the ones to alert on.** Nothing in this deployment
sends mail inline — everything is queued and drained by the job runner — so a
broken SMTP configuration looks perfectly healthy from the outside while the
queue grows. Alert when `trustcenter.mail.queue.depth` rises without falling:
mail is waiting. Alert when `trustcenter.mail.failed` rises: it counts the mail
given up on in the last seven days, as the console lists it, and that mail has
left the queue, so the depth alone falls while mail is lost. Sending a mail again
lowers it. Note that a deployment with no `SMTP_URL` is a supported configuration
in which the depth grows forever by design.

**Where export failures show up.** A malformed endpoint refuses to boot, but a
well-formed one pointing somewhere unhelpful cannot be caught before the first
export is attempted. Those failures — a 404 from a collector that does not
serve `/v1/traces`, a 401 from a stale token in `OTEL_EXPORTER_OTLP_HEADERS`, a
refused connection — are written to the container log as structured JSON with
`"scope":"telemetry"`, the same shape a failing background job uses:

```sh
docker compose logs trust-center | grep '"scope":"telemetry"'
```

Nothing is logged when telemetry is off. A trailing slash on the endpoint is
tolerated: it is stripped at startup, so `https://otel.example:4318/` and
`https://otel.example:4318` behave identically.

Only the four `OTEL_*` variables in §3 are read. Other standard OpenTelemetry
environment variables are deliberately ignored, because every setting in this
application is validated once at startup and a typo must refuse to boot rather
than silently export nothing.

## 12. Webhooks and notification channels

Off unless you turn it on. With `EVENT_EGRESS_ENABLED` unset, nothing you
configure here sends anything and no request leaves the container — the switch
lives in the environment precisely so that "does this deployment call out?" is
answerable with `docker inspect`, without a database.

There are two ways to hear about what happens here:

- A **webhook** is a URL this deployment POSTs a signed JSON event to, for
  another program: an n8n workflow, your own receiver, a CRM. It follows
  [Standard Webhooks](https://www.standardwebhooks.com). You add one under
  **Integrations**.
- A **notification channel** is a channel in Slack or Microsoft Teams that gets a
  message, for people. You add one under **Notification channels**.

Both are admin-only: they decide where a prospect's name and address get sent.

### The three variables

They are in §3 with the rest; repeated here because this is the section you
are reading when you set them.

| Variable | Default | What it does |
| --- | --- | --- |
| `EVENT_EGRESS_ENABLED` | `false` | The switch. Off, webhooks and channels can be configured but nothing is sent. |
| `EVENT_SIGNING_KEY` | — | Root key, at least 32 characters. Required before a webhook can be saved; channels do not need one. |
| `EVENT_EGRESS_ALLOW` | — | Comma-separated `host:port` entries permitting delivery to private address ranges. Only needed for a receiver inside your own network. |

**Which addresses are refused whatever you list.** Loopback, link-local
(including the cloud metadata endpoint at `169.254.169.254`), unspecified,
multicast, broadcast, the reserved, documentation and benchmarking blocks
(`198.18.0.0/15` among them, so a DNS proxy that answers with fake addresses
from that range cannot be used), and the IPv6 prefixes that carry an IPv4
address inside (IPv4-compatible, SIIT's `::ffff:0:0:0/96`, the local-use NAT64
prefix `64:ff9b:1::/48`, 6to4 and Teredo). An IPv4-mapped address and one on
the well-known NAT64 prefix `64:ff9b::/96` are judged as the IPv4 address they
carry, so a host with IPv6 only behind DNS64 reaches IPv4 receivers, and a
private one among them is admitted exactly as its IPv4 address would be. The
same list guards the fetch of an agent's client
metadata document.

Generate a key with `openssl rand -hex 32`. It is never stored: each endpoint's
secret is derived from it, so a stolen database backup yields every endpoint
row and still no ability to forge a signature. The flip side is that changing
`EVENT_SIGNING_KEY` re-keys every endpoint at once — the application stores a
canary on first use and halts delivery, loudly, if the key it boots with does
not match the one the canary was written with. That is deliberate: restoring a
backup into an environment with a different key would otherwise silently
invalidate every signature you have configured downstream.

### What a webhook sends

Envelope keys are `snake_case`; keys inside `data` are `camelCase`, because
`data` is domain state and the envelope is wire format. A real
`access_request.pending` body:

```json
{
  "type": "access_request.pending",
  "timestamp": "2026-09-03T09:14:22.108Z",
  "event_id": "3f2b0c7e-8a41-4d55-9e0a-1c2d3e4f5a6b",
  "seq": "48213",
  "verified": true,
  "subject": { "type": "access_request", "id": "9c1e5a3d-…" },
  "actor": { "type": "requester", "id": "5d7f2b91-…" },
  "summary": "Access request pending — Acme GmbH",
  "link": "https://trust.example.com/de/admin/requests/9c1e5a3d-…",
  "data": {
    "name": "Alex Fischer",
    "email": "alex.fischer@acme.example",
    "company": "Acme GmbH",
    "companyDomain": "acme.example",
    "requestId": "9c1e5a3d-…",
    "status": "pending",
    "justification": "Vendor security review",
    "requested": {
      "tiers": ["request"],
      "documents": [{ "id": "b7d0c2f4-…", "slug": "soc-2", "title": "SOC 2 report", "tier": "nda" }]
    },
    "termDays": 90
  }
}
```

`timestamp` is when the event happened. `seq` is a **string**, not a number. It
is a 64-bit integer and a consumer parsing it as a JSON number loses precision
above 2^53 — which matters, because `seq` is what lets you detect that you
missed something.

`subject` is `null` for an event that has none, and for an event about a person
whose data was erased before the event was sent.

### Verifying the signature

Every webhook is signed, and carries three headers:

| Header | |
| --- | --- |
| `webhook-id` | The delivery's id, the same for every attempt. **This is your idempotency key** — see below. |
| `webhook-timestamp` | When this attempt was sent, in Unix seconds. |
| `webhook-signature` | `v1,<base64>` and, after a rotation, a second one behind a space. |

Use one of the [Standard Webhooks libraries](https://github.com/standard-webhooks/standard-webhooks/tree/main/libraries).
Show the endpoint's secret on its page under Integrations; it starts with
`whsec_` and goes into the library as it is:

```js
import { Webhook } from 'standardwebhooks';

const event = new Webhook(process.env.TRUST_CENTER_WEBHOOK_SECRET).verify(rawBody, headers);
```

`rawBody` is the body as it arrived, before any JSON parsing. Without a library:
the key is the base64 after `whsec_`, decoded, and the signed text is
`${id}.${timestamp}.${rawBody}`, as HMAC-SHA256 in base64. Refuse a timestamp
more than a few minutes off, compare in constant time, and accept the request if
**any** of the signatures matches.

"Replace signing secret" on the endpoint's page bumps the secret's version. Until
the next replacement, deliveries carry a signature made with the previous secret
too, so you can update your receiver without dropping any. Rotating
`EVENT_SIGNING_KEY` itself does not: it re-keys every webhook at once, and the
canary halts all sending until it matches.

### Notification channels: Slack

You register a Slack app of your own. For sending messages it needs no address of
yours.

1. At `api.slack.com/apps`, create an app in your workspace.
2. Under **OAuth & Permissions**, add the bot scope `chat:write` and install the
   app.
3. Set `SLACK_BOT_TOKEN` to the bot token (`xoxb-…`) and restart.
4. In Slack, add the app to the channel (`/invite @your-app`).
5. Copy the channel's link in Slack and paste it under Notification channels.
   Press **Send test message**.

### Approving and denying from Slack

Off unless you set it up. A message about a waiting request then has the buttons
**Approve** and **Deny**.

1. In your Slack app, copy the **Signing Secret** under **Basic Information**, set
   it as `SLACK_SIGNING_SECRET` and restart.
2. Under **Interactivity & Shortcuts**, turn interactivity on and set the request
   URL to `<BASE_URL>/api/chat/slack`. Slack must reach that address from the
   internet. If a sign-in proxy stands in front of this deployment, exempt exactly
   that path. Until the secret is set, it answers 404.
3. On the channel's page, turn on **Let people approve and deny from this channel**.

Being in the Slack channel gives nobody a right to decide. Each person connects
their own Slack account once: their first click asks for a code, which they create
under **Chat account** in the console. Every click then checks that the person is
an approver or administrator, is not disabled, and has signed in to the console
within `AGENT_SIGNIN_MAX_AGE_DAYS`. Ending somebody's access under **Sign-in**
disconnects their Slack account too.

**Approve** grants everything that was requested, for the default term. Whatever
needs an agreement can only be approved in the console, and so can another term,
another scope or a reason for a denial. The audit log names the person, and says
that the decision came through Slack. A request signed more than five minutes ago,
or by anybody but your Slack app, is refused, and so is a click by a guest from
another workspace.

### Notification channels: Microsoft Teams

You register a bot of your own. For sending messages it needs no public address.

1. Register the bot for **your tenant only** (single tenant), with the Teams
   developer tools or as an Azure Bot with the Teams channel switched on. Create
   a client secret for its Entra application.
2. Set `TEAMS_APP_ID`, `TEAMS_APP_SECRET` and `TEAMS_TENANT_ID`, and restart.
3. Upload the bot's Teams app, whose manifest names the bot with the scope
   `team`, and add it to the team. Your tenant's policy may ask an administrator
   for that.
4. Copy the channel's link in Teams and paste it under Notification channels.
   Press **Send test message**.

Only **standard channels** are supported, not shared or private ones. Government
clouds, which have addresses of their own, are not supported either.

Messages carry no images and nothing that is loaded from elsewhere. A company
name is free text somebody else typed, so it is escaped for each service and
cannot mention anybody or hide a link.

### Approving and denying from Teams

It works as from Slack, with the same rules for who may decide and what can only be
approved in the console. The differences are in the setup:

1. In the bot's registration, set the messaging endpoint to
   `<BASE_URL>/api/chat/teams`. Microsoft must reach that address from the internet.
   If a sign-in proxy stands in front of this deployment, exempt exactly that path.
   It answers 404 while the Teams variables or `EVENT_EGRESS_ENABLED` are not set.
2. On the channel's page, turn on **Let people approve and deny from this channel**.

Each person connects their own Teams account with a code, once. This deployment
accepts only what carries a token of Microsoft's bot service for your bot, and only
from your tenant. A guest of your tenant counts as part of it, but like everybody
needs a code from the console. Unlike Slack's signature, the token does not cover the
message and stays valid until it expires, so let no proxy log the `Authorization`
header of this path. To check the token, it fetches Microsoft's public keys from
`login.botframework.com`.

### Messages that change after they are sent

A message about a request that waits for a decision lists what was requested. Once
somebody decides it, wherever they do, the message says who and how. Nobody is
notified of the change.

When you erase a requester (§10), the messages that name them are replaced by a
sentence that says so, in the channel they were posted to, even if you have
disabled or removed that channel here since. This takes some minutes for a person
with many messages. It is tried until it succeeds, and logged as an error once ten
tries have failed. It needs `EVENT_EGRESS_ENABLED` and the service's credentials:
with either gone, the messages stay as they are.

Out of reach are a message whose place the service did not confirm, and what the
service keeps of its own: older versions of a message, exports, and the
notification on somebody's phone.

### Deduplicate on `webhook-id`, never on the body

**A retry is not byte-identical to the attempt before it.** Deliveries render
from live state at the moment they are attempted, so an event retried after an
access request was approved carries the *approved* state, and each attempt is
signed with a fresh timestamp. Hashing the body to detect a duplicate will
therefore fail to detect one.

`webhook-id` is stable across every attempt of the same delivery. That is the key
to store. A chat service has no such key: if its answer is lost on the way, a
message can appear twice.

### Retries

Anything but a `2xx` answer within fifteen seconds is a failure, a redirect
included. A failed delivery is tried ten times over about three days: after 5
seconds, 5 minutes, 30 minutes, then 2, 5, 10, 14, 20 and 24 hours, each with a
little added at random. A `Retry-After` header is honoured when it asks for
longer than that, up to a day.

### Ordering, gaps, and what `seq` is for

Delivery order is roughly commit order, **not** `seq` order, and a consumer
must not assume `seq` arrives monotonically. Events are picked up once the
transaction that wrote them is guaranteed committed, and a slow transaction
commits after a fast one that started later. `seq` still makes a *gap*
detectable; it does not order the stream.

Permanent gaps in `seq` are normal and are not lost events: a rolled-back
transaction consumes a sequence value, and so does Postgres' sequence caching.

### High-frequency actions

**`document.downloaded`** is the noisy one: one grant holder working through
forty documents produces forty notifications. It is not throttled, and the
admin UI warns you when a pattern you have selected exceeds roughly 200 events
a week — counted across every action the pattern matches, so `document.*` warns
on the total you are actually signing up for.

Which events belong in your channel is your decision, not this application's;
you are told what you are choosing rather than quietly given less than you
asked for.

**`<type>.published`** and **`<type>.withdrawn`** are recorded when an answer,
certification, control, posture statement, subprocessor or update goes live and
when it is taken down, once each. Every other change of its settings is
`<type>.updated`, a change of an answer's tier included, and a save that changes
nothing records nothing. A published control whose status hides it from the
portal is not live. An update with a future date is recorded as
`update.updated`, and as `update.published`, by the system, within a minute or
so of the date. A document's events name the status it was given:
`document.published`, `document.archived` and `document.unpublished` (returned
to draft). An agreement version's are `nda_template_version.published` and
`nda_template_version.retired`. Deleting something live records only its
`.deleted`.

**`certification.expiring`** and **`document.expiring`** are sent 60, 30 and 7
days before published content expires (§7a). Their `data` names the item, its end
date (`validUntil`) and the reminder (`daysBefore`). **`certification.expired`**
and **`document.expired`** are sent once it has expired, with a `daysBefore` of 0.

**`certification.review_due`**, **`document.review_due`**, **`control.review_due`**
and **`subprocessor.review_due`** are sent when a review falls due and again when
it is overdue. `dueOn` is the day the interval ends, `null` for an item that was
never reviewed, and `overdue` says which of the two it is.

**Filters can name any action**, including ones the audit log writes but this
subsystem has no enricher for. Those still deliver, carrying the audit event's
own `meta` as `data` and `"verified": false` — the flag is on the wire so you
can branch on it without knowing which of our action names implies a verified
identity. `access_request.submitted` is deliberately in this group: its data is
free text from a public form, so it is delivered unenriched rather than given
the appearance of verified fact. Events about a grant carry the person's details
either way, and `"verified": false` until that person has confirmed the address:
for an invitation, your staff typed them.

### What a purge does to a delivery

When you erase a requester (§10), a queued delivery whose payload would name them
is marked `skipped` and **nothing is sent** — not a payload with the name blanked
out. Those are the events of their requests, grants, agreement acceptances and
downloads that this subsystem looks the person up for.
Blanks are the one shape a consumer cannot branch on: "a person with no name"
and "a person who was erased" would be indistinguishable, and a CRM upserting
on email would happily write the blank over the real record.

`skipped` is a status rather than a deleted row, so the gap stays visible
afterwards.

An event without an enricher never carries a requester's name or address, and is still
sent: `requester.signed_in`, for example, goes out with `"verified": false`, a
`null` actor id and a `null` `subject`. An event about their request or grant
keeps that id as its `subject`, and what `meta` says of it, the company's domain
included (§10).

### The test send, and what its failures mean

Each webhook's page has **Send test event** and each channel's **Send test
message**, which deliver a synthetic `egress.test` event immediately. It bypasses exactly three things — the cursor,
the filter and the queue — and nothing else: the destination checks, the port
and scheme restrictions, the redirect refusal and `EVENT_EGRESS_ENABLED` all
apply, because an admin-triggered request that skipped them would be a
hand-built SSRF probe with a UI. `egress.test` is deliberately not an audit
action, so no filter can match it and it never appears in the audit log.

The failure it reports is one of a fixed set:

| Reason | What it means |
| --- | --- |
| `url` | The URL was refused before any connection was attempted: a scheme other than `http`/`https`, credentials embedded in the URL, an IPv6 literal, a host that is not a canonical name or dotted-quad IPv4, or a port other than 80 or 443 that you have not named in `EVENT_EGRESS_ALLOW`. |
| `destination_denied` | The name resolved to an address delivery is not allowed to reach — loopback, link-local (including the cloud metadata endpoint), or a private range you have not listed in `EVENT_EGRESS_ALLOW`. |
| `redirect_refused` | The receiver answered with a redirect. Redirects are never followed; point the endpoint at the final URL. |
| `timeout` | No response within fifteen seconds. |
| `network` | The connection failed outright — DNS, TLS, or a refused socket. |
| `http_status` | The receiver answered with a status that is not a success. The code is shown next to it. |
| `signing_key_missing` | A webhook with no `EVENT_SIGNING_KEY` configured. |
| `egress_disabled` | `EVENT_EGRESS_ENABLED` is off. The test send is refused like any other delivery — the switch means nothing leaves the container, and an admin-triggered send is not an exception to it. |
| `credentials_missing` | A channel whose service has no credentials in the environment. |
| `credentials_refused` | Slack or Microsoft refused the credentials, or the app lacks a permission. |
| `channel_unreachable` | The channel does not exist or is archived, or the app was not added to it (Slack) or to its team (Teams). In Teams, also a shared or private channel. |
| `message_refused` | The service did not accept the message itself. It is not retried, and does not count towards disabling the channel. |
| `service_error` | The service reported a fault of its own, or an error this version does not know. |

A response body is never stored, only the status code and one of these fixed
phrases. A receiver that echoes its input — n8n's "respond with incoming items"
is the common one — would otherwise write a prospect's name back into this
database in a column the erasure path does not know about.

### When an endpoint goes quiet

A webhook or channel that has kept failing for five days, without a success in
between, is disabled, and the reason is recorded and shown on its page. Two days
with nothing to send start the count again, so failures far apart do not add up.
Until then the list and the page show why the last delivery failed. A webhook
whose receiver answers `410 Gone` is disabled at once.

Enabling it with its missed events, or correcting its address, sends what is
waiting at once, with all ten tries ahead of it, and with it what was given up on
since the failures began. What a service refused for its content stays out.

Re-enabling offers two choices, and it offers **"enable, skipping the backlog"
first**: a channel flooded with a day of stale notices is worse than a gap, and the audit log remains the
record of record either way — nothing is lost, only un-notified.

### The boundary this stops at

An event that leaves this application has left the reach of its erasure
mechanism, the ids in `subject` and `actor` included. `purgeRequester` clears
personal data from this database and from mail queued but not yet sent; it cannot
reach an n8n execution history or a CRM record that an earlier delivery caused to
be written, and of a message in Slack or Teams only what is shown in the channel. Those
are your systems, on your subprocessor list, and your Art. 17 obligation
reaches them exactly as it reaches the HubSpot record your automation wrote.

## 13. Audit log sink

Off unless you turn it on. With `AUDIT_SINK_ENABLED` unset, no batch is cut and
nothing leaves the container — the same shape as §12's switch, and answerable
the same way, with `docker inspect` rather than a database query.

The audit log records what happened in this deployment: who approved a request,
when a document was downloaded, when a grant was revoked. It lives in a table
that refuses DELETE and TRUNCATE at the database level. The sink copies it, in
batches, into storage you control and this application cannot delete.

**What it lets you claim, and what it does not.** With the sink running against
a locked bucket you can show an auditor a record this application had no ability
to alter after the fact, with a digest per batch they can re-verify themselves.
You cannot claim the log is complete: a batch reaches the bucket only if the job
ran, so the honest statement is "everything the sink shipped is intact and
unaltered", not "everything that happened is here". The attestation series below
is what turns the second question into an answerable one.

### The variables

They are in §3 with the rest; repeated here because this is the section you are
reading when you set them.

| Variable | Default | What it does |
| --- | --- | --- |
| `AUDIT_SINK_ENABLED` | `false` | The switch. Off, no batch is cut and nothing ships. |
| `AUDIT_SINK_BATCH_ROWS` | `1000` | Maximum audit events per batch. |
| `AUDIT_SINK_BATCH_MAX_AGE` | `15` | Minutes. Ships a partly filled batch rather than waiting for `BATCH_ROWS` on a quiet deployment. |
| `AUDIT_SINK_BATCH_MAX_BYTES` | `8388608` | 8 MiB. A second ceiling, for deployments whose events carry large `meta`. |
| `AUDIT_SINK_ATTEST_INTERVAL` | `24` | Hours between attestation objects. |
| `AUDIT_SINK_S3_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | — | All four together, or none. |
| `AUDIT_SINK_S3_ENDPOINT` | — | For an S3-compatible store. Omit for Amazon S3. |
| `AUDIT_SINK_S3_PREFIX` | — | A key prefix, if one bucket holds more than one deployment. |
| `AUDIT_SINK_SYSLOG_URL` | — | `tls://host:6514` or `tcp://host:514`. Configures the syslog sink on its own. |
| `AUDIT_SINK_SYSLOG_CA` | — | PEM of the CA that signed the receiver's certificate. |
| `AUDIT_SINK_SYSLOG_CLIENT_CERT`, `_CLIENT_KEY` | — | PEM client certificate and key, for mutual TLS. Both together, or neither. |
| `AUDIT_SINK_SYSLOG_FACILITY` | `local0` | The facility the messages claim. |
| `AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES` | `8192` | Largest single framed message. A row above it fails the batch. |

`AUDIT_SINK_ENABLED=true` with no sink configured is a **boot failure**, not a
silently disabled sink. So is setting some of the four required S3 variables and
not the others, and so is setting one half of the mutual-TLS pair. A deployment
that accepted any of these would accumulate batches nothing ships while you
believed something was running.

Either sink alone is a configured sink, and both together are two: each batch is
shipped to each of them, with its own shipment record, its own backoff and its
own row in the panel.

### Setting up the bucket

Object lock can only be enabled when a bucket is **created**, and it requires
versioning. There is no way to add it to an existing bucket, so this is the one
decision to get right first.

```bash
aws s3api create-bucket --bucket audit-log --region eu-central-1 \
  --create-bucket-configuration LocationConstraint=eu-central-1 \
  --object-lock-enabled-for-bucket

aws s3api put-object-lock-configuration --bucket audit-log \
  --object-lock-configuration '{
    "ObjectLockEnabled": "Enabled",
    "Rule": { "DefaultRetention": { "Mode": "GOVERNANCE", "Days": 365 } }
  }'
```

The default retention on the bucket is what protects each object: this
application sends **no** per-object retention headers, deliberately, so that
retention stays your decision and the credentials it holds need no permission to
set one.

**Governance mode is the recommended default.** It refuses every delete —
including one made with the root credentials of the account — unless the caller
holds `s3:BypassGovernanceRetention` and asks for the bypass explicitly. That is
a real lock: the credentials this container holds cannot delete anything, which
is the property the audit record needs. It is also dischargeable by you, which
matters for the erasure case below.

**Compliance mode** makes deletion impossible for anybody, including you,
including AWS support, until the retention period expires. Choose it only if you
have decided the immutability is worth the consequence in the next paragraph,
because you cannot undo the choice for objects already written.

### Erasure, and the boundary this creates

§10 says a purge cannot be undone and this database keeps no copy. With a sink
enabled, that is a statement about this database and not about your bucket.

Audit events shipped **before** a purge are in the bucket carrying the IP
address, user agent, actor id and subject id the purge cleared. The purge does reach the
sink: in the same transaction, each row it clears is placed at the end of what
the sink reads, and is shipped again with those columns nulled, so the bucket ends up holding both the original and
the corrected copy, the corrected one under the later cursor. Removing the
original is a deletion in your bucket:

- **Under governance mode** you can perform it, with a principal holding
  `s3:BypassGovernanceRetention`. You will need the object's version id — a
  retried batch writes a second version under the same key.
- **Under compliance mode** nobody can, until the retention period expires. If
  you chose compliance mode, you have chosen that an erasure request cannot be
  fully honoured in this one place for that period. Say so in your privacy
  notice rather than discovering it during a DSAR.

### Choosing a retention period

Pick the shortest period that satisfies the obligation you are keeping this
record for, and write that period into your privacy notice and your records of
processing. A ten-year or unbounded lock on data that includes IP addresses is
the version that is hardest to defend under the storage-limitation principle,
and nothing else in this design steers you away from it.

**365 days is the recommended starting point**: it covers a full SOC 2
observation window and a year of ISO 27001 surveillance, which is what most
people are keeping this for. Extend it deliberately, with a reason you could
state to a supervisory authority. This paragraph is not legal advice and does
not substitute for your counsel; it exists so the default is not "forever" by
inattention.

### The credentials this deployment needs

A write-only policy, so the sovereignty claim is checkable rather than a
promise. This one was applied to a MinIO bucket on 2026-09-04 and exercised: a
PUT succeeded, a DELETE was refused with `Insufficient permissions`, and a
listing was refused.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ShipAuditBatches",
      "Effect": "Allow",
      "Action": ["s3:PutObject"],
      "Resource": "arn:aws:s3:::audit-log/*"
    },
    {
      "Sid": "ReadLockStatusForTheAdminPanel",
      "Effect": "Allow",
      "Action": ["s3:GetBucketObjectLockConfiguration"],
      "Resource": "arn:aws:s3:::audit-log"
    }
  ]
}
```

No `s3:DeleteObject`, no `s3:BypassGovernanceRetention`, no `s3:ListBucket`. The
second statement is optional and grants nothing but the ability to read the
bucket's lock configuration; without it the admin panel reports the lock status
as **unknown**, because it genuinely cannot see one. Grant it — a panel that
says "unknown" is doing its job, but it cannot confirm the thing you set the
bucket up for.

### S3-compatible stores

Verified here against **MinIO** (`quay.io/minio/minio`, 2026-09-04): bucket
creation with lock, a governance default, a re-PUT to an existing key adding a
version rather than being refused, and a delete refused without the bypass and
permitted with it. The integration test suite runs against it on every CI run,
using Chainguard's build of the same binary (`cgr.dev/chainguard/minio`) since
MinIO stopped publishing free images.

For **Amazon S3** the behaviour above is what the Object Lock documentation
specifies, and it has not been exercised against a real Amazon bucket by this
project — see the design's §16.

For any other S3-compatible store, do not take object-lock support on the
vendor's feature list. Configure it, grant the optional statement above, and
read the lock row in **Settings → Integrations**: it reports `governance`,
`compliance`, `none` or `unknown` from what the store actually answers. A store
that reports `none` accepts the writes and protects nothing.

### What arrives in the bucket

Two objects per batch, plus a periodic attestation:

```
audit/2026/09/04/{batch-id}.ndjson           one JSON object per audit event
audit/2026/09/04/{batch-id}.manifest.json    row count, cursor, digest
attest/2026/09/04/{timestamp}.json           the periodic attestation
```

Keys are prefixed with `AUDIT_SINK_S3_PREFIX` when you set one.

**Verifying a batch** is one command:

```bash
sha256sum batch.ndjson   # must equal .digest in the manifest
```

The manifest is the authority for what that object contains. It carries the row
count and the digest of the bytes actually written, so a batch rebuilt after an
erasure describes itself honestly rather than claiming the contents it would
have had.

The manifest's `version` is the format of the lines and of the manifest. Its
`cursor` and `prev_cursor` are positions in the log, each a pair of `xid` and
`seq`: a batch holds what lies after `prev_cursor`, up to and including `cursor`.

### The attestation, and why coverage is a comparison

Every `AUDIT_SINK_ATTEST_INTERVAL` hours each sink is sent an attestation: the
total number of audit events, the highest sequence number, the reader's cursor,
and how many batches have been cut since the last one that sink took. One that
does not arrive is tried again a minute later, then at growing intervals of up
to an hour, and **Settings → Integrations** shows, per sink, when the last one
arrived.

It exists because the sink writes no audit events of its own — recording a
shipment would create an event that needs shipping, which would create an event.
So the log cannot testify that the sink was running. Without a regular series,
switching the sink off, removing rows and switching it back on would leave no
trace anywhere. **A gap in the attestation series is the signal.** An auditor
should ask what happened during it.

To check coverage, compare the newest attestation's `event_count` and `max_seq`
against the batches you hold. The attestation is the only place an exact ledger
total is recorded, and it is deliberately the place: it is part of a signed
record, taken on the attestation interval rather than on every page render.

The admin panel answers the live question instead — when the log was last
queued for the archive, how far each sink holds it without a gap, and **how many
recorded events sit above the last batched sequence**. That last figure is the one to act on: it is exact for what it names,
it costs an index range scan bounded by the gap rather than by the ledger's age,
and it falls to zero when the sink catches up. With no batch cut at all the panel
says the whole log is outstanding rather than counting it, so a deployment that
never enabled a sink is not shown an alarming number for a configuration
choice.

### At-least-once, and how to deduplicate

An event may be shipped more than once — a crash between a successful
delivery and the row that records it, a restore, a re-ship after an erasure,
and for the syslog sink also a receiver that reset the connection after
taking the batch — that sink's steady-state failure, not a rare one (see
*What shipping to a SIEM cannot promise*, below). When you load what was
shipped, from either sink:

- **Deduplicate on `id`**, and order by the **manifest's cursor**, not by
  `seq`. `id` is a field of every row wherever you load it from — an NDJSON
  line in the bucket, or the JSON body of an `audit` message at a SIEM, where
  messages belonging to one batch also share that batch's id in PROCID.
  Sequence numbers are assigned when a transaction starts, so they do not
  arrive in order and a later event can carry a lower `seq` than one already
  shipped. Object keys are dated, not ordered, and PROCID is not either.
- **Nulls alone do not indicate an erasure.** Most audit events have no IP
  address to begin with — anything a background job or the system itself did.
  Only a *differing pair* under one `id` shows that something was erased.
- **A duplicate is not evidence of an erasure.** It has several other causes,
  listed above.

Detect gaps over the union of all batches you hold, not within one: batches are
not contiguous in `seq`, and a manifest's `min_seq`/`max_seq` are
informational.

### After restoring a database backup

Run the command in *After a restore, or a move to another database server* (§6),
with `--force` if the backup is older than the database it replaces. The sink's
position is part of the database. If the restored database does not fit its new
server, the sink **stops and says so** until the command has run: it neither
ships your entire history again into storage nothing can delete, nor passes over
events. Afterwards it goes on with the first event no batch describes.

Batches cut after the backup was taken stay in the bucket. The restored database
does not know them, so it cuts new ones over the same events, and cursors at or
above the restored position can repeat. `created_at` in the manifest tells the two
apart.

### When a shipment fails

There is no attempt ceiling and no auto-disable. A sink that cannot be reached
is retried, with a backoff from one minute up to one hour, forever. The audit
record is not something to give up on delivering, and unlike an event endpoint
there is no channel being flooded.

The reason is recorded from a fixed set, never the provider's message — a store
that echoes its input would otherwise write a prospect's details into a table no
purge reaches. Look it up here:

| Reason | What it means |
| --- | --- |
| `config` | The batch's own metadata could not be read. Not a network problem. |
| `tls` | The TLS handshake failed. |
| `timeout` | No response within thirty seconds. |
| `network` | The connection failed outright — DNS, TLS, or a refused socket. For syslog, also a receiver that reset the connection after taking the batch — see *What shipping to a SIEM cannot promise* below. |
| `auth` | The credentials were rejected. Check the access key and secret. |
| `permission` | The credentials are valid but not allowed to write. Check the policy above. |
| `not_found` | The bucket does not exist, or the endpoint points somewhere else. |
| `http_status` | The store answered with something else. The code is shown next to it. |

The last four — `auth`, `permission`, `not_found` and `http_status` — are read
off an HTTP status code, so only the S3 sink can report them. A syslog shipment
reports one of `config`, `tls`, `timeout` or `network`, and `config` there means
a row exceeded `AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES`.

### The syslog transport

Set `AUDIT_SINK_SYSLOG_URL` and every batch is also streamed to a syslog
receiver — a SIEM, an rsyslog relay, whatever collects logs where you are — as
RFC 5424 messages framed per RFC 6587. This is the sink to reach for when the
audit log needs to land where your alerting already lives. It does not replace
the bucket, and the subsection **What shipping to a SIEM cannot promise** below
is the part to read before you make it your only sink. Duplicates arrive
routinely here — see **At-least-once, and how to deduplicate**, above, for
what to key on at your SIEM.

The scheme decides both the transport and the default port: `tls://` connects on
6514, `tcp://` on 514, and a port written into the URL overrides either.

**`tcp://` is accepted, and discouraged.** It puts the whole audit record —
requester email addresses, IP addresses, document titles — on the network in
cleartext, and it authenticates neither end, so anything that can reach the port
can also write forged audit rows into your SIEM. Use it only where the receiver
sits on a link you already treat as private, such as a sidecar on the same host,
and prefer `tls://` even there.

**There is no UDP, and no variable turns it on.** UDP syslog discards messages
silently under load and has no way to tell you it did, which is exactly the
property a compliance record cannot have. A `udp://` URL is refused at boot
rather than quietly accepted.

### TLS trust for the syslog sink

Syslog to a SIEM is nearly always against a private CA and frequently mutual
TLS, so the trust this sink uses is something you configure rather than
something it assumes.

- `AUDIT_SINK_SYSLOG_CA` is the PEM of the CA that signed the receiver's
  certificate. Set it whenever that CA is not in the container's public trust
  store, which for an internal receiver is always.
- `AUDIT_SINK_SYSLOG_CLIENT_CERT` and `AUDIT_SINK_SYSLOG_CLIENT_KEY` are the
  client certificate a receiver demanding mutual TLS will ask for. Set both or
  neither: one alone refuses to boot, because half a pair is not a weaker
  configuration, it is a handshake that fails on every tick.

**Certificate verification is never disabled, and there is no variable that
disables it.** This is the channel carrying your entire audit record. A switch
for turning verification off would be the first thing reached for on a handshake
error, and that error is almost always a missing `AUDIT_SINK_SYSLOG_CA` rather
than something worth ignoring.

A PEM block is multi-line and a `docker run -e` argument is not, so all three
PEM variables accept `\n` escape sequences and turn them into real newlines:

```sh
AUDIT_SINK_SYSLOG_CA="-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+gAwIB…\n-----END CERTIFICATE-----\n"
```

A value that already contains real newlines — from a Compose file, a quoted
multi-line `.env` entry, or a secrets mount read into the environment — passes
through untouched, so you do not have to choose one form.

### What arrives at the receiver

One connection per batch: a message per audit event, a trailing message carrying
the manifest, then the connection is closed. An attestation is its own
connection carrying a single message. Nothing is pooled — with no
acknowledgement to resynchronise on, a half-written batch on a reused socket
would have no defined meaning for the batch after it.

Each message is RFC 5424, framed by RFC 6587 octet counting (`MSG-LEN SP MSG`),
which is the only framing that stays unambiguous over a stream:

```
<133>1 2026-09-04T09:15:22.031Z trust.example.com trustcenter 0193f2c8-… audit - {"id":"…","seq":"41827",…}
```

- **PRI** is the facility times eight plus severity 5, `notice`; with the
  `local0` default, `<133>`. `notice` rather than `info` because a compliance
  record swallowed by a routine `*.info` filter is precisely the failure this
  subsystem exists to prevent.
- **HOSTNAME** is the host of your `BASE_URL`, not the container's hostname. A
  scheduler-assigned container id means nothing to whoever reads the message and
  changes on every deploy.
- **APP-NAME** is always `trustcenter`.
- **PROCID** carries the **batch id**. That is how a receiver correlates the
  rows to the manifest message that follows them. An attestation carries the
  literal `attestation`, since it belongs to no batch.
- **MSGID** is `audit` for a row, `manifest` for the trailing message and
  `attest` for an attestation. Route on it.
- **STRUCTURED-DATA** is nil, `-`. A private structured-data id requires a
  registered enterprise number this project does not have, and PROCID already
  carries the correlation it would have held.
- **MSG** is the same canonical JSON line the S3 sink writes into the `.ndjson`
  object, prefixed with a UTF-8 BOM — RFC 5424 §6.4 makes the BOM how a receiver
  knows the payload is UTF-8. Strip it before parsing the JSON if your receiver
  does not.

`AUDIT_SINK_SYSLOG_MAX_MESSAGE_BYTES` defaults to 8192, matching rsyslog's own
default; raise it only alongside the receiver's own limit. **A row whose message
exceeds it fails the entire batch**, with reason `config`, and no connection is
opened at all. It is not truncated, because a truncated row can never reproduce
its digest, and it is not skipped, because a sink that drops what it cannot send
is silently lossy. The remedy is a setting at one end or the other. The
deployments that meet this are the ones whose audit events carry large `meta`.

### What shipping to a SIEM cannot promise

Three things are true of this sink that are not true of the bucket. None of them
is a defect waiting to be fixed — they follow from a protocol that acknowledges
nothing — and you should know them before an auditor does.

**There is no acknowledgement.** RFC 6587 has none to offer. "Shipped" here
means the bytes were written to a socket and the receiver closed the connection
without complaint, which is materially weaker than a PUT that returned 200. A
receiver whose own queue overflows discards messages silently, and no trace of
that reaches this deployment: the batch is recorded as shipped and the panel
stays green. If you need a record you can demonstrate arrived, the S3 sink is
the one that offers it, and the two run happily together.

**`sha256sum` verification does not apply.** The one-command check under *What
arrives in the bucket* has nothing to run against here. There is no object at
the far end, and once your SIEM has parsed, indexed and normalized the rows an
auditor cannot reconstruct the exact bytes, so cannot reproduce the digest at
all. The `byte_count` and the digest recorded for a syslog shipment describe
**what was sent**, not what was stored. Treat the syslog copy as an operational
feed and the bucket as the evidentiary one.

**A receiver that never closes the connection stalls the batch.** Since nothing
is acknowledged, the receiver closing the connection after we have written and
half-closed is the strongest evidence available that it took the batch, and this
deployment waits for it rather than declaring success the moment the last byte
left. A receiver that instead holds the connection open — some relays keep a
session alive by design — stalls until the thirty-second timeout, and the batch
is retried on the normal backoff even though the bytes arrived. You would see
that as a backlog that keeps growing and `timeout` in the panel, against a
receiver that looks perfectly healthy from its own side. It is the deliberate
choice: the alternative is recording a batch as shipped that the receiver
actually rejected, and a false entry is worse than a duplicate in a record whose
whole value is that it is true.

**A receiver that resets the connection has the same cause and the opposite
symptom.** Some receivers — or an L4 proxy in front of one — end a batch with
`SO_LINGER 0` or an abrupt `destroy()` rather than a clean `end()`, which
arrives here as a connection reset (`ECONNRESET`) after every byte was already
written. It is recorded as `network`, not `timeout` — and rejected for the
same reason as the stall above: a reset after our FIN can just as easily mean
the receiver rejected the batch, so this deployment cannot tell the two apart
and must not guess. In practice the batch was usually delivered whole, so you
would see every batch recorded as failed, retried forever on the normal
backoff, one duplicate landing in your SIEM per retry, and `network` in the
panel against a receiver whose own logs show nothing wrong. Deduplicating on
`id`, above, is what makes this survivable.

### Watching it

**Settings → Integrations** carries a read-only panel: per sink, whether it is
configured, the object-lock status, how many batches are waiting and since when,
what shipped last, the error it is still carrying, and the digest-mismatch
count. Above them, coverage: the log's head, what the batches cover, and how many
recorded events are above the last batched sequence — with no batch cut, it says
the whole log is outstanding rather than counting it.

A digest mismatch is **expected** after an erasure — a purge, an unsubscribe, or
the sweep of an unconfirmed request or subscription — and is not an alarm: the
batch was rebuilt with the erased columns empty, so its bytes no longer match the
digest recorded when it was cut.

If the oldest waiting batch is more than six hours old, a marker appears next to
**Integrations** in the admin navigation, on every admin page. That exists
because this subsystem's failure mode is that the compliance record quietly
stops leaving the box, and on a deployment with no metrics collector — the
default — nothing else would tell you.

With telemetry configured (§11) there are four instruments:
`trustcenter.auditsink.batch` (by sink and outcome),
`trustcenter.auditsink.s3.queue.depth`,
`trustcenter.auditsink.syslog.queue.depth`, and
`trustcenter.auditsink.digest_mismatch`. The two depth gauges are separate
instruments rather than one carrying a `sink` attribute, and both report even
while their sink is switched off, so batches left pending stay visible.

## 14. Activity and facts

Two endpoints of the API, `/api/v2/activity` and `/api/v2/facts`, serve
integrations rather than content: a SIEM that reads what happened here, and a
CRM that says which domains are customers. Both answer even while `API_ENABLED`
is off, because that switch is the content API's (§16), and both are useless
without a credential: they answer nothing until an administrator registers an
**API client**. Only an API client may call them, never a person's agent.

### Registering a client

Under **API clients** in the console, admins only. A client with
`activity:read` reads the whole audit log, which is more than the audit page
shows, so the page that registers one is gated as tightly as that page.

Name the client after the system that holds it, not a person, and tick the
scope it needs:

| Scope | What it allows |
| --- | --- |
| `activity:read` | `GET /api/v2/activity`. Read-only. |
| `facts:write` | `PUT` and `GET /api/v2/facts`: report labels about a domain, and read back what a domain currently carries. There is no separate read scope. |

A client with `facts:write` carries one more thing: **the labels it may
report**, ticked on the same form. With none ticked it can call the facts
endpoint and change nothing. See *Labels and facts* below.

Then add a credential on the client's page. Most SIEMs and CRMs can only send a
fixed header: give them a **static secret** (`tcb_…`), sent as
`Authorization: Bearer <secret>` on every call. A system that supports OAuth
client credentials should use a client secret or a key instead (§16), which
needs `API_ENABLED`: without it the token endpoint issues no client credentials
token, whether or not `MCP_ENABLED` is set. A secret is shown
**once** and stored as a digest; a lost one is replaced, never recovered.
Revoking one, or disabling the client, takes effect on its next call.

### The rate limit

One client may make `API_RATE_LIMIT_PER_MINUTE` authenticated calls a minute
across all of `/api/v2`, 120 unless you say otherwise, counted **per client**
rather than per deployment. An agent's connection has the same allowance. Past
it every call answers `429`, with the seconds left in the window in a
`Retry-After` header. The window is a fixed minute; only the budget is a
setting.

The counter is one row in Postgres, keyed by a hash of the client's id, so it
holds across replicas and across restarts rather than resetting per process on
every deploy. It counts *authenticated* calls, not accepted ones: a client
asking for something its scopes do not cover is charged for the attempt.

**Raise it freely if your automation polls harder than that.** 120 is not a
ceiling the mechanism imposes — that was measured, and one counter row sustained
between several hundred and about 1,500 increments a second on a developer
laptop, so the default spends well under 1% of what a single client's own counter
can serve. What the default bounds is the work an admitted call goes on to do,
not the counting of it.

The accepted range is 1 to 60,000. There is no value that switches the limiter
off, and the top of the range is where the counter row itself becomes the queue
— a larger number could not be served anyway.

One thing worth knowing before raising it a long way: because the counter is
one row *per client*, concurrent calls by the **same** client serialise on that
row. Against a single row, 16 callers at once still got through at about 1,500
calls a second but each paid a p99 of ~45ms inside the limiter alone; at 64
callers throughput fell and p99 passed half a second. Several clients polling in
parallel do not have this problem — they are different rows. One client driving
heavy concurrency does, so register a client per consumer rather than sharing
one.

### `GET /api/v2/activity`

Authenticate with a bearer header. The scheme is case-insensitive, the
credential is not:

```bash
curl -sS https://trust.example.com/api/v2/activity \
  -H "authorization: Bearer tcb_..."
```

```json
{
  "events": [
    {
      "seq": "8213",
      "at": "2026-09-05T14:51:39.598978Z",
      "action": "access_request.approved",
      "actorType": "staff",
      "subjectType": "access_request",
      "subjectId": "5f1c9a7e-...",
      "requestId": "9d4c...",
      "meta": { "tiers": ["request"] }
    }
  ],
  "cursor": "MDoxNDcyOjgyMTM"
}
```

Three query parameters, all optional:

- `cursor` — where to resume. Pass back the `cursor` from the previous
  response, verbatim. It is **opaque**: it encodes more than one value, it is
  not a sequence number, and a cursor you construct yourself is rejected with
  422 rather than silently treated as "start from the beginning". A response
  whose `events` is empty carries `cursor: null` — keep using the last cursor
  you were given.
  A cursor stops being valid when the operator restores the database from a
  backup or moves it to another server and its events are renumbered (§6). It
  is then rejected with 422 and a message saying so: start again without one,
  and expect events you have already seen.
- `action` — a prefix filter. `action=access_grant` matches
  `access_grant.invited`, `access_grant.activated`,
  `access_grant.agreement_waived`, `access_grant.closed` and `access_grant.revoked`.
- `limit` — 1 to 500, default 100. A value above the cap is clamped, not
  refused.

Rejections are `401` for a credential that is missing, malformed, unknown,
revoked or expired — deliberately one answer, because distinguishing them tells
a caller which credentials nearly worked — `403` for a client without the
scope, `422` for an unusable `cursor` or `limit`, and `429` when a client
exceeds its per-minute budget — `API_RATE_LIMIT_PER_MINUTE`, 120 by default; see
*The rate limit* above. `GET /api/v2/activity` also answers `503` while the
database has been restored or moved and the operator has not yet run the
command in §6: nothing is wrong with the request, and it succeeds unchanged once
they have. Every rejection is a problem document, as everywhere in the API (§16), with
the reason in `detail`. Responses are `no-store` and set no cookie.

**An event is served once every transaction older than it has ended, on the
whole Postgres server.** The feed serves only events written by transactions
older than the oldest one still running, which the app reads as
`pg_snapshot_xmin(pg_current_snapshot())`: that counts every database on the
server, not only this one. On a server shared with other databases, a
transaction anywhere that has written something and stays open (a long batch
job, a session left idle in a transaction, a prepared transaction nobody
committed) holds delivery back until it ends; read-only transactions and
replication slots do not. Nothing is lost: the events are served, in order,
once it ends. It shows as a feed that stops advancing while the app keeps
writing, and webhooks, notification channels (§12) and the audit sink (§13) wait the same way.
`SELECT datname, pid, state, xact_start, backend_xid FROM pg_stat_activity
WHERE backend_xid IS NOT NULL ORDER BY xact_start` names the oldest such
transaction first, and `pg_prepared_xacts` lists prepared ones.

**The contract is additive.** New action names appear whenever this product
grows a feature, without a new API version and without warning. A consumer must ignore
action names it does not recognise, and must not treat the set it saw on the
day it was written as closed. Action names already in the log never change
meaning, so a consumer that matches on the ones it cares about keeps working.

### What the API never returns, and what it does

`ip`, `ua` and `actor_id` are absent from every response. They are not filtered
out late — they are not in the query the API runs, so a personal column added
to the audit log later is withheld by default rather than published until
somebody notices. `actorType` tells you a staff member approved a request; no
column tells you which one.

`actorType` is one of `staff`, `staff-unresolved`, `requester`, `subscriber`,
`system`, `service` and `scim`. A `scim` event was caused by your
identity provider's SCIM client (§15). A `service` event was caused by a service
principal, an integration registered in the console and calling `/api/v2`. The
actor's id is not served, as no actor's is; in the ledger it is that principal's
`service_principal.id`, and the credential it signed in with is kept beside it.
`subjectId` can be `null` although `subjectType` is set: an erasure clears it on
the events about a requester and their acceptances (§10). An event you fetched
before the erasure still carries the id. A requester's id is a random value, but
as long as they are not erased it stands for one person, so treat it, and what
you store under it, as personal data. Company domains in `meta` are company data.

The principal's id does appear as `subjectId` on the events whose subject it
is: the `service_principal.*` events and a principal's `api_v2.call_refused`.
It is an integration's id, not a person's, so it is not personal data.

**`meta` is filtered too, per action.** Two kinds of key never leave this
deployment through the API.

The first is a set of keys **withheld from the API but kept in the ledger**. The
case that motivates it is `staff.login.denied`: when a sign-in is refused because
the account belongs to no authorised IdP group, that event records the OIDC
subject, the email address and the group memberships the IdP claimed —
deliberately, because "who tried to get in, and what did your directory say about
them" is exactly the question an access review asks long after there is any
`staff_user` row to join to. `staff.login_failed` likewise records the IdP's own
error description, which some directories fill with the account that was
attempted, and `scim_user.deactivation_unmatched` the `userName` your identity
provider sent.

The callback is a URL anyone can call, so `staff.login_failed` is recorded only
so often. A failure anyone can cause with no sign-in at all (`idp_error`, and
`state_mismatch`, which includes a callback that carries no sign-in cookie, as
when they lapsed while the person was at the IdP) is recorded ten times an hour
per client address (an IPv6 address counts by its `/64`). A failure past the
sign-in's own check (`code_exchange_failed`, `missing_claims`) has an allowance
of thirty an hour per address. Each of the two kinds also has an allowance of a
thousand an hour shared by every address. The first failure past a shared
allowance in its hour writes one `staff.login_failures_suppressed` event, with
the kind and the allowance, so the log says when recording stopped; past an
allowance the callback still answers, and records nothing. After a
`state_mismatch` the callback starts the sign-in over once, so the person sees an
error only if that fails too. The IdP's error and description are cut to 64 and
256 characters, and every event keeps at most 512 characters of the user agent.

One client address may start thirty sign-ins at `/auth/sso/login` in ten
minutes; someone already signed in is sent on to the console and starts none.
Each start sets the cookies a callback needs to reach your identity provider's
token endpoint; past the limit the person is shown a page asking them to try
again in a few minutes, and is not sent to the identity provider.

Those belong in your record and not in a third party's automation, so the audit
row keeps them and the API projection drops them. **An `activity:read` client
therefore cannot enumerate your staff.** It still sees that a login was refused
and why (`reason`, and the IdP's error *code*), which is what burst-alerting
needs. Your own surfaces are unaffected: the admin audit page reads the full row
behind a staff session, and the audit sink ships the ledger **verbatim** to your
S3, syslog or OTLP endpoint — a sink that omitted what the ledger holds would not
be the record it claims to be. Webhooks and notification channels apply the same withholding as the
API, because an endpoint may be a third-party chat or automation service.

The second is anything **undeclared**. Each action name declares exactly which
`meta` keys it may carry; a key that is not declared is not written at all, and
the *name* of the dropped key is recorded on the event so an auditor can find
every row that lost a field. Two tests enforce it: one resolves every write site
in the application — the nine content editors included, by reading their
validation schemas — and fails if a declaration and a call site disagree in
either direction; the other fails if a withheld key is not also a declared one.
Adding a field to a content editor's form does not publish it silently.

No response names a requester, or gives an address of theirs. The audit log holds
a requester's personal data in four columns only: the three above, which the API
does not select, and `subject_id`, which it serves as `subjectId`. On an event
about a requester or their agreement acceptance that is a random id standing for
the person, until an erasure clears it.

### What read evidence lets you claim, and what it does not

Every call is recorded, at one row per client per day: how many requests the
client made, and the lowest and highest `seq` it was served. So **"which rows
has this client seen?" is answerable** — the span covers them — and it is
answerable for a client that has since been disabled, because the row outlives
it.

**"At what time, from what address, in which request?" is not.** There is no
per-call record and no address anywhere in it, by the same choice that keeps
`ip` out of the API's output. The client's last call is coarsened to five
minutes, so it answers "is this client still in use" and not "when exactly was
it used" — a deployment that needs per-call detail reads its reverse proxy's
access log, which is where that evidence belongs and where it is already being
written.

The daily rows are ordinary operational data: they can be deleted, and nothing
sweeps them today. They are bounded at one row per client per day, so a client
polling every minute for a year leaves 365 rows.

### Labels and facts

A **label** is a word your CRM is allowed to say about a domain — `customer`,
`partner`, `sanctioned` — and which an access rule is allowed to require. It is
nothing on its own. It has meaning only where a rule names it.

**Only an administrator creates a label**, at `/admin/labels`. The API never
creates one: a `PUT` naming a key that does not exist is refused with `422` and
the key it did not recognise, rather than quietly inventing it. That is the
whole containment story in one sentence — the vocabulary is yours, and a
compromised or misconfigured integration cannot extend it.

A **fact** is one label asserted on one domain pattern: "`*.acme.example` is
`customer`". Facts are written by API clients and never by staff. `/admin/facts`
shows every fact currently held, which client reported it and when, and offers
one lever: **delete**. Staff may delete a fact because deleting narrows access,
and without it a decommissioned integration's facts would stand forever with no
way to issue a retracting call.

A client reports only the labels ticked on its page. Ticking `customer` and not
`sanctioned` means a `PUT` naming `sanctioned` is refused with `422` — and,
just as importantly, that the *absence* of `sanctioned` from a body that client
sends retracts nothing. A CRM that syncs an empty set cannot clear a
label another client set.

### `PUT` and `GET /api/v2/facts`

The `PUT` body is the **complete** label set for one pattern. It is a
declaration of state, not a diff: whatever the client controls and does not name
is retracted, whatever it names is asserted, and labels outside its authority
are left exactly as they were.

```bash
curl -sS -X PUT https://trust.example.com/api/v2/facts \
  -H "authorization: Bearer tcb_..." \
  -H "content-type: application/json" \
  -d '{"pattern": "*.acme.example", "labels": ["customer"]}'
```

```json
{ "pattern": "*.acme.example", "labels": ["customer", "partner"] }
```

The response is the full resulting set, **including labels this client does not
control** — `partner` above was set by something else and is reported so the
caller can see what it did not change. `GET /api/v2/facts?pattern=*.acme.example`
returns the same shape without writing.

Rejections are `400` for a body that is not JSON and `422` for everything else:
a body that is not shaped right, a pattern that is not a legal rule pattern, a
wildcard over a public suffix (with an empty `labels` it is accepted, so an
earlier fact can be retracted), and a label that does not exist or that this
client may not report. `detail` names the suffix or the label, because a caller
that cannot tell which one was refused cannot fix its configuration.

Each assertion and each retraction writes its own audit event
(`api.fact.asserted`, `api.fact.retracted`) attributed to the client, so
`activity:read` sees the fact traffic as it happens.

### The label-gated rule

At `/admin/rules` a rule may name a **required label**. It then reads: *auto
approve `*.acme.example`, but only while the CRM says they are a customer.*
Nothing else about rules changes — priority, pattern specificity and tiers work
exactly as [§7b](#7b-access-governance) describes.

What differs is what happens when the label is **not** currently asserted, and
it differs by direction:

- An unmet **`auto_approve`** rule is simply not a candidate. Whatever sits
  underneath it decides — usually `review`, which is where an unrecognised
  domain lands anyway.
- An unmet **`deny`** or **`review`** rule does not step aside. The decision
  degrades to `review` and a human sees the request.

One sentence covers both: **retracting a label must never widen access.** If a
rule that refuses is skipped because the system that knew the answer did not
answer, silence has to mean "ask a person", not "let them in". A CRM that syncs
an empty set by accident, or a secret somebody stole, would otherwise be enough
to open a door.

When a label requirement changes a decision, the decision's audit event records
which rules were filtered out, so "why didn't the customer rule fire?" is
answerable from the log rather than by guesswork.

There is one edge worth knowing if you write rules this way. The two directions
above are about the *action*; they say nothing about tiers. A label-gated
auto-approval that grants **narrow** tiers, sitting above an unconditional
auto-approval that grants **broader** ones, hands out more on retraction than
on assertion — because the broad rule underneath is what then decides. If you
gate a rule on a label, the rule underneath it should be `review`, not a wider
auto-approval. (Anything that carries an agreement, blanket or named document,
still goes to a human regardless, which bounds the damage but does not remove
it.)

### What a `facts:write` client can reach

Less than "any domain", and the bound is structural rather than a setting.

A fact decides nothing unless a rule refers to it, and a rule pattern is either
an exact domain or one leading `*.` — there is no catch-all. `*` is not a legal
pattern, `*.com` is not either, and a wildcard over a longer public suffix such as
`*.co.uk` is refused for rules and facts alike. So a client can only affect
domains **you have already written a rule for**, and it can only affect them with
labels **an administrator ticked for it**. A stolen secret cannot label a domain into existence.

Three things that bound does not cover, and you should know them all:

- **The public suffix list is as old as your release.** A suffix added since is
  not recognised until you upgrade, and a rule over it turns a per-customer label
  into one for everybody under that suffix. Read your rule list, not just your
  client list.
- **Only a wildcard directly over a suffix is refused.** `*.amazonaws.com` is
  accepted although customers of AWS have names further down, under suffixes such
  as `compute-1.amazonaws.com`: refusing every domain with a suffix somewhere
  below it would refuse ordinary companies too, `*.salesforce.com` among them.
- **A fact outlives the client that reported it.** Disabling a client stops it
  writing; it does not retract what it already wrote. That is why
  `/admin/facts` has a delete — after disabling a compromised client, go and look
  at what it left behind.

### The pattern trap

`acme.example` and `*.acme.example` are two different patterns, and **a bare
domain does not match its own wildcard.** A rule for `*.acme.example` is not
satisfied by a fact on `acme.example`, and a rule for `acme.example` is not
satisfied by a fact on `*.acme.example`. Nothing infers one from the other,
here or in the rules engine, because inferring it would silently widen a
pattern somebody wrote deliberately.

This is the mistake to expect, because both halves look right in isolation and
the failure is silent: the CRM reports success, the rule never fires, and the
request lands in the queue as if no integration existed. `/admin/facts` marks a
fact that no rule can currently use — that warning is the thing to read, and it
is there for exactly this.

### What the acceptance path ignores

If you use the NDA tier with **domain-scoped** acceptance — one colleague signs
and the company is covered — labels do not participate in it at all.

That path asks a different question: not "should this request be approved now",
but "has an operator stated that this is a company we deal with". It answers
yes only for an unconditional `auto_approve` rule. A rule carrying a label
requirement does not count, whether the label is currently asserted or not.

This is deliberate and it is not an oversight to be reconciled. The two
functions disagree because they must: a fact a third party can retract may
decide today's request, but it may not be the evidence that widens a signed
agreement to an entire domain — that would mean a CRM edit could activate a
dormant grant, or retract documents out of a live one mid-term. If you want a
domain's acceptance to cover colleagues, write an unconditional rule for it.

## 15. SCIM provisioning

Without SCIM, removing someone at your identity provider stops their *next*
sign-in, but a session they already hold stays valid for up to
`SESSION_TTL_HOURS`. SCIM closes that gap: when your IdP deactivates a staff
member, their session ends on the next request they make.

If your IdP provisions groups too, a change of role arrives the same way: it
applies to the person's next request and to their agents' next call, without a
new sign-in. See *Groups and roles* below.

- **Groups are optional.** With users only, SCIM switches staff members off and
  on, and roles come from the groups claim (`OIDC_GROUPS_CLAIM`), read at every
  sign-in.
- **SCIM does not create staff members.** A user your IdP provisions appears as
  staff only once they sign in. Until then, the record only waits to be matched.
- **It is optional.** A deployment that never sets it up signs in exactly as it
  did before.

### Ending a colleague's access without SCIM

Without SCIM, the console learns that somebody left only when they next sign in,
and a session lasts up to `SESSION_TTL_HOURS`. **Settings → Sign-in** lists
everyone with an open session or a connected agent, and an administrator can end
that access there:

1. Remove the person at your identity provider first. The console cannot stop
   them from signing in again; only the provider can.
2. Choose **End access** beside their name. Every session they hold is revoked and
   their agents are disconnected, at once. An agent can connect for them again
   only after an administrator allows it on the Agents page.

The audit log records `staff.access_ended` with the administrator who did it. API
clients and SCIM secrets belong to the installation and not to a person: if they
had seen a secret, replace it.

### How a SCIM user is matched to a staff member

By SCIM's `userName`, against the `OIDC_USERNAME_CLAIM` claim
(`preferred_username` unless you set it), compared case-insensitively. The
claim is stored at every sign-in, and a sign-in links the staff member to the
SCIM user that names them.

A deactivation reaches the linked staff member **and** anyone whose last
sign-in carried that name and who is not linked to another SCIM user. The
second half is what reaches someone who signed in before SCIM was set up and
has not signed in since.

When your IdP changes a SCIM user's `userName`, the staff members it reached by
the old name are stored under the new one. Later changes still reach them, and
another SCIM user who is given the old name does not.

### What a deactivation does

- The staff member is disabled, every session they hold is revoked, and their
  next request is sent to sign in.
- Signing in is refused with *"Your account has been deactivated in your
  identity provider."*, even if the IdP still authenticates them.
- The audit log records `staff.disabled`, with actor type `scim` (the secret your IdP presented) and
  `scim_deactivated` as the reason. A refused sign-in is a `staff.login.denied`
  with reason `scim_inactive`.
- When it matches nobody, your IdP gets the same answer, and the log records
  `scim_user.deactivation_unmatched` with the `userName` it sent. That is
  expected for someone who never signed in here. For someone who has, their
  access did not end: compare `userName` with what your IdP releases in
  `OIDC_USERNAME_CLAIM`, as in *How a SCIM user is matched* above.

A reactivation records `staff.enabled` and lets the person sign in again, with
a fresh sign-in: no session from before the reactivation validates again,
including one that was started in the moment the deactivation arrived.

**Once any SCIM user exists, a sign-in whose ID token carries no
`OIDC_USERNAME_CLAIM` is refused** (`staff.login.denied`, reason
`missing_username`). That is deliberate: no deactivation could ever reach such
a login. Make sure your IdP releases the claim before you provision anyone.

### Groups and roles

A group counts when it is one of `OIDC_ADMIN_GROUP`, `OIDC_APPROVER_GROUP` and
`OIDC_CONTRIBUTOR_GROUP`: the setting has to equal the SCIM group's
`displayName` or its `externalId`, exactly. Entra ID puts a group's object id in
the claim and sends the same id as `externalId`, so one setting fits both. Other
groups are stored and give nobody a role.

- **A change applies at once.** Someone in several groups has the highest of
  their roles. The audit log records `staff.role_changed` with the old and the
  new role, and the console's sessions stay open.
- **Leaving the last of these groups ends access**, as a sign-in refused for
  want of a role does: sessions and agent connections are revoked, and the log
  records `staff.role_removed`. The person is not disabled. They can sign in
  again if the groups claim then gives them a role.
- **SCIM sets roles only once it has the whole picture**: every group you have
  set has arrived, and the administrators' group has at least one member. The
  first sync therefore demotes nobody while it is still under way. Until then a
  change can only take away a role these groups gave. A higher
  role that the first sync did not apply arrives with the person's next sign-in.
  The console's
  **Sign-in** page says which of the two applies.
- **At sign-in the lower role counts** when SCIM and the groups claim disagree,
  since either can be out of date. A claim that gives no role refuses the
  sign-in whatever SCIM says, and someone in none of the SCIM groups gets the
  claim's role. After a promotion, a person may therefore keep the lower role
  until your IdP has sent the change.
- **The last administrator can be removed.** The deployment is not locked: put
  someone in the administrators' group at your IdP and let them sign in.
- **Set `SCIM_ENABLED=false` if you stop provisioning.** The groups that arrived
  last stay stored, and while SCIM is on, they go on capping the roles of their
  members at sign-in, even with every secret revoked.

Because SCIM can raise a role, `OIDC_USERNAME_CLAIM` must be a name that people
**cannot change themselves** at your IdP. Someone who could take a colleague's
sign-in name would be matched to that colleague's SCIM user, and so to their
groups.

### How fast "immediately" is

A change applies to the first request after your IdP calls this endpoint, and
when that call happens is up to your IdP. Okta sends a change as it happens.
Entra ID provisions in cycles, roughly every 40 minutes, so a deactivation can
take that long to arrive. Either way, it is far shorter than a session's
lifetime.

### Setting it up

1. Set **`SCIM_ENABLED=true`** and restart, then create a secret in the console
   under **Sign-in**. It is shown once and does not expire. Two can be valid at a
   time, so you can replace one without provisioning stopping: create the new
   one, enter it at your IdP, then revoke the old one.
2. Make `/auth/scim` reachable from your IdP. Its SCIM client calls in from
   the internet, so a deployment reachable only on a private network needs a
   route for this path.
3. Point the IdP at it:
   - **Entra ID:** in the enterprise application's *Provisioning*, choose
     *Automatic*. Tenant URL `https://<your host>/auth/scim`, secret token the
     one you minted. Under *Mappings → Provision Microsoft Entra ID Users*,
     keep `userName` mapped from `userPrincipalName`, and **untick *Delete***
     under *Target Object Actions* (see below).
   - **Okta:** a SCIM 2.0 app with base URL `https://<your host>/auth/scim`
     and HTTP header authentication with the token. Enable *Create Users*,
     *Update User Attributes* and *Deactivate Users*.

   To send groups as well:
   - **Entra ID:** under *Mappings*, enable *Provision Microsoft Entra ID
     Groups* and keep `externalId` mapped from `objectId`. Assign the role
     groups to the application, and set *Scope* to assigned users and groups.
     Members of a group nested in an assigned one are not provisioned.
   - **Okta:** enable *Push Groups* and push each role group by name. Assign
     the same people to the application: a pushed group holds only members who
     are assigned to it.
4. Check that the sign-in name your IdP sends as `userName` is the one it
   releases in `OIDC_USERNAME_CLAIM`. For Entra ID that means the user
   principal name in `preferred_username`.

### There is no DELETE for users

A deactivation is `PATCH` or `PUT` with `active: false`, which is what Entra ID
and Okta send when someone is disabled or unassigned. A SCIM `DELETE` is
refused. IdP clients send it with no body and no `Origin` header, which is also
what a request forged from another site can look like, so the application's
cross-site check answers `403` and *"Cross-site DELETE form submissions are
forbidden"*. That is why Entra ID's *Delete* action must be unticked. Entra
sends it when a user is permanently deleted, which comes after the deactivation
has already taken effect, so nothing is lost by refusing it.

A group can be deleted. Its members lose the role it gave them, as if each had
been removed from it.

### What the endpoint supports

`GET` and `POST /auth/scim/Users`, `GET`, `PUT` and `PATCH
/auth/scim/Users/{id}`, the same with `DELETE` under `/auth/scim/Groups`, and
`GET /auth/scim/ServiceProviderConfig`, all behind the secret and without a rate
limit. Filters are limited to `userName eq "…"` and `externalId eq "…"` for
users, `displayName eq "…"` and `externalId eq "…"` for groups, which is what
IdP clients send to check whether one exists. Of a user, only `userName`,
`externalId`, `displayName` and `active` are kept; of a group, `displayName`,
`externalId` and `members`. Other attributes your IdP maps, such as emails and
names, are accepted and ignored. A group's members are the ids of SCIM users; a
change that names an unknown one is refused whole. `excludedAttributes=members`
leaves them out of a response.

## 16. Agents and MCP

Staff can connect an AI agent, such as Claude Code, to the console through the
Model Context Protocol or through the JSON API, a REST API. The agent acts **as
the person who connected it, with the role the consent page named**, and the
audit log names both. If the
person's role changes later, the agent acts with the lower of the two: a
demotion reaches it when the person's role here is next read from the identity
provider, at their next sign-in or when SCIM sends a change of groups (§15),
and a promotion only once the person connects
it again. The Agents page shows the role each connection acts with.

### Turning it on

Two switches, each off by default, and each turns on one way in:

- **`MCP_ENABLED=true`** serves the MCP server at `<BASE_URL>/mcp` and its
  resource metadata, `/.well-known/oauth-protected-resource/mcp`.
- **`API_ENABLED=true`** serves the JSON API under `<BASE_URL>/api/v2`, its
  OpenAPI document included, and its resource metadata,
  `/.well-known/oauth-protected-resource/api/v2`.

What the two share answers while either is on: `/auth/oauth/*`,
`/.well-known/oauth-authorization-server`, the consent page and the console's
Agents page. Only `/auth/oauth/revoke` always answers, so that a secret or token
can be ended whatever the switches say. A path whose switch is off answers 404,
however it is spelled, and with both off the Agents entry is not in the
console's navigation. An agent can connect only to a resource whose switch is
on: an authorization request for the other is refused with `invalid_target`.

Whichever you turn on must be reachable from wherever the agent runs: from the
person's machine for a local client.

### Connecting an agent

With `MCP_ENABLED` on, the console's Agents page shows the steps for Claude,
ChatGPT, Gemini Enterprise and Microsoft Copilot Studio; the last two need a
client with a secret, described below. For any other client, add `<BASE_URL>/mcp` to it as a remote MCP
server; a client of the JSON API connects as "The JSON API" below describes,
through the same consent page. The client finds
this deployment's authorization server on its own, and sends the person to a
consent page in the console (signing them in first if needed). The page names
the client as its metadata document declares itself, with a link to the
homepage the document names; both are the client's own claim, with control and
direction-changing characters removed. Beneath them it says, in bold, which
host approving sends the person to, and shows the full redirect address and
the client's id (the address of its metadata document) — what tells two
clients on one host apart. It shows no logo: the console loads no image from
another site. **Approve** connects it; **Cancel** connects nothing.

A client identifies itself with a Client ID Metadata Document: its client id is
the HTTPS URL of a JSON document about it. This deployment fetches that document
itself, only from public addresses, with a 16 KiB and three-second limit, and
caches it for between five minutes and a day. There is no dynamic client
registration, so a client that needs one cannot connect.

### Clients with a secret

Some agents cannot present a metadata document: they sign in with a client ID
and a client secret that an administrator pastes into them. Gemini Enterprise
and Microsoft Copilot Studio are two. For these, an admin registers a client
under **Clients with a secret** on the Agents page, which is there while
`MCP_ENABLED` is on:

- The client has a name, shown to each person on the consent page, and one
  redirect address: a plain `https` address the vendor names, compared
  character for character with the one the agent sends. A vendor that shows
  its redirect address only after it holds the client ID and secret (Copilot
  Studio does) gets a client registered without one, and the address is
  entered afterwards; until then nobody can connect through it. Saving another
  address later ends every connection made through the client.
- The client ID (`tcagent_…`) stays on the page. The secret (`tcs_…`) is shown
  once and stored as a digest. **Replace secret** issues a new one and stops
  the earlier one at once; there is one secret at a time.
- The agent presents the secret at `/auth/oauth/token` on every exchange and
  refresh, and at `/auth/oauth/revoke`, as HTTP Basic or in the form body (`client_secret_basic`,
  `client_secret_post`). Wrong secrets are not counted, so nobody can lock a
  client out by sending them. PKCE is not required of such a client, but a
  challenge it sends is held to; it may omit `resource`, and it connects to `<BASE_URL>/mcp` only, never to the
  JSON API.
- Nothing else changes: each person approves their own connection on the
  consent page, the agent acts as that person, and the connection appears
  under Connected agents. The host the Agents page and the audit log show for
  it is the redirect address's.
- Deleting a client ends its connections and retires its client ID for good.
  A person whose connection ended this way is not blocked from connecting
  through another client.

Copilot Studio asks for a refresh URL as well: it is the token address,
`<BASE_URL>/auth/oauth/token`.

The steps the Agents page gives for the two vendors follow their documentation
and have not been tried against either product.

### Clients in a browser

A client that runs in a web page on another origin can connect too. The
discovery documents (`/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource/*`), `/auth/oauth/token`, `/auth/oauth/revoke`,
`/mcp` and `/api/v2` (its OpenAPI document included), each while it answers at
all, answer any origin (`Access-Control-Allow-Origin: *`) and answer its
preflight. The JSON API's `If-Match` may be sent, and its `ETag` and
`Location` read, from such a page. None of them reads
a cookie, and none ever allows credentials, so a page gains nothing from its
visitor being signed in to the console. The authorization endpoint, the
consent page and every console and portal page send no CORS header at all. If
your reverse proxy (§8) adds or strips CORS headers, leave these paths to the
application.

### What an agent can do

List, read, create, edit and translate every content type the console
maintains, and delete most of them, with the same checks the console applies:
**controls and FAQ answers, control groups, certifications, subprocessors,
posture statements, document categories, document groups, documents, updates and
agreements**.
For a document that includes setting its status and uploading and deleting its
files. For an agreement it includes creating a version and writing its text;
importing a text from a file is a console action only, and an agent cannot
delete an agreement. Of access, an agent reaches only the document groups: no
rule, request, grant, fact, setting or requester, beyond the counts of the
insights. An admin's agent reads and changes the groups; an approver's reads
their names and how many documents each holds.

A contributor's agent is the exception: it can only read and search the answer
library and report gaps, and no other tool is offered to it.

- **Publishing waits for the person.** These are not done when an agent asks.
  They appear under **Waiting for you** on the console's Agents page and on the
  overview, for the person (or an admin) to confirm or reject. Unanswered, they
  lapse after 24 hours:
  - publishing or withdrawing a control, certification, subprocessor or posture
    statement, and making an FAQ answer public or internal;
  - deleting a published control, certification, subprocessor or posture
    statement, or a public answer;
  - changing a published document's tier, or the document groups of a published
    document that is not public, from the document's side or the group's
    (`access_groups.change_documents`);
  - setting, changing or removing the agreement of a document group, even of an
    empty one, and deleting a group that has an agreement or holds a published
    document that is not public;
  - changing, adding or removing a name of a document group, because staff
    choose what a grant covers by it. A description does not wait;
  - changing a document's status (publishing, archiving, returning it to draft),
    always;
  - uploading or deleting a file of a published document;
  - changing which posture statements the home page shows, or their order
    there (`posture.reorder`): published means shown, the home page has six
    places, and publishing a seventh is refused rather than queued;
  - pinning or unpinning a document on the home page, or changing the order of
    the pinned ones (`documents.pin`): the home page has five places, every pin
    takes one whatever the document's status, and a sixth is refused rather
    than queued. The request fails if a document it would pin, or one it calls
    not shown, has changed before you confirm it;
  - setting, moving or clearing an update's publication date, including a
    future one, and changing the kind of an update that has a date, because
    subscribers to that kind may be emailed;
  - giving something published a text in a language whose readers have had
    none, neither in their language nor in the default one, because the portal
    then shows it to them; for an update with a date, a scheduled one included,
    subscribers may be emailed as well. The same goes for the name of a
    document category or control group that holds something published. A name of
    an agreement or of an FAQ category does not wait: readers see those without
    one;
  - moving a published document or control to a category or group whose name is
    readable in other languages than the one it leaves, because it then appears
    to, or disappears for, the readers of a language;
  - deleting an update that has a publication date, scheduled ones included;
  - publishing or retiring an agreement version, because requesters sign
    whatever is in force;
  - removing the texts of one language (`delete_translation`) from anything
    published, from an agreement with a published version, or from a category
    or control group that holds something published: readers of that language
    then get another language's text, or none.

  A request to publish or withdraw, to change a document's tier or groups, to
  rename a document group, or to date or re-kind an update, must change
  nothing else, and a text that makes
  something appear must be the only text its call changes. A request to show
  something that has no text yet says that nothing appears until it has one.
  A request to publish
  a document or an answer names its tier, and one that publishes a document in
  a restricted tier, or moves it there, names its document groups too, each with
  its agreement: an agent may have set them before, without confirmation. Where
  two groups or two agreements have the same name, the slug stands beside it.
  A document's slug always stands beside its title, as in
  `“SOC 2 report” [soc-2-report]`.
  Publishing or retiring an agreement
  version waits only when it would change something: a call that would be
  refused or change nothing (a version already published, already retired, a
  draft being retired, or one that does not exist) is answered at once. The
  text of a draft is the agent's to write; a published version's text cannot
  change at all. A request is confirmed against the record
  as it was when the agent asked: if the record changed since, or a file was
  added to or deleted from the document, or one of its document groups was
  deleted, or a group the request names was renamed or given another agreement,
  confirming it fails and nothing is
  done. One connection may leave 50 requests waiting; a further one
  is refused until some are decided.
- **An admin can make more wait.** Under **Review agent changes** on the Agents
  page, an admin ticks the sections whose published content agents may no
  longer change without confirmation. Drafts and API clients are not affected.
- **Some deletes are refused outright.** An agent cannot delete a published
  document: it first asks for the status change to be confirmed, then deletes.
  A control group that still holds controls and a document category that still
  holds documents are refused for everyone, console included, because deleting
  them would delete what is inside.
- **Uploading a file needs room in the request.** Through MCP an agent sends
  a file as base64, a third larger than the file; see `BODY_SIZE_LIMIT` in §3
  for the setting that must allow it. A file over `MAX_UPLOAD_MB` is refused.
- **A certification's issuer is optional.** Without one, the portal does not
  show an "Audited by" line.
- **No silent overwrites.** An agent sends the version it last read with every
  change; if somebody changed the record since, the change is refused. That
  holds for a change that waits as well: an agent that sends an out-of-date
  version gets `conflict`, not a queued request, and reads the record again
  before asking.
- **A translation is removed on purpose, never by emptying it.** A language
  left out of a call is unchanged. So is one sent with the text it already has:
  nothing is recorded, no date moves, and under review nothing waits. An
  optional text left out keeps its value, and one sent empty is removed. One that has a translation and is sent with
  its required texts empty is refused (reason `not_removable`), for agents,
  API clients and the console alike. Removing one is a call of its own,
  `<type>.delete_translation` with the language, and a button on the language's
  tab in the console, behind a question; it cannot be undone. A document
  category and an FAQ category keep their names in the default language, and
  so does a control group while it holds published controls: the portal shows
  a group only under a name in the reader's language or the default one. Where
  no name in the default language is stored, the others stay until there is
  one. For the same reason a control is refused when it would be published in a
  group with no name in the default language, or moved there while published. A
  draft agreement version's text in one language is removed with
  `agreements.delete_body`; a published version's text stays as it is.
- **A limit per connection.** `MCP_RATE_LIMIT_PER_MINUTE` calls a minute
  through MCP, and `API_RATE_LIMIT_PER_MINUTE` through the JSON API; each message of an MCP batch sent in one
  request counts as one.

### Insights as data

The figures on the console's **Insights** page are nine read-only operations,
so an agent or an API client reads the numbers the page draws, from the same
definitions:

| Operation | JSON API | What it counts |
| --- | --- | --- |
| `insights.headline` | `GET /api/v2/insights/headline` | Requests, decisions, approvals, the median time to a decision, downloads |
| `insights.activity` | `GET /api/v2/insights/activity` | Requests and downloads per day, week or month |
| `insights.funnel` | `GET /api/v2/insights/funnel` | Requests submitted, confirmed, approved, and followed by a download |
| `insights.decisions` | `GET /api/v2/insights/decisions` | How long decisions took, and how many a rule or a person made |
| `insights.arrivals` | `GET /api/v2/insights/arrivals` | Requests by weekday and hour |
| `insights.grants` | `GET /api/v2/insights/grants` | Grants whose access began, and those that ended after it did, per day, week or month |
| `insights.downloads` | `GET /api/v2/insights/downloads` | The documents downloaded most |
| `insights.demand` | `GET /api/v2/insights/demand` | The documents requested most |
| `insights.companies` | `GET /api/v2/insights/companies` | Requests and downloads per company domain |

- **Who may read them.** An agent whose person is an approver or an admin, the
  roles that open the page, and an API client that holds `insights:read`.
- **The period.** `window` is a number of days ending now, 30 when nothing is
  sent. `from` and `to` are calendar days instead, both included, 1096 days at
  most. Every answer carries `period`, the instants it counted between.
- **The timezone.** `timezone` is an IANA name such as `Europe/Berlin`, `UTC`
  when it is left out. Days, weeks and hours are cut in it, and `from` and `to`
  are its days. An offset such as `+02:00` is refused.
- **Filters.** `company` (a domain), `documentId`, `tier` and `label` (a label's
  key) narrow every figure. A public download has no requester, so `company`
  and `label` leave it out.
- **Unconfirmed requests.** A request whose email address is not confirmed is
  deleted four lifetimes of the link after it was submitted
  (`MAGIC_LINK_TTL_MINUTES`). `insights.funnel` still counts it as submitted,
  from the audit log, which holds nothing about the person; no other figure
  does. Under a filter deleted requests are left out and `verified` is `null`,
  because a deleted request can no longer be matched to one.
- **Comparison.** `insights.headline` and `insights.funnel` take `compare`, and
  then also answer `previous`: the same figures for the span of the same length
  before.
- **Columns.** A span of up to 31 days is counted per day, up to 183 per week
  (from Monday), and a longer one per month; the answer says which in `unit`.
- **What they return.** Counts, document ids and titles, and in
  `insights.companies` the company domains. No answer holds a requester's name
  or address. The tools are `insights_headline` and so on over MCP; over the
  JSON API the fields are the query string.

### The JSON API

With `API_ENABLED=true`, the same operations are a REST API at
`<BASE_URL>/api/v2`, for a script or a client that speaks HTTP rather than
MCP. An agent calling it acts as its person; an API client (below) acts as
itself.

- **Connecting.** The same OAuth flow, with `resource=<BASE_URL>/api/v2`. A
  connection is for one of the two: a client that wants MCP and the JSON API
  connects twice, and the consent page says which one it opens. A request
  without a token this API accepts answers 401, with a `WWW-Authenticate`
  challenge naming `/.well-known/oauth-protected-resource/api/v2`. Every call
  sends `Authorization: Bearer <token>`; none needs a cookie or an `Origin`.
- **Paths.** A content type is a collection, and a row is the collection's
  path followed by its id:

  ```
  GET    /api/v2/controls               list
  POST   /api/v2/controls               create
  GET    /api/v2/controls/{id}          read one
  PUT    /api/v2/controls/{id}          update (every field, not a patch)
  DELETE /api/v2/controls/{id}          delete
  PUT    /api/v2/controls/{id}/translations
  DELETE /api/v2/controls/{id}/translations/{locale}
  PUT    /api/v2/documents/{id}/status
  POST   /api/v2/answers/search
  GET    /api/v2/pending-actions/{id}
  ```

  The path names the row, so a body that names it too (an `id`, or another
  field the path carries) is refused. Every path and its body are in the
  OpenAPI document at `<BASE_URL>/api/v2/openapi.json`, which needs no token.
  A body is `application/json`; a call with nothing to send may send no body
  at all.
- **Versions.** A row's answer carries an `ETag`, the version it was read at.
  A change to a row sends it back as `If-Match`, exactly as it was received;
  the version is never a field of the body. If the row changed since, the
  answer is **412** and nothing is written: read the row again, then decide.
  A change that needs a version and is sent without `If-Match` answers
  **428**. Some deletes take a version without needing one: sent, it is
  checked the same way. The OpenAPI document marks, per call, whether
  `If-Match` is taken and whether it is required.
  An agreement version has no `GET` of its own and `create_version` returns
  no `updatedAt`: its tag is its `updatedAt` from `versions[]` in
  `GET /agreements/{id}`, written as `"<updatedAt>"`.
- **Waiting for the person.** A change that waits for its person (see "What
  an agent can do") answers **202** with
  `{"status": "waiting", "pendingActionId": …}` and a `Location` header,
  `/api/v2/pending-actions/<id>`. A `GET` there says what became of it:
  `waiting`, `confirmed`, `rejected`, `expired` or `failed`. Only the
  connection that asked can read it.
- **Uploading a file.** `POST /api/v2/documents/{documentId}/files` as
  `multipart/form-data`, with the file in a part named `file` (its filename is
  the one stored) and, as text parts, `locale`, `validFrom` and `validUntil`.
  A date part left out means the file has no such date. A file over
  `MAX_UPLOAD_MB` is refused.
- **Answers.** Success is **200** with the result, apart from the 202 above. A
  failure is a problem document (`application/problem+json`, RFC 9457) whose
  `type` is `tag:matchory.com,2026:trust-center/problem/<kind>`, with the
  field at fault in `field` where there is one: 400 `malformed-body`, 401
  `unauthorized`, 403 `forbidden`, 404 `not-found`, 405
  `method-not-allowed` (with `Allow`), 409 `conflict` or `precondition`, 412
  `stale`, 413 `payload-too-large`, 415 `unsupported-media-type`, 422
  `invalid`, 428 `precondition-required` and 429 `rate-limited` past
  `API_RATE_LIMIT_PER_MINUTE`, and 503 `unavailable` from the activity feed (§14). A client should key on `type`, which does not
  change. The 405 problem, with `Allow`, is for a method the API uses
  elsewhere but not on that path; a method it never uses (such as `PATCH`) is
  answered by the framework with a plain 405 and no problem document. No
  answer of a call is cached.

### API clients: an integration with no person behind it

A script or a sync job that has no person to sign in can be registered as an
**API client** instead, under **API clients** in the console (admins only). It
acts as itself, not as a person, and the audit log names it by the name you gave
it. The scopes below need **`API_ENABLED=true`**: with it off, the content API
answers 404, and the token request below is answered `unsupported_grant_type`
while `MCP_ENABLED` is on; with both off, `/auth/oauth/token` itself answers 404. A
client never reaches `/mcp`, whatever its scopes.

**Registering one.** Give it a name, tick the scopes it needs and create it. The
page shows its client id, which starts `tcp_`. A client is never deleted, so
that a record of what it did always has something to point at: **Disable** it
instead, and its tokens stop working with its next call, not at their expiry.
They are refused, not deleted: enabling it again within fifteen minutes makes
the tokens it was issued before work again. If a token may have leaked, revoke
the credential it came from as well, which ends that credential's tokens for good.

**Scopes.** A client acts within the scopes ticked on its page, and nothing
else; its scopes are read again on every call, so removing one takes effect at
once.

A client may also hold `activity:read` and `facts:write`, which open the activity
feed and facts and need no switch (§14).

- `insights:read` reads the figures of the Insights page ("Insights as data"
  above), company domains included, and nothing else.
- `content:read` lists and reads the content types of "What an agent can do".
- `content:write` creates, edits, translates and deletes them, and uploads
  files, apart from what `content:publish` covers. An operation an agent may
  never do, a client may not either.
- `content:publish` does what an agent's person would otherwise have to confirm
  (publishing and withdrawing, a document's tier and status, what a document
  group holds, what it is called and which agreement it asks for, an update's date,
  publishing or retiring an agreement version, and the rest of the list under
  "What an agent can do"). **A client with this scope acts without
  confirmation:** there is no Waiting for you step for it, and its call is done
  when it is answered. The page asks you to confirm that you mean to grant it.
  Without it, such a call is refused with 403. A publish (any change that would
  wait for a person if an agent made it) must still be the only change in its
  call, for a client too: save the other changes first, then publish in a
  separate request, or the call is refused with 422.

A client cannot mark an item reviewed, or approve an FAQ answer for sending without
review: those are a person's judgement, and no scope covers them. It cannot read
pending actions either, because it never has one.

**Credentials.** Each client has up to **two live credentials**, so one can be
replaced without a gap: add the new one, switch the integration over, then
revoke the old one. A revoked credential's tokens stop working at once; the
other's keep working. A credential may have an expiry date, after which it is no
longer accepted.

- **A client secret** (`tcs_…`) is shown once, when you add it, and cannot be
  read again. Treat it as a password: it is sent with every token request, and
  whoever has it can act as the client. A key, below, never leaves the system
  that holds it, and is the better choice for anything that runs unattended.
- **A static secret** (`tcb_…`) is for a system that can only send a fixed
  header. It is sent as `Authorization: Bearer <secret>` on every call, with no
  token request, and carries every scope the client holds. Like the client
  secret it is shown once. Prefer one of the other two where the system supports
  them: this one travels with every call and does not lapse unless you give it an
  expiry. Whoever holds it can end it for good at `/auth/oauth/revoke` (below).
- **A public key** is pasted as a JWK (an RSA, EC or Ed25519 public key; no
  private key is ever sent here). The client signs a short assertion with the
  private key it keeps.

**Getting a token.** `POST <BASE_URL>/auth/oauth/token` with
`grant_type=client_credentials` and `resource=<BASE_URL>/api/v2` (both
required). A `scope` parameter may narrow the token to some of the client's
scopes; naming one it does not hold is `invalid_scope`. The token (`tct_…`)
lasts 15 minutes and there is no refresh token: ask again when it expires.
Fetch a token and reuse it until it expires, rather than fetching one per call:
a client is issued at most 60 tokens an hour, and past that the request is
answered 429 with a `Retry-After` header. With a secret, send the client id and
secret as HTTP Basic credentials, each URL-encoded before the two are joined
with a colon and encoded as base64:

```sh
curl -sS "$BASE_URL/auth/oauth/token" \
  --user "$CLIENT_ID:$CLIENT_SECRET" \
  -d grant_type=client_credentials \
  -d resource="$BASE_URL/api/v2"
```

(`curl --user` sends them as given, which needs no encoding for the characters
the console issues.) The secret may instead be sent as the body field
`client_secret`, but never in both places. With a key, send a signed assertion:

```sh
curl -sS "$BASE_URL/auth/oauth/token" \
  -d grant_type=client_credentials \
  -d resource="$BASE_URL/api/v2" \
  -d client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer \
  -d client_assertion="$SIGNED_JWT"
```

The assertion is a JWT signed with `ES256`, `RS256` or `EdDSA` (matching the
registered key; no other algorithm is accepted) whose claims are:

- `iss` and `sub`: both the client id.
- `aud`: exactly `<BASE_URL>`, as one string; not the token endpoint's address
  and not an array.
- `exp`: at most five minutes from now.
- `jti`: a fresh unique value. Each assertion works once; presenting one a second
  time is refused.

Every refused client authentication answers **401** `{"error": "invalid_client"}`,
whatever the cause. Refused attempts are not counted, so nobody can lock a
client out by sending wrong secrets for it. Then call `/api/v2` with
`Authorization: Bearer <token>`, as "The JSON API" describes, except that a change a person would otherwise confirm
needs `content:publish` and is then done, never answered 202. A call outside the
client's scopes is 403, with `error="insufficient_scope"` and the scope it
needed in the `WWW-Authenticate` challenge. `POST <BASE_URL>/auth/oauth/revoke` with
`token=<tct_…>` ends a token at once, and with `token=<tcb_…>` it revokes that static
secret, as **Revoke** on the client's page does. Presenting the value is all it takes, so
a leaked one can be ended by whoever finds it; the audit log records it as the client's
own act. A client secret (`tcs_…`) and a SCIM secret are refused there with
`unsupported_token_type`: revoke those in the console. A request that names no
`token` in a form body is refused with `invalid_request`. The address answers even while
`MCP_ENABLED` and `API_ENABLED` are both off, as the activity feed and facts do.

**In the audit log.** An event made by a client names it ("API client" in the
**By** filter, and its name beside the event). The archive carries the
credential a token was issued from with every event (§13).

### How long a connection lasts, and ending one

A connected agent keeps working until its person's last sign-in is older than
`AGENT_SIGNIN_MAX_AGE_DAYS` (seven by default); then the person signs in again
and reconnects it. Signing in also re-reads their role from your identity
provider, so a demotion reaches the agent at the latest by then, and at once if
your identity provider sends groups through SCIM (§15). Deactivating
a person through SCIM ends their connections at once, and reactivating
them later does not bring any back. A sign-in refused because the person is no
longer in either group (§4), or because your identity provider's SCIM record
says they are deactivated (§15), ends their connections too, and counts as
their last sign-in being too old: Claude cannot connect them automatically
until they sign in successfully again.

That refusal finds the person by their identity provider's subject. If the
provider has issued them a new one, no record has it, and the refusal instead
closes the record an automatic connection would find for the address (see
"Who it connects" below), on the same terms: only while an issuer is trusted,
only for an address in `AGENT_EMAIL_DOMAINS` that is plain ASCII and that exactly
one record has (with two, an automatic connection connects nobody), and never when
the provider marks the address as anything but verified (`email_verified`
absent or `true`). Entra ID does not send `email_verified` by default, so there
the address is taken as the provider gives it, as an automatic connection takes
it; an identity provider that lets people edit their own address should send
the claim, or a person with no role who sets a colleague's address can end that
colleague's sessions and agents.

**Disconnect** on the Agents page ends a connection at once, and rejects
anything it was still waiting on. Each person sees and ends their own; an admin
sees and ends anyone's.

An ending the person did not make holds against the consent page too. When an
admin disconnects someone else's connection, or SCIM or a refused sign-in ends
it, that agent cannot be connected again for that person, on either resource,
until the connection is allowed again (see "A disconnection sticks" below):
the consent page says so in place of **Allow**, and an approval that arrives
anyway is refused. A connection the person disconnected themselves, or one the
server ended because its credentials turned up in two hands, blocks nothing:
the person reconnects the agent through the consent page.

The server ends a connection itself when its credentials turn up in two hands.
An agent in use renews its access every fifteen minutes with a credential that
works once; one presented again more than ten seconds after it was used ends
the connection. Within those ten seconds it is answered a second time, because
a client whose calls find their access expired together renews twice at once.
Such a client goes on with one of the two answers. If both are renewed, two
parties hold the connection, and it ends then. Either way the audit log records
the connection ended by the system, with the reason, and the person reconnects
the agent.

### Connecting Claude automatically

An organisation that uses Claude for work can have its Claude workspace
connect its members to this deployment with no consent page: Claude vouches
for the member with a signed identity assertion and exchanges it at
`/auth/oauth/token` for an access token. It is off until you trust an issuer, and
it works only while `MCP_ENABLED` or `API_ENABLED` is on; with both off, both
settings below are read and ignored and every agent path answers 404.

- **`AGENT_TRUSTED_ISSUERS`**: the Claude issuers you trust, separated by
  whitespace or commas. Each is exactly
  `https://identity.anthropic.com/issuers/<id>`, where the id is letters,
  digits, `_` and `-`, and is compared as written, so no trailing slash or
  other spelling matches. Take it
  from your Claude organisation's admin settings for enterprise-managed
  authorization of connectors (Anthropic's connector documentation, "Enterprise-managed
  auth", describes it). A value of any other shape stops the process at start.
  While it is empty, the token endpoint does not offer this grant type at all.
- **`AGENT_EMAIL_DOMAINS`**: the email domains an assertion may name, such as
  `example.com`, separated by whitespace or commas. **Required while
  `AGENT_TRUSTED_ISSUERS` is set**: with issuers and no domain the process
  stops at start. A domain matches exactly and ignoring case;
  `example.com` does not cover `eu.example.com`. The list is what guards
  against a member of your Claude organisation whose address is not a
  colleague's, such as a guest or a contractor.

**What trusting an issuer means.** You decide, for everyone in that Claude
organisation, that Claude may act as them here with their full role, and no
one is asked. The agent acts with the person's current role, so a promotion
reaches it on its next call. Trust only an organisation you control, and keep
`AGENT_EMAIL_DOMAINS` narrow.

**Who it connects.** The assertion's email address must be plain ASCII, with
no spaces, and match, in full and ignoring the case of the letters A to Z,
exactly one staff member's address; a plus tag or a dot makes another
address, and so does a letter outside ASCII, even one that looks like or
lowercases to an ASCII one. An assertion whose issuer marks the address as
not verified (`email_verified` false) is refused; one that says nothing about
it is accepted. A connection belongs to the Claude identity (the assertion's
subject) it was made for: while that person has a live connection from an
issuer, an assertion from another Claude identity through the same issuer is
refused, for either resource. Once no connection from that issuer is live,
the next one starts afresh. That person must have signed in
to the console within the
last `AGENT_SIGNIN_MAX_AGE_DAYS` and not be disabled. Nobody is ever created
by this path: someone who has never signed in is refused, as is an address
two staff records share. Claude must ask for `<BASE_URL>/mcp` or
`<BASE_URL>/api/v2`, whichever is turned on. A refused exchange is not in the audit log, because most
refusals have no grant to attach to; each writes one warning line to the
server log with the issuer and the reason, never the email address.

**What it makes.** One connection per person, resource and issuer, shown on
the Agents page as "Connected automatically by your organisation's Claude
workspace" with the issuer's id, and audited as `oauth_grant.created` with the
issuer, as the person through Claude. Every access token Claude collects this
way is audited too, as `oauth_grant.assertion_exchanged` with the issuer and
the address it came from. The access token lasts 15 minutes and there is no refresh token:
Claude sends a new assertion when it lapses, and each assertion works once.

**Removing an issuer** from `AGENT_TRUSTED_ISSUERS` stops new exchanges for
everyone at the next start. Tokens already issued keep working for up to 15
minutes. To end them sooner, disconnect the connections on the Agents page.

**A disconnection sticks.** When anyone disconnects an automatically
connected connection, Claude does not simply make it again at its next
assertion. While the most recent such connection of an issuer and resource is
disconnected, Claude is refused ("revoked; allow it again on the trust
center's Agents page") for that person on both resources, the MCP server and
the JSON API, and through every trusted issuer, not only the one that was
disconnected. The same holds when the system disconnected it, for example when
SCIM deactivated the person (§15): reactivating them does not let Claude back
in. The exception is Claude ending a connection itself (it revoked its own
token): that blocks nothing, and Claude may connect again at its next
assertion.

The Agents page lists the blocking connections under **Agents that cannot
reconnect**, to the person and to admins. **Allow again** clears one; Claude
connects that person again, as a new connection, at its next assertion once
nothing else refuses it (another block, a disabled person, or a sign-in
outside the window). An admin may allow any of them again. Anyone else may
allow again only a connection they disconnected themselves on the Agents
page; one disconnected by an admin, by SCIM or by a refused sign-in is listed
for them with a note that only an admin can allow it again. It records
`oauth_grant.reallowed` with who allowed it. A block also refuses the consent
page for that agent, so a person cannot connect it themselves while one stands.

A connection the person made on the consent page blocks only when somebody
other than the person ended it, as "How long a connection lasts, and ending
one" describes; it is then listed, and allowed again, the same way.

### In the audit log

An event made through an agent names the person followed by "through agent"
and the client's host, and its sentence is the agent's: "the agent of
l.reiter (claude.ai) renewed its tokens", "the agent of l.reiter (claude.ai)
updated control mfa". Its IP address and browser are those of the agent's
connection, not of the person. The archive carries both (§13).

A credential this server issued that is turned away is recorded too, with the
system as the actor, the reason, and the address it came from: a refused
sign-in code or renewal at `/auth/oauth/token`, and an access token refused at
`/mcp` or `/api/v2` because its connection ended, it is for the other of the
two, or its person is disabled. An access token refused only because it
expired is not recorded: a client renews one every quarter of an hour, and
calling with it first is ordinary. For one connection, at most five
refusals an hour are recorded at the token endpoint and five at `/mcp` and
`/api/v2`, so a client retrying cannot fill the log. A token this server never
issued is answered the same way and recorded nowhere.

