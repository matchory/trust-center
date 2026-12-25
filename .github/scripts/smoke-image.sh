#!/usr/bin/env bash
# Boots a built image the way an operator runs it and proves it serves: CI runs
# this on the image it builds, and each release leg on the image it is about to
# publish, on that platform's own runner. One script for both, so the image a
# self-hoster pulls has passed the same checks as the one CI built.
#
# It brings its own Postgres on a private network rather than using the dev
# stack: the release runners have none, and a fresh database is what an
# operator's first start sees. No identity provider is needed, because nothing
# here signs in and discovery happens on first sign-in, not at start.
#
# Usage: smoke-image.sh <image>
set -euo pipefail

image="$1"
network="tc-smoke-$$"
app="tc-smoke-app-$$"
db="tc-smoke-db-$$"
database_url="postgres://trustcenter:trustcenter@$db:5432/trustcenter"

cleanup() {
	docker rm -f "$app" "$db" >/dev/null 2>&1 || true
	docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# The Postgres development runs against, digest and all.
postgres_image="$(sed -nE 's/^[[:space:]]*image: (postgres:[^[:space:]]+)$/\1/p' compose.dev.yaml)"

docker network create "$network" >/dev/null
# Checked over TCP: during first-start initialisation the image runs a server
# on the socket only, which a bare pg_isready would take for the real one.
docker run -d --name "$db" --network "$network" \
	-e POSTGRES_USER=trustcenter -e POSTGRES_PASSWORD=trustcenter -e POSTGRES_DB=trustcenter \
	--health-cmd 'pg_isready -h 127.0.0.1 -U trustcenter' --health-interval 1s --health-retries 60 \
	"$postgres_image" >/dev/null
for i in $(seq 1 60); do
	if [ "$(docker inspect -f '{{.State.Health.Status}}' "$db")" = healthy ]; then break; fi
	if [ "$i" = 60 ]; then docker logs "$db"; exit 1; fi
	sleep 1
done

docker run -d --name "$app" --network "$network" -p 127.0.0.1:3000:3000 \
	-e DATABASE_URL="$database_url" \
	-e BASE_URL=http://localhost:3000 \
	-e LOCALES=de,en -e DEFAULT_LOCALE=de \
	-e OIDC_ISSUER=http://localhost:5556 \
	-e OIDC_CLIENT_ID=trust-center -e OIDC_CLIENT_SECRET=dev-secret \
	-e OIDC_ADMIN_GROUP=trust-center-admins \
	"$image" >/dev/null

for i in $(seq 1 30); do
	if curl -fsS -o /dev/null http://localhost:3000/de; then break; fi
	if [ "$i" = 30 ]; then docker logs "$app"; exit 1; fi
	sleep 2
done

# The image's own HEALTHCHECK, run as Docker runs it: it is the only thing that
# proves the command works inside distroless, with no shell.
docker exec "$app" /nodejs/bin/node -e \
	"fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
for i in $(seq 1 15); do
	status="$(docker inspect -f '{{.State.Health.Status}}' "$app")"
	if [ "$status" = healthy ]; then break; fi
	if [ "$i" = 15 ]; then
		echo "health status: $status"
		docker logs "$app"
		exit 1
	fi
	sleep 2
done

# The operator commands docs/self-hosting.md names, run the way it names them:
# the image's entrypoint is node and distroless has no shell, so a file missing
# from the runtime stage fails here and nowhere else. Against the database the
# app has just migrated, both are no-ops.
for tool in tools/migrate.js tools/rebuild-activity-ids.js; do
	docker run --rm --network "$network" -e DATABASE_URL="$database_url" "$image" "$tool"
done

# Drawing needs pdfjs's data files and a native canvas build for this platform, and an upload that
# finds either missing only goes without its thumbnail.
drawn="$(docker run -i --rm "$image" tools/draw-thumbnail.js <<'PDF' | head -c 12 | tr -d '\0'
%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length 37 >>
stream
BT /F1 40 Tf 56 740 Td (Smoke) Tj ET
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
trailer
<< /Root 1 0 R >>
%%EOF
PDF
)"
case "$drawn" in
	RIFF*WEBP) ;;
	*) echo "the image draws no thumbnail"; exit 1 ;;
esac

# The thread that stamps downloads is a file of its own in the build, with the image's own packages.
docker run -i --rm "$image" --input-type=module - <<'JS'
import { Worker } from 'node:worker_threads';
const worker = new Worker('./build/server/chunks/pdf-worker.js', { execArgv: [] });
worker.on('message', ({ ok, message }) => {
	if (!ok) console.error(message);
	process.exit(ok ? 0 : 1);
});
worker.postMessage({
	kind: 'draw',
	fontDir: './assets/fonts',
	documentTitle: 'Smoke',
	bodyMd: 'Smoke',
	layout: { title: 'Smoke' }
});
JS

# SIGTERM ends the server by itself. 137 is Docker's SIGKILL once the grace period is over.
docker stop -t 20 "$app" >/dev/null
code="$(docker inspect -f '{{.State.ExitCode}}' "$app")"
if [ "$code" != 0 ]; then
	echo "exit code after docker stop: $code"
	docker logs "$app"
	exit 1
fi
