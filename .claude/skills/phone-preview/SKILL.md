---
name: phone-preview
description: Serve a running copy of this app, with sample content, to the user's phone or other devices over the tailnet. Use when asked to make the app reachable from a phone, to preview a change on a real device, or to fill a development instance with sample data.
---

# Phone preview

The app is served at `https://<tailnet host>` and a second dev IdP at
`https://<tailnet host>:8443`, both through `tailscale serve`, which is open to
the user's own devices only. The shared dev IdP on `localhost:5556` stays as it
is, because the e2e suites of other worktrees sign in against it.

Run everything from the worktree whose code should be shown. Keep the env file,
logs and certificate in the session's scratchpad (`$S` below), never in the
repository.

First look at `sudo tailscale serve status` and `docker ps`. If 443 or 8443
already serve something, or a container holds port 5557, another session has a
preview up: ask before replacing it. If something already listens on 5432 and
5556, the dev stack is running, started from another worktree perhaps: leave
out `pnpm dev:up` below. Compose names the project after the directory, so from
here it would start a second stack on ports that are taken.

## 1. Settings

```sh
pnpm dev:up                               # only when the dev stack is not running
H=$(tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//')
DB=phone_$(basename "$PWD" | tr -c 'a-z0-9\n' _)
docker exec "$(docker ps -q --filter publish=5432)" createdb -U trustcenter "$DB"
sed -E "s|^BASE_URL=.*|BASE_URL=https://$H|; s|^OIDC_ISSUER=.*|OIDC_ISSUER=https://$H:8443|; s|^(DATABASE_URL=.*/).*|\1$DB|; s|^STORAGE_DIR=.*|STORAGE_DIR=$S/storage|" .env.example > "$S/env"
printf 'ORIGIN=https://%s\nHOST=127.0.0.1\nPORT=5173\nBODY_SIZE_LIMIT=40M\nADDRESS_HEADER=X-Forwarded-For\nAPI_ENABLED=true\n' "$H" >> "$S/env"
chmod 600 "$S/env"
```

`ORIGIN` is what lets form posts through, and `API_ENABLED` is what the sample
data needs. The preview gets a database of its own inside the dev Postgres,
because migrations run at boot: on the shared one, a branch's migration would
make Drizzle skip those of other branches that are stamped earlier. If
`createdb` says it exists, an earlier preview of this worktree was not taken
down; drop it as in step 4 and create it again.

## 2. The IdP and the app

```sh
PHONE_HOST=$H docker compose -f compose.dev.yaml --profile phone up -d --build phone-idp
sudo tailscale serve --bg --https=8443 http://127.0.0.1:5557

pnpm build
node --env-file="$S/env" build/index.js > "$S/server.log" 2>&1 &
sudo tailscale serve --bg --https=443 http://127.0.0.1:5173
```

Then `curl -sI https://$H/en` should answer 200 (the first request waits up to
half a minute for the certificate), and the user opens `https://$H` on the
phone. They sign in at the IdP with any login it knows, such as `admin`, and
any password.

For hot reload, serve `vite dev` in place of the build. Vite then holds the
certificate itself and Tailscale passes the connection through:

```sh
sudo tailscale cert --cert-file "$S/cert.pem" --key-file "$S/key.pem" "$H"
sudo chown "$(id -u):$(id -g)" "$S/cert.pem" "$S/key.pem" && chmod 600 "$S/key.pem"
sudo tailscale serve --https=443 off
PHONE_HOST=$H PHONE_TLS_CERT=$S/cert.pem PHONE_TLS_KEY=$S/key.pem \
  node --env-file="$S/env" node_modules/vite/bin/vite.js dev --config tools/phone-preview/vite.config.mjs > "$S/dev.log" 2>&1 &
sudo tailscale serve --bg --tcp=443 tcp://127.0.0.1:5173
```

## 3. Sample content

```sh
export SAMPLE_BASE_URL=https://$H
SAMPLE_TOKEN=$(pnpm --silent dev:seed:token) pnpm --silent dev:seed
```

The address has to be the app's `BASE_URL`: sign-in returns there, and on any
other host it does not find the cookies it started with. The seed refuses an
address that is neither this machine nor a tailnet host.

`dev:seed:token` signs in as the slot account `admin99` and creates an API
client named "Sample data seed" with a bearer secret, which it prints. Each run
creates another client, so keep the token for the session instead of minting
one per run. `dev:seed` fills the published content through `/api/v2`: control
groups and controls, document categories and documents with a PDF per
language, certifications, subprocessors, posture statements, questions and
answers, updates and the home page's pinned documents. It looks rows up by
slug, so a second run adds only what is missing, and publishes again what was
withdrawn. Documents already pinned stay as they are, and posture statements
that find the home page full stay unpublished. When an operation's input
changes, the seed fails with the API's problem document naming the field; fix
the seed in the same change.

It does not create access requests, grants, accepted agreements, subscribers
or history for the charts.

## 4. Taking it down

Stop only what this session started. After `kill` the server closes its port but
lives on until its database connections end, which `dropdb --force` does.

```sh
kill %1                                   # or the pid of the server started above
sudo tailscale serve --https=443 off      # --tcp=443 off for the hot-reload variant
sudo tailscale serve --https=8443 off
docker compose -f compose.dev.yaml --profile phone rm -sf phone-idp
docker exec "$(docker ps -q --filter publish=5432)" dropdb --force -U trustcenter "$DB"
rm -r "$S/storage"
```
