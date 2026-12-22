<script lang="ts">
	let {
		name,
		logoUrl,
		darkLogoUrl,
		ground,
		class: className,
		testid
	}: {
		name: string;
		logoUrl: string | null;
		darkLogoUrl: string | null;
		ground: 'page' | 'dark';
		class: string;
		testid: string;
	} = $props();
</script>

{#if ground === 'dark'}
	{#if darkLogoUrl}
		<img data-testid={testid} src={darkLogoUrl} alt={name} class="block {className}" />
	{:else if logoUrl}
		<img data-testid={testid} src={logoUrl} alt={name} class="p-logo-chip block {className}" />
	{/if}
{:else if logoUrl}
	<picture>
		{#if darkLogoUrl}
			<source media="(prefers-color-scheme: dark)" srcset={darkLogoUrl} />
		{/if}
		<img
			data-testid={testid}
			src={logoUrl}
			alt={name}
			class="block {className}{darkLogoUrl ? '' : ' p-logo-chip-dark'}"
		/>
	</picture>
{/if}
