import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	CONSOLE_ENDPOINTS,
	CONSOLE_ROUTES,
	roleReaches
} from '../../src/lib/server/auth/console-routes';
import { ROLE_RANK, type StaffRole } from '../../src/lib/server/auth/roles';

const ROUTES = 'src/routes/(admin)';

const files = readdirSync(ROUTES, { recursive: true, encoding: 'utf8' });
const routeIdOf = (file: string) => ['/(admin)', ...file.split(/[\\/]/).slice(0, -1)].join('/');
const idsOf = (name: RegExp) =>
	[...new Set(files.filter((file) => name.test(file)).map(routeIdOf))].sort();

const pages = idsOf(/(^|[\\/])\+page(@[^\\/]*)?\.(svelte|ts|js|server\.ts|server\.js)$/);
const endpoints = idsOf(/(^|[\\/])\+server\.(ts|js)$/);

interface Operation {
	name: string;
	role: StaffRole;
	run: unknown;
}

function isOperation(value: unknown): value is Operation {
	return typeof value === 'object' && value !== null && 'run' in value && 'role' in value;
}

async function operationsOf(file: string): Promise<Operation[]> {
	const source = readFileSync(`${ROUTES}/${file}`, 'utf8');
	const found: Operation[] = [];
	for (const [, names, path] of source.matchAll(
		/import \{([^}]*)\} from '#lib\/(server\/ops\/[^']+)'/g
	)) {
		const module = (await import(/* @vite-ignore */ `../../src/lib/${path}`)) as Record<
			string,
			unknown
		>;
		for (const name of names!.split(',').map((part) => part.trim().split(' as ')[0]!)) {
			const value = module[name];
			if (isOperation(value)) found.push(value);
		}
	}
	return found;
}

describe('CONSOLE_ROUTES', () => {
	it('names every console route, and none that does not exist', () => {
		expect(pages.length).toBeGreaterThan(50);
		expect(Object.keys(CONSOLE_ROUTES).sort()).toEqual(
			[...new Set([...pages, ...endpoints])].sort()
		);
	});

	it('knows which of them are endpoints and not pages', () => {
		expect([...CONSOLE_ENDPOINTS].sort()).toEqual(endpoints.filter((id) => !pages.includes(id)));
	});

	it('opens exactly these to a contributor', () => {
		const open = Object.keys(CONSOLE_ROUTES).filter((id) => roleReaches('contributor', id));
		expect(open.sort()).toEqual([
			'/(admin)/admin/agents',
			'/(admin)/admin/library',
			'/(admin)/admin/oauth/consent',
			'/(admin)/admin/refused',
			'/(admin)/admin/theme'
		]);
	});

	it('gives a route the role of the strictest operation it uses', { timeout: 60_000 }, async () => {
		const strictest = new Map<string, StaffRole>();
		for (const file of files.filter((file) => /\+(page\.)?server\.ts$/.test(file))) {
			for (const { role } of await operationsOf(file)) {
				const id = routeIdOf(file);
				const known = strictest.get(id);
				if (!known || ROLE_RANK[role] > ROLE_RANK[known]) strictest.set(id, role);
			}
		}

		expect(strictest.get('/(admin)/admin/controls/[id=uuid]')).toBe('approver');
		expect(strictest.get('/(admin)/admin/agreements/[id=uuid]')).toBe('admin');
		expect(strictest.get('/(admin)/admin/insights/export/[metric]')).toBe('approver');
		for (const [id, role] of strictest) expect.soft(CONSOLE_ROUTES[id], id).toBe(role);
	});
});

describe('roleReaches', () => {
	it('lets no role reach a route without an entry', () => {
		for (const role of ['admin', 'approver', 'contributor'] as const) {
			expect(roleReaches(role, '/(admin)/admin/rules/added-later')).toBe(false);
			expect(roleReaches(role, '/(admin)/admin/rules-archive')).toBe(false);
		}
	});

	it('follows the order of the roles', () => {
		const rules = '/(admin)/admin/rules';
		const requests = '/(admin)/admin/requests';
		expect(roleReaches('admin', rules)).toBe(true);
		expect(roleReaches('approver', rules)).toBe(false);
		expect(roleReaches('approver', requests)).toBe(true);
		expect(roleReaches('contributor', requests)).toBe(false);
	});
});
