<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import {
		PORTAL_INPUT_CLASS,
		TIMELINE_ITEM,
		TIMELINE_LIST
	} from '#lib/components/portal/styles.ts';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		updates,
		locale,
		subscribe = true
	}: {
		updates: {
			id: string;
			publishedAt: Date;
			title: string;
			/** The body's first sentence as plain text, derived in the load. */
			excerpt: string;
			translationLocale: string;
			isTranslationFallback: boolean;
		}[];
		locale: string;
		/** False without a mail server: a subscription could never be confirmed. */
		subscribe?: boolean;
	} = $props();

	const id = $props.id();
</script>

<section data-testid="home-updates" aria-labelledby="{id}-title">
	<div class="mb-5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
		<h2 id="{id}-title" class="p-section">{m.portal_home_updates_title()}</h2>
		<a href={localizePath('/updates', locale)} class="p-link ml-auto inline-block leading-6">
			{m.portal_home_updates_all()}
		</a>
	</div>

	<!-- A timeline: the rule down the left and a marker per entry are drawn, the
	     order is the list's. role="list" for the reason HomeControls gives. -->
	<ol role="list" class={TIMELINE_LIST}>
		{#each updates as update (update.id)}
			<li class="{TIMELINE_ITEM} pb-[22px]">
				<time datetime={update.publishedAt.toISOString()} class="block p-small text-ink-muted">
					{formatDay(update.publishedAt, locale)}
				</time>
				<span class="block font-medium">{update.title}</span>
				{#if update.isTranslationFallback}<FallbackNotice locale={update.translationLocale} />{/if}
				{#if update.excerpt}
					<span class="block p-small text-ink-muted">{update.excerpt}</span>
				{/if}
			</li>
		{/each}
	</ol>

	{#if subscribe}
		<!-- A plain native POST to the subscribe page, so success and failure both
		     render there and it works without JavaScript (spec §6.2). Every kind is
		     sent, because the line above the field promises every change. -->
		<form
			method="POST"
			action={localizePath('/subscribe', locale)}
			class="p-noprint mt-4 grid gap-3"
		>
			<div>
				<h3 class="font-medium">{m.portal_home_subscribe_title()}</h3>
				<p class="p-small text-ink-muted">{m.portal_home_subscribe_body()}</p>
			</div>
			{#each UPDATE_KINDS as kind (kind)}
				<input type="hidden" name="topics" value={kind} />
			{/each}
			<div class="flex flex-wrap items-end gap-2">
				<div class="min-w-[180px] flex-1">
					<PortalField label={m.subscribe_email()}>
						{#snippet children({ id: fieldId, describedBy })}
							<input
								id={fieldId}
								type="email"
								name="email"
								required
								autocomplete="email"
								aria-describedby={describedBy}
								data-testid="home-subscribe-email"
								class={PORTAL_INPUT_CLASS}
							/>
						{/snippet}
					</PortalField>
				</div>
				<!-- h-12 is the field's own height (11px padding, a 24px line, two 1px
				     borders), so the two read as one control on the shared baseline. -->
				<Button type="submit" variant="secondary" class="h-12" data-testid="home-subscribe-send">
					{m.subscribe_submit()}
				</Button>
			</div>
		</form>
	{/if}
</section>
