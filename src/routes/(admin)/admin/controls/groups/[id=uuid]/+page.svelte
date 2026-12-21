<script lang="ts">
	import CategoryEditor from '#lib/components/admin/CategoryEditor.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let count = $derived(data.category.held);
</script>

<CategoryEditor
	title={data.name}
	item={data.category}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	{form}
	testId="group"
	description
	meta={m.admin_control_group_held({ count })}
	history={data.history}
	historyHref={data.staff.role === 'admin'
		? `${localizePath('/admin/audit', data.locale)}?subjectType=control_group&subjectId=${data.category.id}`
		: null}
	deletable={count === 0}
	deleteSentence={m.admin_control_group_delete_sentence()}
	deleteConfirm={m.admin_control_group_delete_confirm({ name: data.name })}
	blockedSentence={m.admin_control_group_delete_blocked({ count })}
	refusedSentence={m.admin_control_group_delete_refused()}
/>
