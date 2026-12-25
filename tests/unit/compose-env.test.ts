import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { settingNames } from '../../src/lib/server/config/parse';

function read(path: string): string {
	return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

function composeEnvironment(): Map<string, boolean> {
	const lines = read('compose.yaml').split('\n');
	const start = lines.indexOf('    environment:', lines.indexOf('  app:'));
	if (start === -1) throw new Error('no environment block in the app service');

	const entries = new Map<string, boolean>();
	for (const line of lines.slice(start + 1)) {
		if (/^\s*#/.test(line)) continue;
		const entry = /^ {6}([A-Z][A-Z0-9_]*):(.*)$/.exec(line);
		if (!entry) break;
		entries.set(entry[1]!, entry[2]!.trim() !== '');
	}
	return entries;
}

function documentedVariables(): Set<string> {
	const names = read('docs/self-hosting.md').matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm);
	return new Set([...names].map((match) => match[1]!));
}

function imageVariables(): Set<string> {
	const dockerfile = read('Dockerfile');
	const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
	const env = /^ENV ((?:.*\\\n)*.*)$/m.exec(runtime);
	if (!env) throw new Error('no ENV in the runtime stage');
	return new Set([...env[1]!.matchAll(/([A-Z][A-Z0-9_]*)=/g)].map((match) => match[1]!));
}

// Fixed by the image and by the volume and port compose.yaml declares.
const fixed = new Set(['STORAGE_DIR', 'PORT']);

describe('compose.yaml', () => {
	it('passes every setting the server reads', () => {
		const environment = composeEnvironment();
		const missing = settingNames().filter((name) => !fixed.has(name) && !environment.has(name));
		expect(missing).toEqual([]);
	});

	it('passes every variable the self-hosting guide documents', () => {
		const environment = composeEnvironment();
		const missing = [...documentedVariables()].filter(
			(name) => !fixed.has(name) && !environment.has(name)
		);
		expect(missing).toEqual([]);
	});

	// An entry with no value makes Docker remove the variable, the image's own ENV included.
	it('gives a value to every variable the image sets', () => {
		const environment = composeEnvironment();
		const erased = [...imageVariables()].filter((name) => environment.get(name) === false);
		expect(erased).toEqual([]);
	});
});

describe('the self-hosting guide', () => {
	it('lists every setting the server reads', () => {
		const documented = documentedVariables();
		expect(settingNames().filter((name) => !documented.has(name))).toEqual([]);
	});
});
