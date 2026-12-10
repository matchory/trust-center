import { getConfig } from '#lib/server/config/index.ts';
import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	createControlGroupOp,
	deleteControlGroupOp,
	updateControlGroupOp
} from '#lib/server/ops/content/control-groups.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ groups: await listControlGroups(getDb()) });

const names = (form: FormData) =>
	translationsFromForm(form, getConfig().locales, ['name', 'description']);

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs. The id
// arrives in a form field, one form per row, so the operation validates it.
export const actions: Actions = {
	create: formAction(createControlGroupOp, {
		read: (form) => ({
			slug: form.get('slug'),
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'slug'
	}),

	update: formAction(updateControlGroupOp, {
		read: (form) => ({
			id: form.get('id'),
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'id'
	}),

	// A second submit of the same form deletes nothing, records nothing, and
	// leaves the page as it is.
	remove: formAction(deleteControlGroupOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
