import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { parseAgreementBody } from '../../markdown/subset';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { ndaAcceptance } from '../db/schema';
import { embedFaces } from '../pdf/fonts';
import { layoutAgreement } from '../pdf/layout';
import { newStorageKey } from '../storage';
import type { Db } from '../db';
import type { StorageAdapter } from '../storage';

export interface RecordInput {
	fontDir: string;
	title: string;
	version: number;
	bodyMd: string;
	typedName: string;
	email: string;
	company: string;
	acceptedAt: Date;
	ip: string | null;
	sha256: string;
	locale: string;
}

export async function renderRecord(input: RecordInput): Promise<Uint8Array> {
	const locale = assertIsLocale(input.locale);
	const pdf = await PDFDocument.create();
	const faces = await embedFaces(pdf, input.fontDir);

	layoutAgreement(pdf, parseAgreementBody(input.bodyMd), faces, {
		title: m.record_title({ name: input.title }, { locale }),
		lead: m.record_intro({ version: input.version }, { locale }),
		closing: {
			heading: m.record_acceptance_heading({}, { locale }),
			fields: [
				{ label: m.record_field_name({}, { locale }), value: input.typedName },
				{ label: m.record_field_email({}, { locale }), value: input.email },
				{ label: m.record_field_company({}, { locale }), value: input.company },
				{
					label: m.record_field_accepted_at({}, { locale }),
					value: `${input.acceptedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`
				},
				{
					label: m.record_field_ip({}, { locale }),
					value: input.ip ?? m.record_field_unknown({}, { locale })
				},
				{ label: m.record_field_hash({}, { locale }), value: input.sha256 }
			]
		}
	});

	pdf.setTitle(m.record_title({ name: input.title }, { locale }));
	return pdf.save();
}

/** Put first: a failure then orphans an object instead of leaving a row that names a missing one. */
export async function storeRecord(
	db: Db,
	storage: StorageAdapter,
	acceptanceId: string,
	bytes: Uint8Array
): Promise<string> {
	const key = newStorageKey();
	await storage.put(key, bytes);

	await db
		.update(ndaAcceptance)
		.set({ recordPdfKey: key })
		.where(eq(ndaAcceptance.id, acceptanceId));

	return key;
}
