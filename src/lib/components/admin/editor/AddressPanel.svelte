<script lang="ts">
	import { slugError } from '#lib/admin/form-failures.ts';
	import SlugField from '#lib/components/admin/SlugField.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The item's address on the portal, read-only until asked for (spec
	 * "Address (slug)").
	 *
	 * A `<details>` rather than a button and a flag: it opens without
	 * JavaScript, and its closed content is still submitted, so the slug is in
	 * the save bar's first snapshot and opening it is not a change.
	 */
	let {
		url,
		value,
		form,
		published,
		formId
	}: {
		/** The full portal URL; it ends in `value`, which is drawn bold. */
		url: string;
		value: string;
		/** The action result, for why a slug was refused. */
		form?: { field?: string; message?: string } | null;
		published: boolean;
		/** The page form the slug input submits with. */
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
				<!-- The links-break warning only while the address answers. A link kept
				     from before an item was withdrawn leads nowhere now, so changing the
				     address takes nothing from a visitor; published again under another
				     one, that link stays broken. -->
				<SlugField {value} {form} {formId} hint={published} />
			</div>
		</details>
	</div>
</Panel>
