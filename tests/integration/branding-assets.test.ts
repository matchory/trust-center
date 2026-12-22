import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The font and dark-logo routes and the branding action that feeds them. The
 * suite shares one database, so the `branding` setting row is put back exactly
 * as found (or removed, if there was none) after the file.
 */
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
		// The settings page's load would otherwise ask Google for its font list;
		// branding-google-fonts.test.ts covers that path with the fetch mocked.
		GOOGLE_FONTS_ENABLED: 'false',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'branding-assets-'))
	});
});

let previous: unknown;
let hadRow = false;
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { getStorage, newStorageKey } = await import('../../src/lib/server/storage');
	const branding = await import('../../src/lib/server/content/branding');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), getStorage, newStorageKey, branding, schema };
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

/* Real fonts, subset to "Aa" (tests/fixtures/theme/README.md): the action
   reads each file's weight, so a signature alone is refused now. */
const fixture = async (name: string) =>
	new Uint8Array(await readFile(new URL(`../fixtures/theme/${name}`, import.meta.url)));
const SERIF_400_TTF = await fixture('fixture-serif-400.ttf');
const SERIF_400 = await fixture('fixture-serif-400.woff2');
const SERIF_700 = await fixture('fixture-serif-700.woff2');
const SERIF_700_WOFF = await fixture('fixture-serif-700.woff');
const SANS_VARIABLE = await fixture('fixture-sans-variable-normal.woff2');
const SANS_VARIABLE_ITALIC = await fixture('fixture-sans-variable-italic.woff2');
/** A TrueType signature and an empty table directory: a font with no weight to read. */
const NO_TABLES = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function setBrandingTo(patch: Record<string, unknown>) {
	const { db, branding } = await modules();
	await branding.setBranding(db, branding.parseBranding({ organizationName: 'Acme', ...patch }));
}

async function storedExists(key: string): Promise<boolean> {
	const { getStorage } = await modules();
	return (await getStorage().stat(key)) !== null;
}

async function callFont(face: string, query = ''): Promise<unknown> {
	const { GET } = await import('../../src/routes/api/branding/font/[face]/+server');
	try {
		return await GET(
			fakeRequestEvent({
				params: { face },
				url: `https://trust.example.com/api/branding/font/${face}${query}`
			}) as never
		);
	} catch (cause) {
		return cause;
	}
}

/** Stores `bytes` and returns the face a record would hold for them. */
async function storedFace(
	bytes: Uint8Array,
	weight: [number, number],
	style: 'normal' | 'italic' = 'normal'
) {
	const { getStorage, newStorageKey } = await modules();
	const key = newStorageKey();
	const stored = await getStorage().put(key, bytes);
	return {
		storageKey: key,
		contentType: 'font/woff2',
		sha256: stored.sha256,
		weight: { min: weight[0], max: weight[1] },
		style
	};
}

describe('GET /api/branding/font/{face}', () => {
	it('serves a stored face by its key, for good at its version and briefly at any other', async () => {
		const face = await storedFace(SANS_VARIABLE_ITALIC, [200, 800], 'italic');
		await setBrandingTo({ fontFaces: [await storedFace(SERIF_400, [400, 400]), face] });
		const version = `?v=${face.sha256.slice(0, 12)}`;

		const response = (await callFont('200-800-italic', version)) as Response;

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('font/woff2');
		expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(SANS_VARIABLE_ITALIC);

		// An old address, or none, is answered with what is stored now: never
		// kept for good, or a replaced file would linger under it.
		for (const query of ['', '?v=000000000000']) {
			const other = (await callFont('200-800-italic', query)) as Response;
			expect(other.headers.get('cache-control')).toBe('public, max-age=60');
		}
	});

	it('serves a record stored one file per weight at the address its stylesheet named', async () => {
		const { storageKey, sha256 } = await storedFace(SERIF_400, [400, 400]);
		await setBrandingTo({ fonts: { '400': { storageKey, contentType: 'font/woff2', sha256 } } });

		expect(((await callFont('400')) as Response).status).toBe(200);
	});

	it('answers 404 for a face nobody stored, and for a key that names none', async () => {
		await setBrandingTo({ fontFaces: [await storedFace(SERIF_400, [400, 400])] });
		expect(await callFont('700')).toMatchObject({ status: 404 });
		expect(await callFont('400-italic')).toMatchObject({ status: 404 });
		expect(await callFont('../400')).toMatchObject({ status: 404 });
	});

	it('answers 404, not 500, when the stored object is gone', async () => {
		const face = await storedFace(SERIF_400, [400, 400]);
		const { getStorage } = await modules();
		await getStorage().delete(face.storageKey);
		await setBrandingTo({ fontFaces: [face] });

		expect(await callFont('400')).toMatchObject({ status: 404 });
	});
});

