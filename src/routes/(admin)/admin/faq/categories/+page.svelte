<script lang="ts">
	import CategoryList from '#lib/components/admin/CategoryList.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<CategoryList
	title={m.admin_categories()}
	path="/admin/faq/categories"
	rows={data.categories}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	creating={data.creating}
	{form}
	testId="category"
	createTitle={m.admin_answer_category_new()}
	placeholder={m.admin_placeholder_answer_category_name()}
	held={(count) => m.admin_answer_category_held({ count })}
	unnamed={m.admin_faq_category_unnamed()}
	empty={{
		testId: 'faq-categories-empty',
		title: m.admin_faq_categories_empty_title(),
		message: m.admin_faq_categories_empty_message(),
		action: m.admin_answer_category_new()
	}}
/>
