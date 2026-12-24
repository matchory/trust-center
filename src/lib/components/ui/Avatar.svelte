<script lang="ts">
	import { initials } from '#lib/initials.ts';

	let {
		name = null,
		email = null,
		size = 'md'
	}: { name?: string | null; email?: string | null; size?: 'sm' | 'md' | 'lg' } = $props();

	const SIZE = { sm: 'size-6 text-xs', md: 'size-8 text-sm', lg: 'size-12 text-lg' };
</script>

<span
	aria-hidden="true"
	class="inline-grid shrink-0 place-items-center rounded-full bg-accent-surface font-medium text-accent {SIZE[
		size
	]}"
>
	{initials(name, email)}
</span>