describe('GET /api/branding/logo-dark', () => {
	it('answers 404 when no dark logo is set', async () => {
		await setBrandingTo({});
		const { GET } = await import('../../src/routes/api/branding/logo-dark/+server');

		await expect(GET(fakeRequestEvent({ params: {} }) as never)).rejects.toMatchObject({
			status: 404
		});
	});

	it('serves a stored dark logo with its content type', async () => {
		const { getStorage, newStorageKey } = await modules();
		const key = newStorageKey();
		await getStorage().put(key, PNG);
		await setBrandingTo({ darkLogoStorageKey: key, darkLogoContentType: 'image/png' });
		const { GET } = await import('../../src/routes/api/branding/logo-dark/+server');

		const response = (await GET(
			Object.assign(fakeRequestEvent({ params: {} }), { setHeaders: () => {} }) as never
		)) as Response;

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('image/png');
	});

	it('is kept for good at its current version and briefly at any other address', async () => {
		const { getStorage, newStorageKey, branding } = await modules();
		const key = newStorageKey();
		await getStorage().put(key, PNG);
		await setBrandingTo({ darkLogoStorageKey: key, darkLogoContentType: 'image/png' });
		const { GET } = await import('../../src/routes/api/branding/logo-dark/+server');
		const cacheAt = async (url: string) =>
			((await GET(fakeRequestEvent({ params: {}, url }) as never)) as Response).headers.get(
				'cache-control'
			);

		const current = `https://trust.example.com/api/branding/logo-dark?v=${branding.logoVersion(key)}`;
		expect(await cacheAt(current)).toBe('public, max-age=31536000, immutable');
		// A replaced version, or none: the current logo, which may change again.
		expect(await cacheAt('https://trust.example.com/api/branding/logo-dark?v=000000000000')).toBe(
			'public, max-age=60'
		);
		expect(await cacheAt('https://trust.example.com/api/branding/logo-dark')).toBe(
			'public, max-age=60'
		);
	});

	it('answers 404, not 500, when the stored object is gone', async () => {
		const { getStorage, newStorageKey } = await modules();
		const key = newStorageKey();
		await getStorage().put(key, PNG);
		await getStorage().delete(key);
		await setBrandingTo({ darkLogoStorageKey: key, darkLogoContentType: 'image/png' });
		const { GET } = await import('../../src/routes/api/branding/logo-dark/+server');

		await expect(GET(fakeRequestEvent({ params: {} }) as never)).rejects.toMatchObject({
			status: 404
		});
	});
});

// Browsers ask for /favicon.ico by themselves on every page that names no icon,
// which every console page and error page is.
describe('GET /favicon.ico', () => {
	it('answers 404 when no logo is set', async () => {
		await setBrandingTo({});
		const { GET } = await import('../../src/routes/favicon.ico/+server');

		await expect(GET(fakeRequestEvent({ params: {} }) as never)).rejects.toMatchObject({
			status: 404
		});
	});

	it('sends the request to the operator’s logo, for an hour, not for good', async () => {
		const { getStorage, newStorageKey } = await modules();
		const key = newStorageKey();
		await getStorage().put(key, PNG);
		await setBrandingTo({ logoStorageKey: key, logoContentType: 'image/png' });
		const { GET } = await import('../../src/routes/favicon.ico/+server');

		const response = (await GET(fakeRequestEvent({ params: {} }) as never)) as Response;

		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/api/branding/logo');
		expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
	});
});

describe('branding settings load', () => {
	async function load() {
		const { load } = await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
		return (await (load as () => Promise<unknown>)()) as {
			issues: { field: string; message: string }[];
			securityExpires: Date | null;
		};
	}

	it('warns about a stored theme that breaks a rule written after it was saved', async () => {
		// setBranding stores what the schema takes; the theme's own rules are the
		// action's, so this is the state an older deployment can be in.
		await setBrandingTo({ inkColor: '#707070' });

		const data = await load();

		expect(data.issues.map((issue) => issue.field)).toEqual(['inkColor']);
		expect(data.issues[0]!.message).toBeTruthy();
	});

	it('gives the security.txt expiry as a year after the last save', async () => {
		await setBrandingTo({});
		const { db, branding } = await modules();
		const { savedAt } = await branding.getBranding(db);

		const expires = (await load()).securityExpires!;
		const expected = new Date(savedAt!);
		expected.setUTCFullYear(expected.getUTCFullYear() + 1);

		expect(expires.toISOString()).toBe(expected.toISOString());
	});
});

