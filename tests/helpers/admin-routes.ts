import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ADMIN_DIR = fileURLToPath(new URL('../../src/routes/(admin)/', import.meta.url));

/** What a parameter is filled with so the matcher accepts the path. */
const FILL: Record<string, () => string> = {
	'[id=uuid]': () => randomUUID(),
	'[versionId=uuid]': () => randomUUID(),
	'[domain]': () => 'example.com'
};

/**
 * Every console route: each `+page.svelte` and `+server.ts` under `(admin)`,
 * as the route id the hook sees and a `/en` path that reaches it. Read from the
 * file tree, so a route added later is in every sweep built on this without
 * anyone listing it.
 *
 * A parameter this does not know throws, naming this helper: filled with
 * anything, a `[slug]` route would 404 in the sweep and read as a broken
 * route rather than as a helper that needs one more entry.
 */
export function adminRouteIds(): { routeId: string; path: string }[] {
	const files = readdirSync(ADMIN_DIR, { recursive: true, encoding: 'utf8' }).filter(
		(file) => file.endsWith('+page.svelte') || file.endsWith('+server.ts')
	);
	const routes = new Map<string, string>();
	for (const file of files) {
		const segments = file.split(/[\\/]/).slice(0, -1);
		const routeId = ['/(admin)', ...segments].join('/');
		const path = segments
			.filter((segment) => !/^\(.+\)$/.test(segment))
			.map((segment) => {
				if (!segment.startsWith('[')) return segment;
				const fill = FILL[segment];
				if (!fill) {
					throw new Error(
						`adminRouteIds() cannot fill ${segment} in ${routeId}: add it to tests/helpers/admin-routes.ts`
					);
				}
				return fill();
			});
		routes.set(routeId, ['/en', ...path].join('/'));
	}
	return [...routes]
		.map(([routeId, path]) => ({ routeId, path }))
		.sort((a, b) => a.routeId.localeCompare(b.routeId));
}
