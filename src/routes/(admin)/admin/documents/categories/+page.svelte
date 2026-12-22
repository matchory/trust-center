<script lang="ts">
	import CategoryList from '#lib/components/admin/CategoryList.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CategoryList
	title={m.admin_categories()}
	path="/admin/documents/categories"
	rows={data.categories}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	creating={data.creating}
	{form}
	testId="category"
	createTitle={m.admin_document_category_new()}
	placeholder={m.admin_placeholder_document_category_name()}
	held={(count) => m.admin_document_category_held({ count })}
	unnamed={m.admin_category_unnamed()}
	empty={{
		testId: 'categories-empty',
		title: m.admin_document_categories_empty_title(),
		message: m.admin_document_categories_empty_message(),
		action: m.admin_document_category_new()
	}}
/>
