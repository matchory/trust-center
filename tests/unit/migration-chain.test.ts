import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface Entry {
	idx: number;
	when: number;
	tag: string;
}

const read = <T>(file: string) => JSON.parse(readFileSync(`drizzle/meta/${file}`, 'utf8')) as T;
const { entries } = read<{ entries: Entry[] }>('_journal.json');
const number = (idx: number) => String(idx).padStart(4, '0');

describe('the migration chain', () => {
	it('numbers the entries without a gap or a repeat, as their files are numbered', () => {
		expect(entries.length).toBeGreaterThan(0);
		expect(entries.map(({ idx }) => idx)).toEqual(entries.map((_, position) => position));
		for (const { idx, tag } of entries) expect(tag.slice(0, 5), tag).toBe(`${number(idx)}_`);
	});

	it('stamps each entry later than the one before', () => {
		for (const [position, entry] of entries.slice(1).entries()) {
			expect(entry.when, entry.tag).toBeGreaterThan(entries[position]!.when);
		}
	});

	it('names every SQL file, and none that is missing', () => {
		const files = readdirSync('drizzle').filter((file) => file.endsWith('.sql'));
		expect(files.sort()).toEqual(entries.map(({ tag }) => `${tag}.sql`));
	});

	it('gives every entry a snapshot that follows its predecessor’s', () => {
		const files = readdirSync('drizzle/meta').filter((file) => file !== '_journal.json');
		const expected = entries.map(({ idx }) => `${number(idx)}_snapshot.json`);
		expect(files.sort()).toEqual(expected);

		let previous = '00000000-0000-0000-0000-000000000000';
		for (const file of expected) {
			const { id, prevId } = read<{ id: string; prevId: string }>(file);
			expect(prevId, file).toBe(previous);
			previous = id;
		}
	});
});
