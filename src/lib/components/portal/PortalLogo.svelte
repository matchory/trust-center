<script lang="ts">
	let {
		name,
		hasLogo,
		hasDarkLogo,
		ground,
		class: className,
		testid
	}: {
		/** The organisation's name, which is what the image stands for. */
		name: string;
		hasLogo: boolean;
		hasDarkLogo: boolean;
		/**
		 * What the logo sits on. `page` follows the colour scheme, as the header
		 * does; `dark` is dark in both schemes, as the footer is.
		 */
		ground: 'page' | 'dark';
		/** The size, which differs between header and footer. */
		class: string;
		testid: string;
	} = $props();
</script>

<!-- The one rule for an operator's logo, wherever it is drawn: a dark wordmark
     never sits straight on a dark ground. With a dark-ground logo uploaded, that
     one is used there; without it the light logo goes on a light chip. Draws
     nothing when no logo fits, and the caller writes the name instead. -->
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
	<!-- The swap is the browser's, by media query: the portal follows
	     `prefers-color-scheme` and nothing else, so it needs no script and no
	     cookie (spec §4.4). -->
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
