# Matchory Trust Center

An open-source, self-hostable **Trust Center**: the buyer-facing proof layer that publishes a
company's security, privacy, and compliance posture, gates sensitive documents behind approval and
NDA, and records who accessed what and when. Built with SvelteKit and Postgres, first-class DE/EN
content, no third-party trackers on the public portal.

Licensed under [AGPL-3.0-or-later](./LICENSE).

## What it does

- **A public trust portal** in German and English — controls, certifications, subprocessors, FAQ,
  and a changelog — that makes no third-party requests and sets no cookies.
- **An answer library.** FAQ answers carry an owner, a review interval, a tier and framework mappings (CAIQ v4, HECVAT), and are found again for a questionnaire question by search. Past questionnaires (xlsx or csv) import as unpublished drafts, with an optional dry run (on by default in the console).
- **Gated documents.** A prospect requests access, confirms their address by magic link, and
  downloads a PDF watermarked with their name, their company, and when it was issued.
- **Access governance.** Domain rules auto-approve, deny, or route a request to staff triage.
  An approval's scope is a set: named documents, whole tiers, and named groups — reusable bundles
  granted by name. Grants carry an expiry, remind the holder once before they lapse, and can be
  revoked instantly.
- **NDAs, click-through and versioned.** An operator writes an agreement in Markdown, per locale;
  an approver confirms or waives the ones a request needs; the prospect reads and accepts. That
  produces an immutable record — the exact text, the typed name, the time, and its SHA-256 — stored,
  mailed to both parties, and downloadable afterwards. The grant's clock starts at acceptance, not
  at approval, and a document that gains an agreement later stops being downloadable the same day.
- **An append-only audit log** of every decision, sign-in, and download — enforced at the database,
  not by convention — with a filterable viewer for administrators.
- **Erasure on request.** A requester's identity is blanked and their audit events pseudonymized,
  without deleting the record that the access happened. A signed agreement keeps the columns that
  identify the counterparty — either the record identifies them or it should not be kept — while its
  rendered PDF is deleted.
- **Integrations**, each off until an operator sets it up:
  - **Webhooks.** What happens here — a request comes in, a grant is revoked, an NDA is accepted, a
    document is downloaded — sent as signed [Standard Webhooks](https://www.standardwebhooks.com),
    filtered per endpoint.
  - **Notification channels.** Messages in Slack and Microsoft Teams, about what each channel's
    team wants to hear. From either, approvers can decide a waiting request. Neither these nor webhooks leave the container unless
    `EVENT_EGRESS_ENABLED` is set, and private addresses are refused unless explicitly allowed.
  - **An audit log sink.** The audit log is shipped in batches to an S3 bucket under object lock, or
    to a SIEM over syslog, with a digest per batch that an auditor can re-verify.
  - **An inbound API** behind scoped, revocable tokens: `activity:read` reads the audit log, and
    `facts:write` lets your own automation — a CRM, say — assert labels about a company's domain
    that access rules act on.
  - **SCIM provisioning.** When your identity provider deactivates a staff member or changes their
    groups, their session ends or their role changes on their next request.

## Running it

For a real deployment, everything runs from one compose file:

```sh
cp .env.example .env
# Set POSTGRES_PASSWORD, BASE_URL, the OIDC_* values, SMTP_URL and MAIL_FROM.
docker compose up -d
```

Compose pulls the published image, `ghcr.io/matchory/trust-center` (amd64 and arm64), and
builds from the checkout only when it cannot. Pin a release with
`TRUST_CENTER_IMAGE=ghcr.io/matchory/trust-center:<version>` in `.env`.

See [`docs/self-hosting.md`](./docs/self-hosting.md) for every environment variable, worked
Keycloak and Authentik setups, reverse-proxy configuration, and backups.

## Developing

Requires Node 22+, [pnpm](https://pnpm.io), and Docker.

`pnpm test:integration` additionally needs **`openssl`** on `PATH`, from OpenSSL 1.1.1 or newer so
that `openssl req` accepts `-addext`. It is the only external binary any suite shells out to: the
audit sink's syslog tests generate a certificate valid for one day, because a fixture checked into
the repository would expire and fail the suite on a date nobody touched the code. The suite checks
for it up front and says so by name; nothing in the application itself needs it.

```sh
cp .env.example .env

# Postgres, Mailpit, and a dev OIDC provider for local staff login
pnpm dev:up

pnpm install
pnpm db:migrate
pnpm dev
```

The app is then served at http://localhost:5173.

Mail is queued rather than sent inline, and `.env.example` points `SMTP_URL` at the Mailpit
container: every verification link, decision notice, and expiry reminder lands in its web UI at
http://localhost:8025 instead of a real inbox.

## Configuration

See [`docs/self-hosting.md`](./docs/self-hosting.md), or [`.env.example`](./.env.example), for
every environment variable this app reads, with descriptions. One rule worth knowing up front: the locales a deployment can serve are compiled
into the build; `LOCALES` selects which of them are enabled.

## Commands

| Command                     | Description                                               |
| --------------------------- | --------------------------------------------------------- |
| `pnpm dev`                  | Start the dev server                                      |
| `pnpm dev:up` / `dev:down`  | Start / stop Postgres, Mailpit, and the dev OIDC provider |
| `pnpm build`                | Build a production version of the app                     |
| `pnpm test:unit`            | Run unit tests                                            |
| `pnpm test:integration`     | Run integration tests against a disposable Postgres       |
| `pnpm test:components`      | Run component tests in headless Chromium                  |
| `pnpm test:e2e`             | Run end-to-end tests against a production preview build   |
| `pnpm lint` / `pnpm format` | Check / fix formatting and lint issues                    |
| `pnpm check`                | Type-check the project                                    |
| `pnpm db:migrate`           | Apply database migrations                                 |
| `pnpm db:generate`          | Generate a migration from schema changes                  |

You can preview a production build with `pnpm preview`.