describe('branding action: fonts and dark logo', () => {
	/**
	 * The version a page loaded now would send: the row's `updated_at`, or
	 * empty before the first save.
	 */
	async function currentVersion(): Promise<string> {
		const { db, schema } = await modules();
		const [row] = await db
			.select({ updatedAt: schema.setting.updatedAt })
			.from(schema.setting)
			.where(eq(schema.setting.key, 'branding'));
		return row?.updatedAt.toISOString() ?? '';
	}

	/**
	 * `null` leaves a field out of the submission altogether; an array posts
	 * the field once per value. The version is the current one unless given.
	 */
	async function submit(fields: Record<string, string | File | File[] | null>) {
		const { actions } =
			await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
		const form = new FormData();
		form.set('version', await currentVersion());
		form.set('organizationName', 'Acme');
		form.set('primaryColor', '#1c6b80');
		form.set('surfaceColor', '#ffffff');
		form.set('inkColor', '#14181f');
		for (const [name, value] of Object.entries(fields)) {
			form.delete(name);
			if (Array.isArray(value)) for (const item of value) form.append(name, item);
			else if (value !== null) form.set(name, value);
		}

		const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		// The action reads only `request`, `locals` and the client address.
		return (actions.save as (event: unknown) => Promise<unknown>)({ ...event, request });
	}

	async function removeLogo(variant: string, version?: string | null) {
		const { actions } =
			await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
		const form = new FormData();
		form.set('variant', variant);
		if (version !== null) form.set('version', version ?? (await currentVersion()));
		const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		return (actions.removeLogo as (event: unknown) => Promise<unknown>)({ ...event, request });
	}

	async function removeFont(face: string, version?: string | null) {
		const { actions } =
			await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
		const form = new FormData();
		form.set('face', face);
		if (version !== null) form.set('version', version ?? (await currentVersion()));
		const event = fakeRequestEvent({ params: {}, locals: { staff: { id: staffId } } as never });
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		return (actions.removeFont as (event: unknown) => Promise<unknown>)({ ...event, request });
	}

	async function lastBrandingEvent() {
		const { db, schema } = await modules();
		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'settings.branding.updated'),
					eq(schema.auditEvent.actorId, staffId)
				)
			)
			.orderBy(desc(schema.auditEvent.seq))
			.limit(1);
		return event;
	}

	const file = (bytes: Uint8Array, name = 'face.woff2', type = 'font/woff2') =>
		new File([bytes as BlobPart], name, { type });
	/** The keys `put` was asked to store while `run` ran: what a refused request must not leave behind. */
	async function keysWritten(run: () => Promise<unknown>): Promise<string[]> {
		const { getStorage } = await modules();
		const spy = vi.spyOn(getStorage(), 'put');
		try {
			await run();
			return spy.mock.calls.map(([key]) => key);
		} finally {
			spy.mockRestore();
		}
	}

	const faceKeys = async () => {
		const { db, branding } = await modules();
		const { fontFaceKey } = await import('../../src/lib/font-faces');
		return (await branding.getBranding(db)).fontFaces.map(fontFaceKey);
	};

	it('reads an upload by its bytes, not its name or declared type, and stores it as WOFF2', async () => {
		await setBrandingTo({});
		const result = await submit({
			fontFiles: file(SERIF_400_TTF, 'lying.woff2', 'font/woff2')
		});
		const { db, branding } = await modules();
		const [face] = (await branding.getBranding(db)).fontFaces;

		expect(result).toEqual({ saved: true });
		expect(face).toMatchObject({
			contentType: 'font/woff2',
			weight: { min: 400, max: 400 },
			style: 'normal',
			fileName: 'lying.woff2'
		});
		expect(face!.sha256).toMatch(/^[0-9a-f]{64}$/);
		const { getStorage } = await modules();
		const stored = await new Response(await getStorage().stream(face!.storageKey)).arrayBuffer();
		expect(new TextDecoder().decode(new Uint8Array(stored).subarray(0, 4))).toBe('wOF2');
		expect(stored.byteLength).toBeLessThan(SERIF_400_TTF.length);
	});

	it('maps every file of one upload by the weight and style it reads from it', async () => {
		await setBrandingTo({});
		const result = await submit({
			fontFiles: [
				file(SANS_VARIABLE, 'Sans[wght].woff2'),
				file(SANS_VARIABLE_ITALIC, 'Sans-Italic[wght].woff2'),
				file(SERIF_700_WOFF, 'Serif-Bold.woff', 'font/woff')
			]
		});

		// The bold sits inside the variable range, but in its own style only.
		expect(result).toMatchObject({ status: 400, data: { message: 'font-duplicate' } });

		expect(
			await submit({
				fontFiles: [
					file(SANS_VARIABLE, 'Sans[wght].woff2'),
					file(SANS_VARIABLE_ITALIC, 'Sans-Italic[wght].woff2')
				]
			})
		).toEqual({ saved: true });
		expect(await faceKeys()).toEqual(['200-800', '200-800-italic']);
	});

	it('adds uploaded files to the uploaded faces already stored', async () => {
		await setBrandingTo({});
		await submit({ fontFiles: file(SERIF_400, 'Serif-Regular.woff2') });
		await submit({ fontFiles: file(SERIF_700, 'Serif-Bold.woff2') });

		expect(await faceKeys()).toEqual(['400', '700']);
	});

	it('keeps stored fonts and the dark logo when a submission touches neither', async () => {
		const face = await storedFace(SERIF_400, [400, 400]);
		await setBrandingTo({
			fontFaces: [face],
			darkLogoStorageKey: 'aa/bb/aabbccdd-0000-0000-0000-000000000000',
			darkLogoContentType: 'image/png'
		});

		await submit({});
		const { db, branding } = await modules();
		const saved = await branding.getBranding(db);

		expect(saved.fontFaces[0]?.storageKey).toBe(face.storageKey);
		expect(saved.darkLogoStorageKey).toBe('aa/bb/aabbccdd-0000-0000-0000-000000000000');
	});

	it('refuses a file that is not a font, one too large as uploaded or as served, and one whose weight cannot be read, naming the file', async () => {
		await setBrandingTo({});

		expect(await submit({ fontFiles: file(PNG, 'logo.woff2') })).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-not-font', file: 'logo.woff2' }
		});

		// Past the limit as served: a WOFF2 is served as it is.
		const big = new Uint8Array(1_048_577);
		big.set(SERIF_400);
		expect(await submit({ fontFiles: file(big, 'big.woff2') })).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-file-too-large', file: 'big.woff2' }
		});
		// Past the limit as uploaded, before a byte of it is read.
		const huge = new Uint8Array(4 * 1_048_576 + 1);
		huge.set(SERIF_400_TTF);
		expect(await submit({ fontFiles: file(huge, 'huge.ttf') })).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-file-too-large', file: 'huge.ttf' }
		});

		expect(await submit({ fontFiles: file(NO_TABLES, 'empty.ttf') })).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-unreadable', file: 'empty.ttf' }
		});
	});

	it('refuses files that are together past what one request may carry, unread', async () => {
		// Eight files of 4 MB pass the limit for each and not the one for all.
		const files = Array.from(
			{ length: 8 },
			(_, index) => new File([new Uint8Array(4_000_000)], `face-${index}.ttf`)
		);
		expect(await submit({ fontFiles: files })).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-total-too-large' }
		});
	});

	it('refuses two files of one weight and style, naming both, and stores neither', async () => {
		await setBrandingTo({});
		let result: unknown;
		const written = await keysWritten(async () => {
			result = await submit({
				fontFiles: [file(SERIF_400, 'a.woff2'), file(SERIF_400_TTF, 'b.ttf')]
			});
		});

		expect(result).toMatchObject({
			status: 400,
			data: { field: 'fontFiles', message: 'font-duplicate', file: 'b.ttf', other: 'a.woff2' }
		});
		expect(written).toEqual([]);

		// Against a stored face too.
		await submit({ fontFiles: file(SERIF_400, 'a.woff2') });
		expect(await submit({ fontFiles: file(SANS_VARIABLE, 'sans.woff2') })).toMatchObject({
			data: { message: 'font-duplicate', file: 'sans.woff2', other: 'a.woff2' }
		});
	});

	it('requires an upright face covering 400, and stores nothing', async () => {
		await setBrandingTo({});
		let result: { status: number; data: unknown } | undefined;
		const written = await keysWritten(async () => {
			result = (await submit({
				fontFiles: [file(SERIF_700), file(SANS_VARIABLE_ITALIC)]
			})) as typeof result;
		});
		const { db, branding } = await modules();

		expect(result!.status).toBe(400);
		expect(result!.data).toMatchObject({ field: 'fontFiles', message: 'font-regular' });
		expect((await branding.getBranding(db)).fontFaces).toEqual([]);
		// Every file is read before any is stored, so a refusal wrote nothing.
		expect(written).toEqual([]);
	});

	it('discards every object a refused request wrote, whichever refusal it was', async () => {
		await setBrandingTo({});
		const logo = new File([PNG as BlobPart], 'dark.png', { type: 'image/png' });
		let result: { status: number; data: unknown } | undefined;
		// A valid font and logo are stored, then the theme is refused for its ink.
		const written = await keysWritten(async () => {
			result = (await submit({
				fontFiles: file(SERIF_400),
				logoDark: logo,
				inkColor: '#cccccc'
			})) as typeof result;
		});
		const { db, branding } = await modules();

		expect(result!.status).toBe(400);
		expect(result!.data).toMatchObject({ field: 'inkColor' });
		expect(written).toHaveLength(2);
		for (const key of written) expect(await storedExists(key)).toBe(false);
		const saved = await branding.getBranding(db);
		expect(saved.fontFaces).toEqual([]);
		expect(saved.darkLogoStorageKey).toBeNull();
	});

	it('refuses a theme no text colour can sit on, naming every fault', async () => {
		await setBrandingTo({});
		const result = (await submit({
			actionColor: '#808080',
			inkColor: '#707070'
		})) as {
			status: number;
			data: { field: string; message: string; issues: { field: string }[] };
		};

		expect(result.status).toBe(400);
		expect(result.data.issues.map((issue) => issue.field)).toEqual(['inkColor', 'actionColor']);
		expect(result.data).toMatchObject({ field: 'inkColor' });
		expect(result.data.message).toBeTruthy();
	});

	it('keeps every theme field when a submission omits them, and stamps savedAt', async () => {
		const theme = {
			actionColor: '#e89500',
			inkColor: '#00162e',
			cornerStyle: 'crisp',
			bodyWeight: 'light',
			securityContactEmail: 'security@acme.example',
			vulnerabilityPolicyUrl: 'https://acme.example/policy',
			statusPageUrl: 'https://status.acme.example'
		} as const;
		await setBrandingTo(theme);
		const { db, branding } = await modules();

		// Saved twice, from a form that posts none of the theme fields: the carried
		// value is the stored one, not the schema default.
		await submit({ inkColor: '#00162e' });
		const first = await branding.getBranding(db);
		await submit({ inkColor: '#00162e' });
		const second = await branding.getBranding(db);

		expect(first).toMatchObject(theme);
		expect(second).toMatchObject(theme);
		expect(second.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		expect(new Date(second.savedAt!).getTime()).toBeGreaterThanOrEqual(
			new Date(first.savedAt!).getTime()
		);
	});

	it('reads a posted theme field, and "same as accent" clears the action colour', async () => {
		await setBrandingTo({ actionColor: '#e89500', inkColor: '#00162e' });
		const { db, branding } = await modules();

		await submit({ inkColor: '#00162e', cornerStyle: 'crisp', actionSameAsAccent: 'on' });
		const saved = await branding.getBranding(db);

		expect(saved.actionColor).toBeNull();
		expect(saved.cornerStyle).toBe('crisp');
	});

	it('replaces the light logo only after the save, and keeps the old one when the save is refused', async () => {
		const { getStorage, newStorageKey } = await modules();
		const oldKey = newStorageKey();
		await getStorage().put(oldKey, PNG);
		await setBrandingTo({ logoStorageKey: oldKey, logoContentType: 'image/png' });
		const { db, branding } = await modules();
		const logo = () => new File([PNG as BlobPart], 'logo.png', { type: 'image/png' });

		// Refused: the setting still points at the old logo, which must still exist.
		let written: string[] = [];
		written = await keysWritten(() => submit({ logo: logo(), inkColor: '#cccccc' }));
		expect((await branding.getBranding(db)).logoStorageKey).toBe(oldKey);
		expect(await storedExists(oldKey)).toBe(true);
		expect(written).toHaveLength(1);
		expect(await storedExists(written[0]!)).toBe(false);

		// Accepted: the new object is stored and the replaced one is gone.
		const result = await submit({ logo: logo() });
		const saved = await branding.getBranding(db);
		expect(result).toEqual({ saved: true });
		expect(saved.logoStorageKey).not.toBe(oldKey);
		expect(await storedExists(saved.logoStorageKey!)).toBe(true);
		expect(await storedExists(oldKey)).toBe(false);
	});

	it('removes one face on its own, deletes its file, and records it', async () => {
		await setBrandingTo({ contactEmail: 'kept@acme.example' });
		await submit({ fontFiles: [file(SERIF_400), file(SERIF_700)] });
		const { db, branding } = await modules();
		const bold = (await branding.getBranding(db)).fontFaces[1]!;

		const answer = (await removeFont('700')) as { removedFace: string; updatedAt: Date };

		expect(answer.removedFace).toBe('700');
		expect(answer.updatedAt).toBeInstanceOf(Date);
		expect(await faceKeys()).toEqual(['400']);
		expect(await storedExists(bold.storageKey)).toBe(false);
		expect((await branding.getBranding(db)).contactEmail).toBe('kept@acme.example');
		const meta = (await lastBrandingEvent())!.meta as { changed: string[] };
		expect(meta.changed).toEqual(['fontFaces']);
	});

	it('removes every face at once, and records nothing for a face already gone', async () => {
		await setBrandingTo({});
		await submit({ fontFiles: [file(SERIF_400), file(SERIF_700)] });
		const { db, branding } = await modules();
		const keys = (await branding.getBranding(db)).fontFaces.map((face) => face.storageKey);

		await removeFont('all');

		expect(await faceKeys()).toEqual([]);
		for (const key of keys) expect(await storedExists(key)).toBe(false);

		const before = (await lastBrandingEvent())!.seq;
		expect(await removeFont('700')).toEqual({ removedFace: '700' });
		expect((await lastBrandingEvent())!.seq).toBe(before);
	});

	it('refuses removing the regular face while others remain, and deletes nothing', async () => {
		await setBrandingTo({});
		await submit({ fontFiles: [file(SERIF_400), file(SERIF_700)] });
		const { db, branding } = await modules();
		const before = await branding.getBranding(db);

		expect(await removeFont('400')).toMatchObject({
			status: 400,
			data: { field: 'fontFaces', message: 'font-regular' }
		});
		expect(await storedExists(before.fontFaces[0]!.storageKey)).toBe(true);
		expect(await faceKeys()).toEqual(['400', '700']);
	});

	it('refuses a face removal from a stale page, and one without a version', async () => {
		await setBrandingTo({});
		await submit({ fontFiles: [file(SERIF_400), file(SERIF_700)] });
		const loaded = await currentVersion();
		await submit({ contactEmail: 'other@acme.example' });

		expect(await removeFont('700', loaded)).toMatchObject({ status: 409 });
		expect(await removeFont('700', null)).toMatchObject({ status: 409 });
		expect(await faceKeys()).toEqual(['400', '700']);
	});

	it('stores, replaces and removes the dark logo', async () => {
		await setBrandingTo({});
		const logo = new File([PNG as BlobPart], 'dark.png', { type: 'image/png' });
		await submit({ logoDark: logo });
		const { db, branding } = await modules();
		const first = await branding.getBranding(db);
		expect(first.darkLogoContentType).toBe('image/png');
		const oldKey = first.darkLogoStorageKey!;
		expect(await storedExists(oldKey)).toBe(true);

		expect(await removeLogo('logoDark')).toMatchObject({ removed: 'logoDark' });
		const second = await branding.getBranding(db);

		expect(second.darkLogoStorageKey).toBeNull();
		expect(second.darkLogoContentType).toBeNull();
		expect(await storedExists(oldKey)).toBe(false);
	});

	it('removes the logo on its own, keeps the rest, and records which fields it cleared', async () => {
		await setBrandingTo({ contactEmail: 'kept@acme.example' });
		await submit({ logo: new File([PNG as BlobPart], 'logo.png', { type: 'image/png' }) });
		const { db, branding } = await modules();
		const oldKey = (await branding.getBranding(db)).logoStorageKey!;

		// With the stamps the write moved, which the page shows without reloading.
		const answer = (await removeLogo('logo')) as { removed: string; updatedAt: Date };
		expect(answer.removed).toBe('logo');
		expect(answer.updatedAt).toBeInstanceOf(Date);

		const after = await branding.getBranding(db);
		expect(after).toMatchObject({
			logoStorageKey: null,
			logoContentType: null,
			contactEmail: 'kept@acme.example'
		});
		expect(await storedExists(oldKey)).toBe(false);
		const meta = (await lastBrandingEvent())!.meta as { changed: string[]; logoReplaced: boolean };
		expect([...meta.changed].sort()).toEqual(['logoContentType', 'logoStorageKey']);
		expect(meta.logoReplaced).toBe(true);
	});

	it('does not renew security.txt: only a save of the page does', async () => {
		await setBrandingTo({});
		await submit({ logo: new File([PNG as BlobPart], 'logo.png', { type: 'image/png' }) });
		const { db, branding } = await modules();
		const savedAt = (await branding.getBranding(db)).savedAt;

		await removeLogo('logo');

		expect((await branding.getBranding(db)).savedAt).toBe(savedAt);
	});

	it('refuses a save or a removal from a page loaded before another write, changing nothing', async () => {
		await setBrandingTo({});
		await submit({ logo: new File([PNG as BlobPart], 'logo.png', { type: 'image/png' }) });
		const { db, branding, schema } = await modules();
		const [row] = await db
			.select({ updatedAt: schema.setting.updatedAt })
			.from(schema.setting)
			.where(eq(schema.setting.key, 'branding'));
		const loaded = row!.updatedAt.toISOString();
		const logoKey = (await branding.getBranding(db)).logoStorageKey!;

		// Another tab saves in between.
		await submit({ contactEmail: 'other@acme.example' });

		expect(await removeLogo('logo', loaded)).toMatchObject({
			status: 409,
			data: { message: 'stale' }
		});
		expect((await branding.getBranding(db)).logoStorageKey).toBe(logoKey);
		expect(await storedExists(logoKey)).toBe(true);

		expect(await submit({ contactEmail: 'stale@acme.example', version: loaded })).toMatchObject({
			status: 409,
			data: { message: 'stale' }
		});
		expect((await branding.getBranding(db)).contactEmail).toBe('other@acme.example');
		// "No row yet" from a page loaded before the first save is stale too.
		expect(await submit({ version: '' })).toMatchObject({ status: 409 });
	});

	it('refuses a submission without a version, or with one that is not a date, as stale', async () => {
		await setBrandingTo({ contactEmail: 'kept@acme.example' });
		await submit({ logo: new File([PNG as BlobPart], 'logo.png', { type: 'image/png' }) });
		const { db, branding } = await modules();
		const before = await branding.getBranding(db);

		for (const version of [null, 'not a date']) {
			expect(await submit({ contactEmail: 'script@acme.example', version })).toMatchObject({
				status: 409,
				data: { message: 'stale' }
			});
			expect(await removeLogo('logo', version)).toMatchObject({ status: 409 });
		}
		expect(await branding.getBranding(db)).toMatchObject({
			contactEmail: 'kept@acme.example',
			logoStorageKey: before.logoStorageKey
		});
	});

	it('accepts a save at the version it was loaded with, and the next one at the new version', async () => {
		await setBrandingTo({});
		const { db, schema } = await modules();
		const version = async () =>
			(
				await db
					.select({ updatedAt: schema.setting.updatedAt })
					.from(schema.setting)
					.where(eq(schema.setting.key, 'branding'))
			)[0]!.updatedAt.toISOString();

		expect(await submit({ version: await version() })).toEqual({ saved: true });
		expect(await submit({ version: await version() })).toEqual({ saved: true });
	});

	it('records nothing when the logo is already gone', async () => {
		await setBrandingTo({});
		const before = (await lastBrandingEvent())?.seq ?? null;

		expect(await removeLogo('logo')).toEqual({ removed: 'logo' });
		expect((await lastBrandingEvent())?.seq ?? null).toEqual(before);
	});

	it('refuses a variant that is not a logo', async () => {
		expect(await removeLogo('font400')).toMatchObject({ status: 400 });
	});

	it('keeps the stored name and colours when a submission omits them', async () => {
		await setBrandingTo({
			organizationName: 'Kept GmbH',
			primaryColor: '#7a1c80',
			surfaceColor: '#fafaf5',
			inkColor: '#00162e'
		});

		const result = await submit({
			organizationName: null,
			primaryColor: null,
			surfaceColor: null,
			inkColor: null
		});
		const { db, branding } = await modules();

		expect(result).toEqual({ saved: true });
		expect(await branding.getBranding(db)).toMatchObject({
			organizationName: 'Kept GmbH',
			primaryColor: '#7a1c80',
			surfaceColor: '#fafaf5',
			inkColor: '#00162e'
		});
	});

	it('discards the faces already stored when storage fails part-way through the files', async () => {
		await setBrandingTo({});
		const { getStorage } = await modules();
		const storage = getStorage();
		const put = storage.put.bind(storage);
		const keys: string[] = [];
		const spy = vi.spyOn(storage, 'put').mockImplementation(async (key, data) => {
			keys.push(key);
			if (keys.length === 2) throw new Error('storage unavailable');
			return put(key, data);
		});

		try {
			await expect(submit({ fontFiles: [file(SERIF_400), file(SERIF_700)] })).rejects.toThrow(
				'storage unavailable'
			);
		} finally {
			spy.mockRestore();
		}

		expect(keys).toHaveLength(2);
		expect(await storedExists(keys[0]!)).toBe(false);
	});

	it('saves even when deleting a replaced object fails', async () => {
		await setBrandingTo({});
		const png = () => new File([PNG as BlobPart], 'logo.png', { type: 'image/png' });
		await submit({ logo: png() });
		const { db, branding, getStorage } = await modules();
		const oldLogo = (await branding.getBranding(db)).logoStorageKey!;

		const spy = vi
			.spyOn(getStorage(), 'delete')
			.mockRejectedValue(new Error('storage unavailable'));
		let result: unknown;
		let deleted: string[] = [];
		try {
			result = await submit({ logo: png() });
			deleted = spy.mock.calls.map(([key]) => key);
		} finally {
			spy.mockRestore();
		}

		expect(result).toEqual({ saved: true });
		expect(deleted).toEqual([oldLogo]);
		expect((await branding.getBranding(db)).logoStorageKey).not.toBe(oldLogo);
	});

	it('saves the home title and lead per locale, and an emptied field falls back', async () => {
		await setBrandingTo({ homeTitle: { en: 'Old title' }, homeLead: { de: 'Alter Absatz' } });
		const { db, branding, schema } = await modules();

		expect(
			await submit({
				'homeTitle.de': '  Sicherheit bei Acme  ',
				'homeTitle.en': '',
				'homeLead.de': 'Alles für Ihre Prüfung.'
			})
		).toEqual({ saved: true });

		let saved = await branding.getBranding(db);
		expect(saved.homeTitle).toEqual({ de: 'Sicherheit bei Acme' });
		expect(saved.homeLead).toEqual({ de: 'Alles für Ihre Prüfung.' });

		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'settings.branding.updated'),
					eq(schema.auditEvent.actorId, staffId)
				)
			)
			.orderBy(desc(schema.auditEvent.seq))
			.limit(1);
		const meta = event!.meta as { changed: string[] };
		expect([...meta.changed].sort()).toEqual(['homeLead', 'homeTitle']);
		expect(JSON.stringify(meta)).not.toContain('Acme');

		expect(await submit({})).toEqual({ saved: true });
		saved = await branding.getBranding(db);
		expect(saved.homeTitle).toEqual({ de: 'Sicherheit bei Acme' });
		expect(saved.homeLead).toEqual({ de: 'Alles für Ihre Prüfung.' });
	});

	it('refuses a home title past its limit and saves nothing', async () => {
		await setBrandingTo({});
		const { db, branding } = await modules();

		const result = await submit({ 'homeTitle.en': 'x'.repeat(121) });

		expect(result).toMatchObject({ status: 400, data: { field: 'homeTitle' } });
		expect((await branding.getBranding(db)).homeTitle).toEqual({});
	});

	it('records the changed field names and whether the logo moved, never the values', async () => {
		await setBrandingTo({ contactEmail: 'old@acme.example' });
		const { db, schema } = await modules();
		const logo = new File([PNG as BlobPart], 'logo.png', { type: 'image/png' });

		await submit({ contactEmail: 'new@acme.example', primaryColor: '#7a1c80', logo });

		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'settings.branding.updated'),
					eq(schema.auditEvent.actorId, staffId)
				)
			)
			.orderBy(desc(schema.auditEvent.seq))
			.limit(1);

		expect(event).toMatchObject({
			actorType: 'staff',
			subjectType: 'setting',
			subjectId: 'branding'
		});
		const meta = event!.meta as { changed: string[]; logoReplaced: boolean };
		expect(Object.keys(meta).sort()).toEqual(['changed', 'logoReplaced']);
		expect(meta.logoReplaced).toBe(true);
		expect([...meta.changed].sort()).toEqual(
			['contactEmail', 'logoContentType', 'logoStorageKey', 'primaryColor'].sort()
		);
		expect(JSON.stringify(meta)).not.toContain('acme.example');
	});
});

