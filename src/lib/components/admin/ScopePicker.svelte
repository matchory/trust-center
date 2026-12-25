<script lang="ts">
	import { namesApart } from '#lib/admin/names.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import OptionCard from '#lib/components/admin/OptionCard.svelte';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ScopeTier } from '#lib/access-types.ts';
	import type { Snippet } from 'svelte';

	let {
		prefix,
		documents,
		tiers,
		groups,
		locale,
		defaultLocale,
		asked = new Set(),
		askedTiers = [],
		picked = null,
		blockedTier = null,
		blockedBy = undefined,
		tiersNote
	}: {
		prefix: string;
		documents: readonly { id: string; slug: string; title: string; tier: ScopeTier }[];
		tiers: readonly ScopeTier[];
		groups: readonly {
			id: string;
			slug: string;
			names: Record<string, string>;
			documentCount: number;
		}[];
		locale: string;
		defaultLocale: string;
		asked?: ReadonlySet<string>;
		askedTiers?: readonly ScopeTier[];
		/** What a refused submit had chosen: it takes the place of what was asked for. */
		picked?: {
			documentIds: readonly string[];
			tiers: readonly string[];
			groupIds: readonly string[];
		} | null;
		blockedTier?: ScopeTier | null;
		/** The id of the element that says why `blockedTier` cannot be chosen. */
		blockedBy?: string;
		tiersNote?: Snippet;
	} = $props();

	let groupNames = $derived(namesApart(groups, locale, defaultLocale));

	const LEGEND = 'mb-2 text-sm font-medium text-ink-muted';

	// Whole strings: Tailwind reads class names from the source and cannot assemble one.
	const COVERED: Record<ScopeTier, string> = {
		request: 'group-has-[input[name=tiers][value=request]:checked]/scope:inline-flex',
		nda: 'group-has-[input[name=tiers][value=nda]:checked]/scope:inline-flex'
	};
</script>

<div class="group/scope grid gap-6">
	<fieldset class="grid gap-2">
		<legend class={LEGEND}>{m.admin_decision_documents()}</legend>

		{#each documents as doc (doc.id)}
			<OptionCard
				name="documentIds"
				value={doc.id}
				data-testid="{prefix}-document-{doc.slug}"
				checked={picked ? picked.documentIds.includes(doc.id) : asked.has(doc.id)}
				title={doc.title}
			>
				<Badge>{tierLabel(doc.tier, 'list')}</Badge>
				{#if asked.has(doc.id)}
					<Badge tone="info">{m.admin_request_asked_for()}</Badge>
				{/if}
				<span class="hidden {COVERED[doc.tier]}" data-testid="{prefix}-covered-{doc.slug}">
					<Badge tone="ok">{m.admin_decision_covered()}</Badge>
				</span>
			</OptionCard>
		{:else}
			<p class="text-sm text-ink-muted">{m.admin_decision_no_documents()}</p>
		{/each}
	</fieldset>

	<fieldset>
		<legend class={LEGEND}>{m.admin_decision_tiers()}</legend>

		<div class="grid gap-2 sm:grid-cols-2">
			{#each tiers as tier (tier)}
				<OptionCard
					name="tiers"
					value={tier}
					data-testid="{prefix}-tier-{tier}"
					checked={tier !== blockedTier && (picked?.tiers ?? askedTiers).includes(tier)}
					disabled={tier === blockedTier}
					aria-describedby={tier === blockedTier ? blockedBy : undefined}
					title={scopeTierLabel(tier)}
					hint={m.admin_decision_tier_hint({
						count: documents.filter((doc) => doc.tier === tier).length
					})}
				/>
			{/each}
		</div>

		{@render tiersNote?.()}
	</fieldset>

	{#if groups.length > 0}
		<fieldset>
			<legend class={LEGEND}>{m.admin_decision_groups()}</legend>

			<div class="grid gap-2 sm:grid-cols-2">
				{#each groups as group (group.id)}
					<OptionCard
						name="groupIds"
						value={group.id}
						checked={picked?.groupIds.includes(group.id)}
						data-testid="{prefix}-group-{group.slug}"
						title={groupNames[group.id]!}
						hint={m.admin_scope_document_count({ count: group.documentCount })}
					/>
				{/each}
			</div>
		</fieldset>
	{/if}
</div>
