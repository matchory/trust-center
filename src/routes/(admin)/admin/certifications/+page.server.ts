import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	certifications: await listCertificationsForAdmin(getDb())
});
