<script lang="ts">
	import { enhance } from '$app/forms';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { ANSWER_TIERS } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new()} />

<form
	method="POST"
	use:enhance={guardSubmit}
	class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
>
	<Field
		label={m.admin_question()}
		hint={m.admin_create_locale_hint({ language: endonym(data.formLocale) })}
		error={form?.field === 'question'
			? m.admin_error_required()
			: form?.field === 'slug'
				? form.message === 'duplicate'
					? m.admin_error_slug_taken()
					: m.admin_error_slug_from_name()
				: null}
	>
		<Input
			data-testid="answer-question"
			name="question.{data.formLocale}"
			value={data.question}
			required
		/>
	</Field>

	<Field
		label={m.admin_answer()}
		error={form?.field === 'answer' ? m.admin_error_required() : null}
	>
		<Textarea data-testid="answer-answer" name="answer.{data.formLocale}" required />
	</Field>

	<!-- The one way this field fails: the category was deleted after the page
	     loaded, and the operation names the field (`foreignKeyFields`). -->
	<Field
		label={m.admin_category()}
		error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
	>
		<Select data-testid="answer-category" name="categoryId" required>
			{#each data.categories as category (category.id)}
				<option value={category.id}>
					{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
				</option>
			{/each}
		</Select>
	</Field>

	<Field label={m.admin_tier()}>
		<Select data-testid="answer-tier" name="tier">
			{#each ANSWER_TIERS as tier (tier)}
				<option value={tier} selected={tier === 'request'}>{tierLabel(tier, 'list')}</option>
			{/each}
		</Select>
	</Field>

	<Button variant="primary" data-testid="answer-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
