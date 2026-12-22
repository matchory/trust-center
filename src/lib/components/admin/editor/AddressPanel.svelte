<script lang="ts">
	import { slugError } from '#lib/admin/form-failures.ts';
	import SlugField from '#lib/components/admin/SlugField.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/** A `<details>` still submits when closed, so opening it is no change to the save bar. */
	let {
		url,
		value,
		form,
		published,
		formId
	}: {
		url: string;
		value: string;
		form?: { field?: string; message?: string } | null;
		published: boolean;
		formId: string;
	} = $props();

	const prefix = $derived(url.endsWith(value) ? url.slice(0, url.length - value.length) : url);
	const refused = $derived(slugError(form, m.admin_error_slug()) !== null);
</script>

<Panel title={m.admin_rail_address()}>
	<div class="grid gap-3 text-sm">
		<p class="wrap-anywhere text-ink-muted">
			{prefix}{#if url.endsWith(value)}<strong class="font-semibold text-ink">{value}</strong>{/if}
		</p>

		<details open={refused}>
			<summary data-testid="address-edit" class="cursor-pointer text-accent">
				{m.admin_address_change()}
			</summary>
			<div class="mt-3">
				<SlugField {value} {form} {formId} hint={published} />
			</div>
		</details>
	</div>
</Panel>
