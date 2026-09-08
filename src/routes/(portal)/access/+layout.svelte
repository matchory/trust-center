<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<!-- The portal shell is the parent layout's; this adds only the band that says
     who is signed in, so spec §6.2's "same shell" is real rather than nominal.
     The wrapping div carries the spacing because `Panel` takes no class — a
     primitive that accepted one would let a call site restyle the surface. -->
{#if data.requester}
	<div class="mb-8" data-testid="access-identity">
		<Panel>
			<div class="flex flex-wrap items-center gap-4 text-base">
				<span class="text-ink-muted">
					{m.access_signed_in_as({ email: data.requester.email })}
				</span>

				<form method="POST" action={localizePath('/access/logout', data.locale)} class="ml-auto">
					<Button type="submit" size="sm" variant="ghost" data-testid="access-sign-out">
						{m.access_sign_out()}
					</Button>
				</form>
			</div>
		</Panel>
	</div>
{/if}

{@render children()}
