<script lang="ts">
	import CategoryEditor from '#lib/components/admin/CategoryEditor.svelte';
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
	testId="category"
	keepLocale={data.defaultLocale}
	meta={m.admin_document_category_held({ count })}
	history={data.history}
	subjectType="document_category"
	deletable={count === 0}
	deleteSentence={m.admin_document_category_delete_sentence()}
	deleteConfirm={m.admin_document_category_delete_confirm({ name: data.name })}
	blockedSentence={m.admin_document_category_delete_blocked({ count })}
	refusedSentence={m.admin_document_category_delete_refused()}
/>
