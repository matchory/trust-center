import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { SCOPES, STRONG_SCOPES } from '../../src/lib/scopes';
import type { AnyOperation } from '../../src/lib/server/ops/define';

/**
 * What a service principal needs to call each operation is declared on the
 * operation, and this is where a forgotten declaration or a weakened one is
 * caught. The snapshot is the catalogue a reviewer reads when an operation is
 * added: a change to it is a change to what an integration may do.
 */
let operations: AnyOperation[];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-scopes-'))
	});
	operations = (await import('../../src/lib/server/ops')).listOperations();
});

function catalogue() {
	const names = (pick: (op: AnyOperation) => boolean) =>
		operations
			.filter(pick)
			.map((op) => op.name)
			.sort();
	const result: Record<string, string[]> = {};
	// From the scope list itself, so a scope added there is a key here.
	for (const scope of [...SCOPES, null]) {
		result[scope ?? 'none'] = names((op) => op.scope === scope);
	}
	for (const strong of STRONG_SCOPES) {
		result[`strong:${strong}`] = names((op) => op.strongScope === strong);
	}
	return result;
}

it('every operation declares a scope', () => {
	expect(operations.length).toBeGreaterThan(0);
	// `in` would pass a `scope: undefined` the type system was talked out of.
	for (const op of operations) expect(op.scope, op.name).not.toBeUndefined();
});

it("an operation whose agent mode is a function, or 'confirm', has a strong scope unless it has no scope", () => {
	for (const op of operations) {
		if (typeof op.agent === 'function' || op.agent === 'confirm') {
			expect(op.scope === null || op.strongScope === 'content:publish', op.name).toBe(true);
		}
	}
});

it("a strong scope is never an operation's plain scope", () => {
	for (const op of operations) {
		if (op.scope !== null) expect(STRONG_SCOPES, op.name).not.toContain(op.scope);
	}
});

it('person-only operations declare none', () => {
	for (const name of ['answers.mark_reviewed', 'answers.set_auto_send', 'pending_actions.get']) {
		expect(operations.find((op) => op.name === name)?.scope, name).toBeNull();
	}
});

it('the catalogue', () => {
	expect(catalogue()).toMatchSnapshot();
});
