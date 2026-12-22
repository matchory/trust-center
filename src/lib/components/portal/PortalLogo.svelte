<script lang="ts">
	let {
		name,
		hasLogo,
		hasDarkLogo,
		ground,
		class: className,
		testid
	}: {
		name: string;
		hasLogo: boolean;
		hasDarkLogo: boolean;
		ground: 'page' | 'dark';
		class: string;
		testid: string;
	} = $props();
</script>

{#if ground === 'dark'}
	{#if hasDarkLogo}
		<img data-testid={testid} src="/api/branding/logo-dark" alt={name} class="block {className}" />
	{:else if hasLogo}
		<img
			data-testid={testid}
			src="/api/branding/logo"
			alt={name}
			class="p-logo-chip block {className}"
		/>
	{/if}
{:else if hasLogo}
	<picture>
		{#if hasDarkLogo}
			<source media="(prefers-color-scheme: dark)" srcset="/api/branding/logo-dark" />
		{/if}
		<img
			data-testid={testid}
			src="/api/branding/logo"
			alt={name}
			class="block {className}{hasDarkLogo ? '' : ' p-logo-chip-dark'}"
		/>
	</picture>
{/if}
