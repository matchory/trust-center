import { error } from '@sveltejs/kit';
import { getBranding } from '$lib/server/content/branding';
import { getDb } from '$lib/server/db/instance';
import { getStorage, StorageObjectNotFound } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const WEIGHTS = ['300', '400', '500', '600', '700'] as const;

/**
 * Operator typefaces go through the storage port like every other stored
 * object (spec §6.5). The stylesheet's URL carries the file's hash, so a
 * replaced font is a new URL and this response can be cached for good.
 */
export const GET: RequestHandler = async ({ params }) => {
	const weight = WEIGHTS.find((candidate) => candidate === params.weight);
	if (!weight) error(404, 'Not found');

	const font = (await getBranding(getDb())).fonts[weight];
	if (!font) error(404, 'Not found');

	let body: ReadableStream<Uint8Array>;
	try {
		body = await getStorage().stream(font.storageKey);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}

	return new Response(body, {
		headers: {
			'content-type': font.contentType,
			'cache-control': 'public, max-age=31536000, immutable',
			'x-content-type-options': 'nosniff'
		}
	});
};