describe('GET /api/branding/logo', () => {
	it('serves a stored SVG logo so that opening it directly cannot run script', async () => {
		const { getStorage, newStorageKey } = await modules();
		const key = newStorageKey();
		await getStorage().put(
			key,
			new TextEncoder().encode(
				'<svg xmlns="http://www.w3.org/2000/svg"><script>parent.x = 1</script></svg>'
			)
		);
		await setBrandingTo({ logoStorageKey: key, logoContentType: 'image/svg+xml' });
		const { GET } = await import('../../src/routes/api/branding/logo/+server');

		const response = (await GET(
			Object.assign(fakeRequestEvent({ params: {} }), { setHeaders: () => {} }) as never
		)) as Response;

		expect(response.status).toBe(200);
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		expect(response.headers.get('content-security-policy') ?? '').toMatch(
			/sandbox|script-src 'none'|default-src 'none'/
		);
	});
});

describe('branding in page data', () => {
	it('carries no storage key, only the logos’ and the faces’ versioned addresses', async () => {
		const keys = {
			logo: 'aa/aa/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			dark: 'bb/bb/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
			font: 'cc/cc/cccccccc-cccc-4ccc-8ccc-cccccccccccc'
		};
		await setBrandingTo({
			logoStorageKey: keys.logo,
			logoContentType: 'image/png',
			darkLogoStorageKey: keys.dark,
			darkLogoContentType: 'image/png',
			fontFaces: [
				{
					storageKey: keys.font,
					contentType: 'font/woff2',
					sha256: 'e'.repeat(64),
					weight: { min: 400, max: 400 },
					style: 'normal'
				}
			]
		});
		const root = await import('../../src/routes/+layout.server');
		const settings = await import('../../src/routes/(admin)/admin/settings/branding/+page.server');

		const pages = {
			root: await root.load(
				fakeRequestEvent({
					params: {},
					locals: { locale: 'en', pathLocale: 'en' },
					url: 'https://trust.example.com/en'
				}) as never
			),
			settings: await settings.load(fakeRequestEvent({ params: {} }) as never)
		};

		for (const [name, data] of Object.entries(pages)) {
			const serialised = JSON.stringify(data);
			for (const key of Object.values(keys)) {
				expect.soft(serialised.includes(key) ? key : null, name).toBeNull();
			}
			expect.soft(serialised, name).toMatch(/"logoUrl":"\/api\/branding\/logo\?v=[0-9a-f]{12}"/);
		}
		expect(JSON.stringify(pages.settings)).toContain(
			'"url":"/api/branding/font/400?v=eeeeeeeeeeee"'
		);
	});
});
