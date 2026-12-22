import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PinnedResponse } from '../../src/lib/server/oauth/fetch-guard';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

// `guardedGet` is this code's only way to the network, so nothing here reaches it.
const google = vi.hoisted(() => ({
	answer: (async () => {
		throw new Error('no network in tests');
	}) as (url: URL) => Promise<PinnedResponse>,
	asked: [] as string[]
}));

vi.mock('../../src/lib/server/oauth/fetch-guard', async (importOriginal) => ({
	...(await importOriginal<object>()),
	guardedGet: async (url: URL) => {
		google.asked.push(url.href);
		return google.answer(url);
	}
}));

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'branding-google-'))
	});
});

const fixture = async (name: string) =>
	new Uint8Array(await readFile(new URL(`../fixtures/theme/${name}`, import.meta.url)));
const SERIF_400_TTF = await fixture('fixture-serif-400.ttf');
const SERIF_700_WOFF = await fixture('fixture-serif-700.woff');
const SERIF_400 = await fixture('fixture-serif-400.woff2');
const SANS_ITALIC = await fixture('fixture-sans-variable-italic.woff2');

let previous: unknown;
let hadRow = false;
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { getStorage } = await import('../../src/lib/server/storage');
	const branding = await import('../../src/lib/server/content/branding');
	const fonts = await import('../../src/lib/server/content/google-fonts');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), getStorage, branding, fonts, schema };
}

beforeAll(async () => {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, 'branding'));
	hadRow = Boolean(row);
	previous = row?.value;
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (hadRow) {
		await db
			.update(schema.setting)
			.set({ value: previous })
			.where(eq(schema.setting.key, 'branding'));
	} else {
		await db.delete(schema.setting).where(eq(schema.setting.key, 'branding'));
	}
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const text = (body: string): PinnedResponse => ({
	status: 200,
	cacheControl: null,
	body,
	bytes: new TextEncoder().encode(body)
});
const bytes = (data: Uint8Array): PinnedResponse => ({
	status: 200,
	cacheControl: null,
	body: '',
	bytes: data
});

/** As `fonts.google.com/metadata/fonts` shapes it, trimmed to what is read. */
const LIST = {
	familyMetadataList: [
		{ family: 'Lato', category: 'Sans Serif', fonts: { '400': {}, '700': {} }, popularity: 10 },
		{
			family: 'Inter',
			category: 'Sans Serif',
			fonts: { '300': {}, '400': {}, '400i': {}, '700': {}, '900': {} },
			popularity: 4,
			isOpenSource: true
		},
		{ family: 'Only Bold', category: 'Display', fonts: { '700': {} }, popularity: 1 },
		{
			family: 'Closed',
			category: 'Serif',
			fonts: { '400': {} },
			popularity: 2,
			isOpenSource: false
		},
		// Left out: a CJK family, and one past the size limit.
		{
			family: 'Noto Sans JP',
			category: 'Sans Serif',
			fonts: { '400': {} },
			popularity: 3,
			primaryScript: 'Jpan'
		},
		{ family: 'Huge', category: 'Serif', fonts: { '400': {} }, popularity: 5, size: 9_000_000 },
		// A malformed entry is skipped; an overlong category is dropped.
		{ family: 42, fonts: { '400': {} } },
		{ family: 'Long Category', category: 'x'.repeat(200), fonts: { '400': {} }, popularity: 20 }
	]
};

const CSS = `
@font-face { font-family: 'Inter'; font-style: normal; font-weight: 400;
  src: url(https://fonts.gstatic.com/s/inter/v1/regular.ttf) format('truetype'); }
@font-face { font-family: 'Inter'; font-style: normal; font-weight: 700;
  src: url(https://fonts.gstatic.com/s/inter/v1/bold.ttf) format('truetype'); }
@font-face { font-family: 'Inter'; font-style: normal; font-weight: 700;
  src: url(https://elsewhere.example/bold.ttf) format('truetype'); }
@font-face { font-family: 'Inter'; font-style: italic; font-weight: 400;
  src: url(https://fonts.gstatic.com/s/inter/v1/italic.ttf) format('truetype'); }
`;

