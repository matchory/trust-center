<script lang="ts">
	/**
	 * A10's pill group. **Links carrying a query parameter, not client state**
	 * (spec §6.2): a filtered view is then shareable, survives a reload, and
	 * renders without JavaScript.
	 *
	 * Counts arrive from the server for the same reason. Client-side faceted
	 * counts exist only once JS has run, and the mockups draw these numbers as
	 * part of the page.
	 *
	 * `href` is built by the caller with `localizePath`, never `resolve` — the
	 * locale prefix is stripped by `hooks.ts`'s reroute, so a prefixed path is
	 * not a route id.
	 */
	let {
		segments,
		active
	}: {
		segments: readonly { value: string; label: string; count?: number | null; href: string }[];
		active: string;
	} = $props();
</script>

<div class="inline-flex items-center gap-1 rounded-full border border-line bg-panel p-1">
	{#each segments as segment (segment.value)}
		{@const selected = segment.value === active}
		<a
			href={segment.href}
			data-testid="segment-{segment.value}"
			aria-current={selected ? 'true' : undefined}
			class="flex items-center gap-1.5 rounded-full px-3 py-1 text-sm
				{selected ? 'bg-accent text-accent-ink' : 'text-ink-muted hover:bg-panel-muted'}"
		>
			{segment.label}
			{#if segment.count !== null && segment.count !== undefined}
				<!-- `text-ink-muted`, not `-faint`: the palette guard reserves `-faint`
				     for `placeholder:`/`disabled:` because it fails 4.5:1, and a count
				     is information, not decoration. -->
				<span class="tabular {selected ? 'text-accent-ink/80' : 'text-ink-muted'}">
					{segment.count}
				</span>
			{/if}
		</a>
	{/each}
</div>
