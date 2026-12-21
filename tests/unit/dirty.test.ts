import { describe, expect, it } from 'vitest';
import { changedNames, snapshotOf, type FormSnapshot } from '../../src/lib/admin/dirty';

const form = (entries: [string, string | File][]) => {
	const data = new FormData();
	for (const [name, value] of entries) data.append(name, value);
	return data;
};

describe('snapshotOf', () => {
	it('keeps repeated names, in order', () => {
		const snapshot = snapshotOf(
			form([
				['evidence', 'b'],
				['title.de', 'Zugang'],
				['evidence', 'a']
			])
		);
		expect(snapshot.get('evidence')).toEqual(['b', 'a']);
		expect(snapshot.get('title.de')).toEqual(['Zugang']);
	});

	it('skips names starting with an underscore', () => {
		const snapshot = snapshotOf(
			form([
				['_changed', 'title.de'],
				['status', 'implemented']
			])
		);
		expect([...snapshot.keys()]).toEqual(['status']);
	});

	it('skips File values', () => {
		const snapshot = snapshotOf(
			form([
				['file', new File(['x'], 'a.pdf')],
				['status', 'implemented']
			])
		);
		expect([...snapshot.keys()]).toEqual(['status']);
	});
});

describe('changedNames', () => {
	const before: FormSnapshot = new Map([
		['title.de', ['Zugang']],
		['evidence', ['a', 'b']]
	]);

	it('is empty when nothing changed', () => {
		expect(changedNames(before, new Map(before))).toEqual([]);
	});

	it('names a changed value', () => {
		const after = new Map(before).set('title.de', ['Zugriff']);
		expect(changedNames(before, after)).toEqual(['title.de']);
	});

	it('names a name present only after', () => {
		const after = new Map(before).set('slug', ['access']);
		expect(changedNames(before, after)).toEqual(['slug']);
	});

	it('names a name present only before', () => {
		const after = new Map(before);
		after.delete('evidence');
		expect(changedNames(before, after)).toEqual(['evidence']);
	});

	it('counts reordered repeated values as a change', () => {
		const after = new Map(before).set('evidence', ['b', 'a']);
		expect(changedNames(before, after)).toEqual(['evidence']);
	});

	it('sorts the names', () => {
		const after = new Map([
			['title.de', ['Zugriff']],
			['evidence', ['b']],
			['a', ['1']]
		]);
		expect(changedNames(before, after)).toEqual(['a', 'evidence', 'title.de']);
	});
});
