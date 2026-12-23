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

## 1. Settings

```sh
H=$(tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//')
sed -E "s|^BASE_URL=.*|BASE_URL=https://$H|; s|^OIDC_ISSUER=.*|OIDC_ISSUER=https://$H:8443|" .env.example > "$S/env"
printf 'ORIGIN=https://%s\nHOST=127.0.0.1\nPORT=5173\nBODY_SIZE_LIMIT=40M\nADDRESS_HEADER=X-Forwarded-For\nAPI_ENABLED=true\n' "$H" >> "$S/env"
chmod 600 "$S/env"
```

`ORIGIN` is what lets form posts through, and `API_ENABLED` is what the sample
data needs. The database is the dev Postgres from `pnpm dev:up`; to leave that
one alone, create another database in it and change `DATABASE_URL` in `$S/env`.
Migrations run at boot.

## 2. The IdP and the app

```sh
pnpm dev:up
PHONE_HOST=$H docker compose -f compose.dev.yaml --profile phone up -d --build phone-idp
sudo tailscale serve --bg --https=8443 http://127.0.0.1:5557

pnpm build
node --env-file="$S/env" build/index.js > "$S/server.log" 2>&1 &
sudo tailscale serve --bg --https=443 http://127.0.0.1:5173
```

Check `sudo tailscale serve status` first: if 443 or 8443 already serve
something, another session has a preview up. Ask before replacing it.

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
export SAMPLE_BASE_URL=http://127.0.0.1:5173
SAMPLE_TOKEN=$(pnpm --silent dev:seed:token) pnpm --silent dev:seed
```

Under the hot-reload variant the address is `https://127.0.0.1:5173`, and the
seed needs `NODE_TLS_REJECT_UNAUTHORIZED=0`, because the certificate names the
tailnet host.

`dev:seed:token` signs in as the slot account `admin99` and creates an API
client named "Sample data seed" with a bearer secret, which it prints. Each run
creates another client, so keep the token for the session instead of minting
one per run. `dev:seed` fills the published content through `/api/v2`: control
groups and controls, document categories and documents with a PDF per
language, certifications, subprocessors, posture statements, questions and
answers, updates and the home page's pinned documents. It looks rows up by
slug, so a second run adds only what is missing. When an operation's input
changes, the seed fails with the API's problem document naming the field; fix
the seed in the same change.

It does not create access requests, grants, accepted agreements, subscribers
or history for the charts.

## 4. Taking it down

Stop only what this session started.

```sh
kill %1                                   # or the pid of the server started above
sudo tailscale serve --https=443 off      # --tcp=443 off for the hot-reload variant
sudo tailscale serve --https=8443 off
docker compose -f compose.dev.yaml --profile phone rm -sf phone-idp
```
