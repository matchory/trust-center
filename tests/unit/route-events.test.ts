import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The library function that writes records its event, in the same transaction. */
const ROOTS = ['src/routes/(admin)', 'src/routes/(portal)'];

const EXCEPTIONS: Record<string, string> = {
	'src/routes/(admin)/admin/audit/export/+server.ts':
		'Records a read: there is no write for the event to be atomic with.',
	'src/routes/(admin)/admin/requests/export/+server.ts':
		'Records a read: there is no write for the event to be atomic with.',
	'src/routes/(admin)/admin/companies/[domain]/report/+server.ts':
		'Records a read: there is no write for the event to be atomic with.',
	'src/routes/(portal)/access/records/[acceptanceId=uuid]/+server.ts':
		'Records a download: there is no write for the event to be atomic with.',
	'src/routes/(admin)/admin/agents/+page.server.ts':
		'Its one event, the review setting’s, already shares a transaction with the write; ' +
		'the setting lives in `ops/review.ts`, which the operations work owns.',
	'src/routes/(admin)/admin/oauth/consent/+page.server.ts':
		'Not atomic yet: the write is `approveAuthorization` in the OAuth module, and the event ' +
		'moves into it with the OAuth work, which owns that module.'
};

function routeFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return routeFiles(path);
		return entry.name.endsWith('.ts') ? [path] : [];
	});
}

const files = ROOTS.flatMap(routeFiles).map((file) => relative('.', file));
const recording = files.filter((file) => /\brecordEvents?\b/.test(readFileSync(file, 'utf8')));

describe('console and portal routes', () => {
	it('are found', () => {
		expect(files.length).toBeGreaterThan(50);
	});

	it('record no event of their own', () => {
		expect(recording.filter((file) => !(file in EXCEPTIONS))).toEqual([]);
	});

	it('name no exception that no longer records one', () => {
		expect(Object.keys(EXCEPTIONS).filter((file) => !recording.includes(file))).toEqual([]);
	});
});