function reachableGoogle(files: Record<string, Uint8Array | Error> = {}, css = CSS) {
	return async (url: URL): Promise<PinnedResponse> => {
		if (url.href === 'https://fonts.google.com/metadata/fonts') return text(JSON.stringify(LIST));
		if (url.href === 'https://fonts.google.com/metadata/fonts/Inter') {
			return text(`)]}'\n${JSON.stringify({ family: 'Inter', license: 'ofl' })}`);
		}
		if (url.hostname === 'fonts.googleapis.com') return text(css);
		const file = {
			'/s/inter/v1/regular.ttf': SERIF_400_TTF,
			'/s/inter/v1/bold.ttf': SERIF_700_WOFF,
			'/s/inter/v1/italic.ttf': SANS_ITALIC,
			...files
		}[url.pathname];
		if (file instanceof Error) throw file;
		if (url.hostname === 'fonts.gstatic.com' && file) return bytes(file);
		throw new Error(`unexpected request to ${url.href}`);
	};
}

async function currentVersion(): Promise<string> {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ updatedAt: schema.setting.updatedAt })
		.from(schema.setting)
		.where(eq(schema.setting.key, 'branding'));
	return row?.updatedAt.toISOString() ?? '';
}

const submit = (fields: Record<string, string | File>) =>
	post('save', { organizationName: 'Acme', ...fields });
const removeFont = (face: string) => post('removeFont', { face });

async function post(action: 'save' | 'removeFont', fields: Record<string, string | File>) {
	const { actions } = await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
	const form = new FormData();
	form.set('version', await currentVersion());
	for (const [name, value] of Object.entries(fields)) form.set(name, value);
	const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions[action] as (event: unknown) => Promise<unknown>)({ ...event, request });
}

async function stored() {
	const { db, branding } = await modules();
	return branding.getBranding(db);
}

async function storedExists(key: string): Promise<boolean> {
	const { getStorage } = await modules();
	return (await getStorage().stat(key)) !== null;
}

beforeEach(async () => {
	const { db, branding, fonts } = await modules();
	fonts.forgetGoogleFontList();
	google.asked = [];
	google.answer = async () => {
		throw new Error('no network in tests');
	};
	await branding.setBranding(db, branding.parseBranding({ organizationName: 'Acme' }));
});

