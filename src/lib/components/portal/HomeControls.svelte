<script lang="ts">
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		groups,
		locale
	}: {
		/** Only groups with a shown control; `shown` excludes the ones that do not apply. */
		groups: {
			id: string;
			slug: string;
			name: string;
			description: string | null;
			inPlace: number;
			shown: number;
		}[];
		locale: string;
	} = $props();

	const id = $props.id();
	let total = $derived(groups.reduce((sum, group) => sum + group.shown, 0));
</script>

<section data-testid="home-controls" aria-labelledby="{id}-title">
	<div class="mb-5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
		<h2 id="{id}-title" class="p-section">{m.portal_nav_controls()}</h2>
		<a href={localizePath('/controls', locale)} class="p-link ml-auto inline-block leading-6">
			{m.portal_home_controls_all({ count: total })}
		</a>
	</div>
	<!-- role="list": preflight removes the list style, and Safari with
	     VoiceOver then drops list semantics. -->
	<ul role="list" class="border-t border-line">
		{#each groups as group (group.id)}
			<li class="flex items-start gap-4 border-b border-line py-4">
				<div class="min-w-0 flex-1">
					<!-- Each group leads to its own table on the controls page. -->
					<a
						href="{localizePath('/controls', locale)}#group-{group.slug}"
						data-testid="home-control-group-{group.slug}"
						class="p-link block wrap-anywhere"
					>
						{group.name}
					</a>
					{#if group.description}
						<span class="block p-small text-ink-muted">{group.description}</span>
					{/if}
				</div>
				<span class="p-small whitespace-nowrap text-ink-muted tabular">
					{m.portal_home_controls_in_place({ count: group.inPlace, total: group.shown })}
				</span>
			</li>
		{/each}
	</ul>
</section>
