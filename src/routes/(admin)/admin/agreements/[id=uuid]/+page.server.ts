import { error } from '@sveltejs/kit';
import { saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import {
	createVersion,
	getTemplate,
	setTemplateTranslation,
	templateSchema,
	updateTemplate
} from '#lib/server/nda/templates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const template = await getTemplate(getDb(), params.id, getConfig().locales);
	if (!template) error(404, 'Agreement not found');
	return {
		template,
		breadcrumb: template.names[locals.locale] ?? template.slug,
		locales: getConfig().locales
	};
};

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'nda_template',
		schema: templateSchema,
		read: (form) => ({ slug: form.get('slug') }),
		update: (db, id, data) => updateTemplate(db, id, data),
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		type: 'nda_template',
		required: ['name'],
		optional: ['description'],
		set: (db, id, locale, values) =>
			setTemplateTranslation(db, id, locale, {
				name: values.name!,
				description: values.description ?? null
			})
	}),

	createVersion: async (event) => {
		const db = getDb();
		const { versionId, version } = await createVersion(db, event.params.id);

		await recordEvent(db, {
			action: 'nda_template_version.created',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'nda_template_version',
			subjectId: versionId,
			ip: clientIp(event) ?? undefined,
			meta: { version }
		});

		return { saved: true };
	}
};
