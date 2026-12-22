import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import {
	BRANDING_SETTING_KEY,
	parseBranding,
	setBranding,
	type Branding
} from '../../src/lib/server/content/branding';
import { readFontMetadata } from '../../src/lib/server/content/font-metadata';
import { setting } from '../../src/lib/server/db/schema';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import type { Db } from '../../src/lib/server/db';

export const FIXTURE_THEME = {
	organizationName: 'Nordwind Logistik',
	primaryColor: '#7a2e8c',
	actionColor: '#ffd23f',
	inkColor: '#1b1020',
	surfaceColor: '#fffdf8',
	cornerStyle: 'soft',
	bodyWeight: 'regular',
	securityContactEmail: 'security@nordwind.example',
	statusPageUrl: 'https://status.nordwind.example'
} as const;

const FIXTURE_DIR = new URL('../fixtures/theme/', import.meta.url);

/** Must name the directory the server under test reads. */
export function storage() {
	return createLocalStorage(process.env.STORAGE_DIR ?? './data/storage');
}

let applied: { previous: { value: unknown } | null; keys: string[] } | undefined;

export async function applyFixtureTheme(db: Db, opts: { darkLogo?: boolean } = {}): Promise<void> {
	if (applied) throw new Error('applyFixtureTheme was called twice without resetTheme');

	const [row] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
	const store = storage();
	const keys: string[] = [];
	// Recorded before the first write, so a failure part-way still cleans up.
	applied = { previous: row ? { value: row.value } : null, keys };

	const put = async (file: string) => {
		const key = newStorageKey();
		const bytes = new Uint8Array(await readFile(new URL(file, FIXTURE_DIR)));
		keys.push(key);
		const stored = await store.put(key, bytes);
		return { key, bytes, sha256: stored.sha256 };
	};

	const font400 = await put('fixture-serif-400.woff2');
	const font700 = await put('fixture-serif-700.woff2');
	const logo = await put('logo-light.svg');
	const darkLogo = opts.darkLogo === false ? null : await put('logo-dark.svg');

	const fontFace = (stored: typeof font400) => {
		const metadata = readFontMetadata(stored.bytes);
		if (!metadata) throw new Error('fixture font is not a font whose weight can be read');
		return { storageKey: stored.key, sha256: stored.sha256, ...metadata };
	};

	await setBranding(
		db,
		parseBranding({
			...FIXTURE_THEME,
			fontFaces: [fontFace(font400), fontFace(font700)],
			logoStorageKey: logo.key,
			logoContentType: 'image/svg+xml',
			darkLogoStorageKey: darkLogo?.key ?? null,
			darkLogoContentType: darkLogo ? 'image/svg+xml' : null
		})
	);
}

async function restoreBranding(db: Db, previous: { value: unknown } | null): Promise<void> {
	if (previous) {
		await db
			.update(setting)
			.set({ value: previous.value })
			.where(eq(setting.key, BRANDING_SETTING_KEY));
	} else {
		await db.delete(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
	}
}

export async function resetTheme(db: Db): Promise<void> {
	if (!applied) return;
	const { previous, keys } = applied;
	applied = undefined;

	await restoreBranding(db, previous);

	const store = storage();
	for (const key of keys) await store.delete(key);
}

export async function withBranding(
	db: Db,
	patch: Partial<Branding>,
	body: () => Promise<void>
): Promise<void> {
	const [row] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
	await setBranding(db, parseBranding({ ...parseBranding(row?.value), ...patch }));
	try {
		await body();
	} finally {
		await restoreBranding(db, row ?? null);
	}
}
