import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
	return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

/**
 * The app service's `environment` entries, as name → whether a value is given.
 * Read line by line rather than parsed: the file is ours, its shape is fixed
 * (two-space nesting, map syntax), and no YAML parser is a dependency.
 */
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

/** Every variable named in a table row of the self-hosting guide. */
function documentedVariables(): Set<string> {
	const names = read('docs/self-hosting.md').matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm);
	return new Set([...names].map((match) => match[1]!));
}

/** The variables the runtime image sets with ENV. */
function imageVariables(): Set<string> {
	const dockerfile = read('Dockerfile');
	const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
	const env = /^ENV ((?:.*\\\n)*.*)$/m.exec(runtime);
	if (!env) throw new Error('no ENV in the runtime stage');
	return new Set([...env[1]!.matchAll(/([A-Z][A-Z0-9_]*)=/g)].map((match) => match[1]!));
}

describe('compose.yaml', () => {
	// The shipped stack once passed only the variables needed to boot, so
	// SMTP_URL, ADDRESS_HEADER and every optional subsystem set in .env never
	// reached the container: a deployment that followed the guide sent no mail,
	// and nothing said so.
	it('passes every variable the self-hosting guide documents', () => {
		const environment = composeEnvironment();
		// Fixed by the image and by the volume and port compose.yaml declares.
		const fixed = new Set(['STORAGE_DIR', 'PORT']);
		const missing = [...documentedVariables()].filter(
			(name) => !fixed.has(name) && !environment.has(name)
		);
		expect(missing).toEqual([]);
	});

	// An entry with no value makes Docker remove the variable from the
	// container, the image's own ENV included. BODY_SIZE_LIMIT went that way
	// and fell back to adapter-node's 512K default.
	it('gives a value to every variable the image sets', () => {
		const environment = composeEnvironment();
		const erased = [...imageVariables()].filter((name) => environment.get(name) === false);
		expect(erased).toEqual([]);
	});
});
