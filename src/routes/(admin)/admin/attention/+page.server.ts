import { getConfig } from '#lib/server/config/index.ts';
import { expiringItemPath, listExpiringContent } from '#lib/server/content/expiry.ts';
import { dueReviewPath, listDueReviews } from '#lib/server/content/reviews.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listUndelivered, resendMail } from '#lib/server/mail/undelivered.ts';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const { locales, defaultLocale } = getConfig();
	const db = getDb();
	const [items, reviews, mail] = await Promise.all([
		listExpiringContent(db, { locales, defaultLocale }),
		listDueReviews(db, { defaultLocale }),
		listUndelivered(db)
	]);
	return {
		items: items.map((item) => ({ ...item, id: item.subjectId, path: expiringItemPath(item) })),
		reviews: reviews.map((item) => ({ ...item, id: item.subjectId, path: dueReviewPath(item) })),
		mail
	};
};

export const actions: Actions = {
	resend: async (event) => {
		const id = z.uuid().safeParse((await readForm(event.request)).get('id'));
		if (!id.success) error(404, 'Not found');
		const resent = await resendMail(getDb(), id.data, {
			staffId: event.locals.staff!.id,
			ip: clientIp(event) ?? undefined
		});
		if (!resent) error(404, 'Not found');
		return { resent: true };
	}
};
