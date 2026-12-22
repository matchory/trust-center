<script lang="ts">
	import { Search } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_INPUT_CLASS } from './styles';

	let {
		action,
		value = '',
		label = m.portal_search_label(),
		hideLabel = false
	}: {
		/** The localized search path; the form is a plain GET to it. */
		action: string;
		/** The query as the server normalised it, so a results page echoes what it searched for. */
		value?: string;
		label?: string;
		/**
		 * Read by a screen reader but not drawn, where a heading right above the
		 * field already says what it is (the search page's own title).
		 */
		hideLabel?: boolean;
	} = $props();

	const id = $props.id();

	let input = $state<HTMLInputElement>();
	// Set in onMount, so it is false on the server and before hydration: a
	// visitor without script is never shown a shortcut that does nothing.
	let hydrated = $state(false);
	onMount(() => (hydrated = true));

	// "/" focuses the field unless the visitor is already typing somewhere: a
	// slash in a text field, a select or an editable region is a character, not
	// a command. Modified keys belong to the browser and the system.
	function focusOnSlash(event: KeyboardEvent) {
		if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.defaultPrevented) return;
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.closest('input, textarea, select') || target.isContentEditable)
		) {
			return;
		}
		event.preventDefault();
		input?.focus();
	}
</script>

<svelte:window onkeydown={focusOnSlash} />

<form role="search" method="GET" {action} class="p-noprint grid gap-1.5">
	<label for={id} class={hideLabel ? 'sr-only' : 'p-body font-medium text-ink'}>{label}</label>
	<div class="flex items-stretch gap-2">
		<div class="relative min-w-0 flex-1">
			<Search
				size={18}
				aria-hidden="true"
				class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
			/>
			<input
				{id}
				bind:this={input}
				type="search"
				name="q"
				{value}
				maxlength="200"
				enterkeyhint="search"
				autocomplete="off"
				aria-keyshortcuts={hydrated ? '/' : undefined}
				data-testid="search-input"
				class="{PORTAL_INPUT_CLASS} pr-10 pl-10"
			/>
			{#if hydrated}
				<kbd
					aria-hidden="true"
					data-testid="search-shortcut"
					class="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded border border-line-strong px-1.5 font-sans p-small text-ink-muted pointer-coarse:hidden"
				>
					/
				</kbd>
			{/if}
		</div>
		<!-- Icon only on a narrow screen, where the field needs the width; the name
		     stays for assistive technology and for the text layout above 480px. -->
		<Button type="submit" variant="secondary" class="shrink-0" data-testid="search-submit">
			<Search size={18} aria-hidden="true" class="min-[480px]:hidden" />
			<span class="max-[479px]:sr-only">{m.portal_search_button()}</span>
		</Button>
	</div>
</form>
