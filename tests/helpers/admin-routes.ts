import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ADMIN_DIR = fileURLToPath(new URL('../../src/routes/(admin)/', import.meta.url));

const FILL: Record<string, () => string> = {
	'[id=uuid]': () => randomUUID(),
	'[versionId=uuid]': () => randomUUID(),
	'[fileId=uuid]': () => randomUUID(),
	'[domain]': () => 'example.com',
	'[metric]': () => 'requests'
};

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
