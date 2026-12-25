<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import AddressChips from '#lib/components/admin/AddressChips.svelte';

	let {
		initial = '',
		search,
		onsend
	}: {
		initial?: string;
		search?: ComponentProps<typeof AddressChips>['search'];
		onsend: (sent: { emails: string[]; names: string[]; left: string[] }) => void;
	} = $props();

	let names = $state<Record<string, string>>({});

	function send(event: SubmitEvent) {
		event.preventDefault();
		const form = new FormData(event.currentTarget as HTMLFormElement);
		const all = (name: string) => form.getAll(name).map(String);
		onsend({ emails: all('email'), names: all('name'), left: all('addresses') });
	}
</script>

<form onsubmit={send} class="grid w-80 gap-4 p-4">
	<AddressChips
		label="Email addresses"
		name="email"
		textName="addresses"
		testId="invite"
		max={3}
		hint="Up to three."
		plainHint="Up to three, separated by commas."
		{initial}
		{search}
		chipName={(address) => names[address] ?? ''}
		onadd={(added) => {
			for (const address of added) names[address] ??= '';
		}}
		detailsLabel={(address) => `Details for ${address}`}
	>
		{#snippet fields(address)}
			<input type="hidden" name="name" value={names[address] ?? ''} />
		{/snippet}
		{#snippet details(address)}
			<label>Name <input bind:value={names[address]} /></label>
		{/snippet}
	</AddressChips>
	<label><input type="checkbox" name="agreed" /> A choice below</label>
	<div class="flex gap-2">
		<button>Send</button>
		<button type="reset">Start over</button>
	</div>
</form>