describe('the Google Fonts family list', () => {
	it('offers open-source families with an upright 400, most used first, with their portal weights', async () => {
		google.answer = reachableGoogle();
		const { fonts } = await modules();

		expect(await fonts.googleFontList()).toEqual({
			enabled: true,
			live: true,
			families: [
				{ family: 'Inter', category: 'Sans Serif', weights: [300, 400, 700], italics: [400] },
				{ family: 'Lato', category: 'Sans Serif', weights: [400, 700], italics: [] },
				{ family: 'Long Category', category: '', weights: [400], italics: [] }
			]
		});
	});

	it('is fetched once a day, not per page', async () => {
		google.answer = reachableGoogle();
		const { fonts } = await modules();
		const now = Date.now();

		await fonts.googleFontList(now);
		await fonts.googleFontList(now + 60 * 60_000);
		expect(google.asked).toHaveLength(1);
		await fonts.googleFontList(now + 25 * 60 * 60_000);
		expect(google.asked).toHaveLength(2);
	});

	it('falls back to the bundled families when Google cannot be reached, and asks again later', async () => {
		const { fonts } = await modules();
		const { FALLBACK_FAMILIES } =
			await import('../../src/lib/server/content/google-fonts-fallback');
		const now = Date.now();

		const list = await fonts.googleFontList(now);
		expect(list).toEqual({ enabled: true, live: false, families: FALLBACK_FAMILIES });
		expect(FALLBACK_FAMILIES).toHaveLength(50);
		expect(FALLBACK_FAMILIES.every((family) => family.weights.includes(400))).toBe(true);

		await fonts.googleFontList(now + 5 * 60_000);
		expect(google.asked).toHaveLength(1);
		await fonts.googleFontList(now + 11 * 60_000);
		expect(google.asked).toHaveLength(2);
	});

	it('is read from a file only under the e2e flag, never from the path alone', async () => {
		google.answer = reachableGoogle();
		const { fonts } = await modules();
		const path = fileURLToPath(new URL('../fixtures/google-fonts/list.json', import.meta.url));
		vi.stubEnv('GOOGLE_FONTS_LIST_FIXTURE', path);
		try {
			await fonts.googleFontList();
			expect(google.asked).toHaveLength(1);

			fonts.forgetGoogleFontList();
			vi.stubEnv('E2E_FIXTURES', 'true');
			expect((await fonts.googleFontList()).live).toBe(true);
			expect(google.asked).toHaveLength(1);
		} finally {
			vi.unstubAllEnvs();
			fonts.forgetGoogleFontList();
		}
	});

	it('is what the settings page streams, names and categories only', async () => {
		google.answer = reachableGoogle();
		const { load } = await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
		const data = (await load(fakeRequestEvent({ params: {} }) as never)) as unknown as {
			googleFontsEnabled: boolean;
			googleFonts: Promise<unknown>;
		};

		expect(data.googleFontsEnabled).toBe(true);
		expect(await data.googleFonts).toEqual({
			live: true,
			families: [
				{ family: 'Inter', category: 'Sans Serif' },
				{ family: 'Lato', category: 'Sans Serif' },
				{ family: 'Long Category', category: '' }
			]
		});
	});
});

