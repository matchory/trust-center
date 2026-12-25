import { expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { ControlStatus } from '../../src/lib/content-types';
import ControlPage from '../../src/routes/(admin)/admin/controls/[id=uuid]/+page.svelte';
import type { PageProps } from '../../src/routes/(admin)/admin/controls/[id=uuid]/$types';
import { hold, openSite, posts, settled, visit, type Answer } from './kit/site';

type Data = PageProps['data'];
type Texts = Record<string, { title: string; description: string }>;

const names = (de: string, en: string) => ({ de, en });
const at = (version: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, version));

const GROUPS = [
	{ id: 'access', names: names('Zugang', 'Access') },
	{ id: 'network', names: names('Netz', 'Network') }
].map((group, position) => ({
	...group,
	slug: group.id,
	position,
	updatedAt: at(0),
	translations: []
}));

const DOCUMENTS = [
	{ id: 'policy', titles: names('Richtlinie', 'Policy') },
	{ id: 'report', titles: names('Bericht', 'Report') },
	{ id: 'audit', titles: names('Prüfung', 'Audit') }
].map((document) => ({ ...document, slug: document.id, tier: 'public' }));

const fresh = () => ({
	version: 1,
	texts: {
		de: { title: 'Zutritt', description: 'Nur mit Karte.' },
		en: { title: 'Entry', description: 'By card only.' }
	} as Texts,
	groupId: 'access',
	status: 'implemented' as ControlStatus,
	published: false,
	evidence: ['policy']
});

/** What the made-up server stores, by control. */
export let stored: Record<string, ReturnType<typeof fresh>> = {};

/** Answers the next saves in place of the server; null lets it save again. */
export const saves: { answer: (() => Answer) | null } = { answer: null };

const STALE = { status: 409, data: { field: 'expectedUpdatedAt', message: 'stale' } };

function save(form: FormData, id: string): Answer | void {
	if (saves.answer) return saves.answer();
	const control = stored[id]!;
	if (form.get('expectedUpdatedAt') !== at(control.version).toISOString()) return STALE;

	const changed = (name: string) => form.getAll('_changed').includes(name);
	const text = (name: string) => String(form.get(name)).trim().replace(/\r\n/g, '\n');
	for (const locale of ['de', 'en']) {
		if (changed(`title.${locale}`) && !text(`title.${locale}`)) {
			return { status: 400, data: { field: 'title', locale, message: 'invalid' } };
		}
	}
	for (const [locale, texts] of Object.entries(control.texts)) {
		for (const field of ['title', 'description'] as const) {
			if (changed(`${field}.${locale}`)) texts[field] = text(`${field}.${locale}`);
		}
	}
	if (changed('groupId')) control.groupId = text('groupId');
	if (changed('status')) control.status = text('status') as ControlStatus;
	if (changed('evidence')) control.evidence = form.getAll('evidence').map(String);
	control.version++;
}

function setPublished(form: FormData, id: string): Answer | void {
	const control = stored[id]!;
	if (form.get('expectedUpdatedAt') !== at(control.version).toISOString()) return STALE;
	control.published = form.get('published') === 'true';
	control.version++;
}

function load(id: string) {
	const { version, texts, groupId, status, published, evidence } = stored[id]!;
	const group = GROUPS.find((other) => other.id === groupId)!;
	const titles = Object.fromEntries(
		Object.entries(texts).map(([locale, { title }]) => [locale, title])
	);
	return {
		control: {
			id,
			slug: id,
			groupId,
			status,
			published,
			position: 0,
			translations: Object.entries(texts).map(([locale, text]) => ({ locale, ...text })),
			titles,
			evidenceDocumentIds: evidence,
			ownerStaffId: null,
			reviewIntervalDays: null,
			reviewedAt: null,
			updatedAt: at(version)
		},
		breadcrumb: titles.en!,
		group,
		groups: GROUPS,
		documents: DOCUMENTS as unknown as Data['documents'],
		owners: [],
		history: [],
		readableIn: ['de', 'en'],
		portalHref: null,
		address: `https://trust.example.test/en/controls#control-${id}`,
		locale: 'en',
		locales: ['de', 'en'],
		defaultLocale: 'de',
		mailOff: false
	} satisfies Partial<Data>;
}

/** The control editor as the console has it. Once per file. */
export const openEditorSite = () =>
	openSite({
		'/admin/controls/[id]': {
			component: ControlPage,
			load: ({ id }) => load(id),
			actions: { save, setPublished }
		}
	});

export async function openEditor() {
	stored = { one: fresh(), two: fresh() };
	stored.two!.texts.en!.title = 'Second';
	saves.answer = null;
	await visit('/admin/controls/one');
}

export const editor = {
	title: page.getByTestId('translation-title-en'),
	description: page.getByTestId('translation-description-en'),
	group: page.getByRole('combobox', { name: 'Control group', exact: false }),
	status: (status: ControlStatus) => page.getByTestId(`control-status-${status}`),
	save: page.getByTestId('save-bar-save'),
	discard: page.getByTestId('save-bar-discard'),
	publish: page.getByTestId('publish-toggle'),
	bar: page.getByTestId('save-bar'),
	changes: page.getByTestId('save-bar-changes'),
	announcement: page.getByTestId('admin-announcement'),
	heading: page.getByRole('heading', { level: 1 }),
	chip: (id: string) => page.getByTestId(`evidence-chip-${id}`)
};

export async function link(id: string) {
	await page.getByTestId('evidence-add').click();
	await page.getByTestId(`evidence-option-${id}`).click();
}

export const unlink = (id: string) => editor.chip(id).getByRole('button').click();

/** What a save would post now, without the version and what the save bar adds. */
export function formValues() {
	const values: Record<string, string[]> = {};
	const form = document.querySelector<HTMLFormElement>('[data-testid="editor-form"]')!;
	for (const [name, value] of new FormData(form)) {
		if (name.startsWith('_') || name === 'expectedUpdatedAt') continue;
		(values[name] ??= []).push(String(value));
	}
	return values;
}

const arrived = (action: string) =>
	expect.poll(() => posts.filter((post) => post.action === action).length).toBeGreaterThan(0);

/** Presses `button`, and makes `edit` while the answer to its `action` is held back. */
export async function whilePosting(
	button: { click: () => Promise<void> },
	action: string,
	edit: () => Promise<unknown>
) {
	posts.length = 0;
	const release = hold(action);
	await button.click();
	await arrived(action);
	await edit();
	release();
	await settled();
}

export const duringSave = (edit: () => Promise<unknown>) => whilePosting(editor.save, 'save', edit);

/** Saves, and expects the form to hold afterwards what it held before, with nothing unsaved. */
export async function saveAll() {
	const before = formValues();
	posts.length = 0;
	await editor.save.click();
	await arrived('save');
	await settled();
	await expect.element(editor.bar).not.toBeInTheDocument();
	expect(formValues()).toEqual(before);
}

export function askedToLeave(answer: boolean) {
	return vi.spyOn(window, 'confirm').mockReturnValue(answer);
}

/** The save bar counts and names these fields, and no other. */
export async function unsaved(...fields: string[]) {
	await expect
		.poll(() => {
			const [count, names] = editor.changes.query()?.textContent.split(': ') ?? [];
			return { count: Number.parseInt(count ?? '0'), names: names?.split(', ').sort() };
		})
		.toEqual({ count: fields.length, names: fields.sort() });
}
