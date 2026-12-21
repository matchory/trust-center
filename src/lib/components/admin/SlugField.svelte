<script lang="ts">
	import { slugError } from '#lib/admin/form-failures.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * An item's web address on its edit form, the one place a person types a
	 * slug: the label, the hint that changing it breaks links, and why a refused
	 * one was refused — taken is not the same mistake as malformed.
	 */
	let {
		value,
		form,
		required = false,
		formId,
		hint = true
	}: {
		value: string;
		form?: { field?: string; message?: string } | null;
		required?: boolean;
		/** The form the input submits with, when it sits outside it (the editor's rail). */
		formId?: string;
		/** The links-break hint; the editor shows it only for a published item. */
		hint?: boolean;
	} = $props();

	const error = $derived(slugError(form, m.admin_error_slug()));
</script>

<Field
	label={m.admin_slug()}
	hint={hint ? m.admin_slug_hint() : null}
	{error}
	errorTestId="error-slug"
>
	<Input name="slug" form={formId} {value} {required} class="font-mono" />
</Field>
