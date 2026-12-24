<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	let {
		checked = false,
		onchange,
		class: className = '',
		...rest
	}: Omit<HTMLInputAttributes, 'type' | 'checked' | 'onchange'> & {
		checked?: boolean;
		onchange?: (on: boolean) => void;
	} = $props();

	// The box is the state: one set before hydration is reported, never reset.
	const report = (box: HTMLInputElement) => {
		if (box.checked !== checked) onchange?.(box.checked);
	};
</script>

<input
	{...rest}
	type="checkbox"
	role="switch"
	defaultChecked={checked}
	onchange={(event) => onchange?.(event.currentTarget.checked)}
	{@attach report}
	class="relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-ink-muted transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-panel before:transition-transform checked:bg-accent checked:before:translate-x-4 disabled:cursor-default disabled:bg-line-strong{className
		? ` ${className}`
		: ''}"
/>
