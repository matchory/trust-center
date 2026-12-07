import { type AdminActionFailure, duplicateFail } from '#lib/server/admin/actions.ts';
import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { recordEvent } from '#lib/server/audit/index.ts';
import {
	createCategory,
	deleteCategory,
	listCategories,
	setCategoryTranslation,
	updateCategory
} from '#lib/server/content/documents.ts';
import { saveTranslationsFromForm } from '#lib/server/content/translations.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

const recordId = z.string().uuid();

export const load: PageServerLoad = async () => ({ categories: await listCategories(getDb()) });

export const actions: Actions = {
	create: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = slugField.safeParse(form.get('slug'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'slug' });

		const db = getDb();
		let id: string;
		try {
			id = await createCategory(db, {
				slug: parsed.data,
				position: Number(form.get('position') ?? 0)
			});
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await saveTranslationsFromForm(
			form,
			(values, locale) => {
				const name = String(values.get(`name.${locale}`) ?? '').trim();
				return name ? { name } : null;
			},
			(locale, values) => setCategoryTranslation(db, id, locale, values)
		);

		await recordEvent(db, {
			action: 'document_category.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'document_category',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data }
		});

		return { saved: true };
	},

	update: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		// Validated rather than passed through: an id that is not a uuid reaches
		// Postgres as a cast error and 500s a page that should have said no.
		const parsedId = recordId.safeParse(form.get('id'));
		if (!parsedId.success) return fail<AdminActionFailure>(400, { field: 'id' });
		const id = parsedId.data;
		const db = getDb();

		// A row deleted in another tab: nothing to change, and nothing to record.
		if (!(await updateCategory(db, id, { position: Number(form.get('position') ?? 0) }))) {
			error(404, 'Not found');
		}

		await saveTranslationsFromForm(
			form,
			(values, locale) => {
				const name = String(values.get(`name.${locale}`) ?? '').trim();
				return name ? { name } : null;
			},
			(locale, values) => setCategoryTranslation(db, id, locale, values)
		);

		await recordEvent(db, {
			action: 'document_category.updated',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'document_category',
			subjectId: id,
			ip: clientIp(event) ?? undefined
		});

		return { saved: true };
	},

	remove: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsedId = recordId.safeParse(form.get('id'));
		if (!parsedId.success) return fail<AdminActionFailure>(400, { field: 'id' });
		const id = parsedId.data;
		const db = getDb();

		// Only a row that went is recorded: the log is append-only, and a second
		// submit of the same form deletes nothing.
		if (!(await deleteCategory(db, id))) return { saved: true };

		await recordEvent(db, {
			action: 'document_category.deleted',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'document_category',
			subjectId: id,
			ip: clientIp(event) ?? undefined
		});

		return { saved: true };
	}
};
