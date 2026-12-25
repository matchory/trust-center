import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { THUMBNAIL_TYPE } from '#lib/server/content/thumbnail.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { documentFile } from '#lib/server/db/schema/index.ts';
import { STORED_BYTES_CSP } from '#lib/server/http/stored-bytes.ts';
import { getStorage, StorageObjectNotFound } from '#lib/server/storage/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const [file] = await getDb()
		.select({ thumbnailKey: documentFile.thumbnailKey })
		.from(documentFile)
		.where(and(eq(documentFile.id, params.fileId), eq(documentFile.documentId, params.id)));
	if (!file?.thumbnailKey) error(404, 'Not found');

	let body: ReadableStream<Uint8Array>;
	try {
		body = await getStorage().stream(file.thumbnailKey);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}
	return new Response(body, {
		headers: {
			'content-type': THUMBNAIL_TYPE,
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
};
