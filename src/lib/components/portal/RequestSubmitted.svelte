<script lang="ts">
	import { Mail } from '@lucide/svelte';
	import { onMount, type Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import MailOffNotice from './MailOffNotice.svelte';

	let {
		address,
		lifetime,
		body,
		helpTestid,
		mailOff = false,
		contactEmail = null,
		'data-testid': testid,
		children
	}: {
		/** The address the visitor typed, as the action returned it. Never looked up. */
		address: string;
		lifetime: string;
		/** The sentence naming both; they are drawn in the text's own weight. */
		body: (values: { address: string; lifetime: string }) => string;
		helpTestid: string;
		/**
		 * No `SMTP_URL`: the link was queued and will never be sent, so the panel
		 * says that instead of "check your inbox" and offers no "Nothing arrived?".
		 */
		mailOff?: boolean;
		contactEmail?: string | null;
		'data-testid': string;
		/** The items of "Nothing arrived?". */
		children: Snippet;
	} = $props();

	// Markers no address can contain, so the translated sentence is split where
	// its two values sit, in whichever order the language puts them.
	const ADDRESS = '\u0001';
	const LIFETIME = '\u0002';
	let parts = $derived(body({ address: ADDRESS, lifetime: LIFETIME }).split(/([\u0001\u0002])/));

	let heading: HTMLHeadingElement;

	// After an enhanced submit the button that had focus is gone and the page is
	// scrolled to where the form ended; take the visitor to the answer instead.
	onMount(() => {
		heading.focus({ preventScroll: true });
		window.scrollTo({ top: 0 });
	});
</script>

<div data-testid={testid} class="max-w-[620px]">
	<span
		aria-hidden="true"
		class="mb-5 grid size-12 place-items-center rounded-full bg-accent-surface text-accent"
	>
		<Mail size={22} />
	</span>
	<h1 bind:this={heading} tabindex="-1" class="p-title outline-none">
		{mailOff ? m.portal_mail_off_title() : m.portal_request_inbox_title()}
	</h1>
	{#if mailOff}
		<div class="mt-4"><MailOffNotice {contactEmail} /></div>
	{:else}
		<p class="mt-4 p-lead text-ink-muted">
			{#each parts as part, index (index)}{#if part === ADDRESS}<strong
						class="font-medium text-ink"
					>
						{address}
					</strong>{:else if part === LIFETIME}<strong class="font-medium text-ink">
						{lifetime}
					</strong>{:else}{part}{/if}{/each}
		</p>
		<p class="mt-3 p-lead text-ink-muted">{m.portal_request_inbox_close()}</p>

		<details data-testid={helpTestid} open class="mt-8 border-t border-line pt-5">
			<summary class="cursor-pointer font-medium">{m.portal_request_help_title()}</summary>
			<ul class="mt-2.5 list-disc space-y-1 pl-5 text-ink-muted">
				{@render children()}
			</ul>
		</details>
	{/if}
</div>