describe('saving with a Google Fonts family chosen', () => {
	it('downloads its faces from Google’s file host only, stores them as WOFF2 and records the licence', async () => {
		google.answer = reachableGoogle();

		expect(await submit({ googleFamily: 'Inter' })).toEqual({ saved: true });

		const saved = await stored();
		expect(saved.googleFont).toEqual({ family: 'Inter', licence: 'ofl' });
		expect(
			saved.fontFaces.map(({ weight, style, contentType, fileName }) => ({
				weight,
				style,
				contentType,
				fileName
			}))
		).toEqual([
			{
				weight: { min: 400, max: 400 },
				style: 'normal',
				contentType: 'font/woff2',
				fileName: null
			},
			{
				weight: { min: 700, max: 700 },
				style: 'normal',
				contentType: 'font/woff2',
				fileName: null
			},
			// The italic fixture is a variable file.
			{ weight: { min: 200, max: 800 }, style: 'italic', contentType: 'font/woff2', fileName: null }
		]);
		for (const face of saved.fontFaces) expect(await storedExists(face.storageKey)).toBe(true);

		const css = google.asked.find((href) => href.startsWith('https://fonts.googleapis.com/'));
		expect(new URL(css!).searchParams.get('family')).toBe(
			'Inter:ital,wght@0,300;0,400;0,700;1,400'
		);
		expect(google.asked.some((href) => href.includes('elsewhere.example'))).toBe(false);
	});

	it('replaces uploaded faces, and deletes their files after the save', async () => {
		google.answer = reachableGoogle();
		await submit({ fontFiles: new File([SERIF_400 as BlobPart], 'Serif.woff2') });
		const uploaded = (await stored()).fontFaces[0]!;

		await submit({ googleFamily: 'Inter' });

		expect((await stored()).fontFaces).toHaveLength(3);
		expect(await storedExists(uploaded.storageKey)).toBe(false);
	});

	it('is replaced in turn by uploaded files, which are not added to it', async () => {
		google.answer = reachableGoogle();
		await submit({ googleFamily: 'Inter' });
		const downloaded = (await stored()).fontFaces;

		await submit({ fontFiles: new File([SERIF_400 as BlobPart], 'Serif.woff2') });

		const saved = await stored();
		expect(saved.googleFont).toBeNull();
		expect(saved.fontFaces.map((face) => face.fileName)).toEqual(['Serif.woff2']);
		for (const face of downloaded) expect(await storedExists(face.storageKey)).toBe(false);
	});

	it('downloads a stored family again when it is chosen again, so a removed face comes back', async () => {
		google.answer = reachableGoogle();
		await submit({ googleFamily: 'Inter' });
		await removeFont('700');
		const before = (await stored()).fontFaces;
		expect(before).toHaveLength(2);

		expect(await submit({ googleFamily: 'Inter' })).toEqual({ saved: true });

		const saved = await stored();
		expect(saved.googleFont).toEqual({ family: 'Inter', licence: 'ofl' });
		expect(saved.fontFaces).toHaveLength(3);
		for (const face of saved.fontFaces) expect(await storedExists(face.storageKey)).toBe(true);
		for (const face of before) expect(await storedExists(face.storageKey)).toBe(false);
	});

	it('asks Google for nothing when a save chooses no family', async () => {
		google.answer = reachableGoogle();
		await submit({ googleFamily: 'Inter' });
		const before = (await stored()).fontFaces;
		google.asked = [];

		expect(await submit({})).toEqual({ saved: true });
		expect(google.asked).toEqual([]);
		expect((await stored()).fontFaces).toEqual(before);
	});

	it('refuses a family the picker does not offer, and a family beside uploaded files', async () => {
		google.answer = reachableGoogle();

		expect(await submit({ googleFamily: 'Only Bold' })).toMatchObject({
			status: 400,
			data: { field: 'googleFamily', message: 'font-unknown', file: 'Only Bold' }
		});
		expect(
			await submit({
				googleFamily: 'Inter',
				fontFiles: new File([SERIF_400 as BlobPart], 'Serif.woff2')
			})
		).toMatchObject({ status: 400, data: { message: 'font-both' } });
		expect((await stored()).fontFaces).toEqual([]);
	});

	it('says so when Google cannot be reached for the download, and stores nothing', async () => {
		google.answer = reachableGoogle({ '/s/inter/v1/bold.ttf': new Error('connection reset') });
		const { getStorage } = await modules();
		const put = vi.spyOn(getStorage(), 'put');

		try {
			expect(await submit({ googleFamily: 'Inter' })).toMatchObject({
				status: 400,
				data: { field: 'googleFamily', message: 'font-unavailable', file: 'Inter' }
			});
			expect(put).not.toHaveBeenCalled();
		} finally {
			put.mockRestore();
		}
		expect((await stored()).fontFaces).toEqual([]);
	});

	it('refuses a family whose file is past the size limit, or not a font', async () => {
		const { ResponseTooLarge } = await import('../../src/lib/server/oauth/fetch-guard');
		google.answer = reachableGoogle({
			'/s/inter/v1/bold.ttf': new Error('document could not be fetched', {
				cause: new ResponseTooLarge('document is larger than 1048576 bytes')
			})
		});
		expect(await submit({ googleFamily: 'Inter' })).toMatchObject({
			data: { message: 'font-too-large' }
		});

		google.answer = reachableGoogle({ '/s/inter/v1/bold.ttf': new Uint8Array([1, 2, 3, 4]) });
		expect(await submit({ googleFamily: 'Inter' })).toMatchObject({
			data: { message: 'font-unreadable' }
		});
	});

	it('refuses faces that do not make a typeface, as uploads are', async () => {
		// No upright 400 in the CSS.
		google.answer = reachableGoogle({}, CSS.replace(/@font-face \{[^}]*regular\.ttf[^}]*\}/, ''));
		expect(await submit({ googleFamily: 'Inter' })).toMatchObject({
			data: { field: 'googleFamily', message: 'font-unavailable' }
		});
		// Two files for one weight and style.
		google.answer = reachableGoogle({ '/s/inter/v1/bold.ttf': SERIF_400_TTF });
		expect(await submit({ googleFamily: 'Inter' })).toMatchObject({
			data: { message: 'font-unavailable' }
		});
		expect((await stored()).fontFaces).toEqual([]);
	});
});
