<script lang="ts" module>
	/** A mark's box in the chart's frame, in pixels, and the sentence a pointer would get as a tooltip. */
	export type Mark = {
		key: string;
		label: string;
		left: number;
		top: number;
		width: number;
		height: number;
	};
</script>

<script lang="ts">
	let {
		marks,
		label,
		columns = null,
		onmark,
		onpick = null
	}: {
		marks: readonly Mark[];
		label: string;
		/** Marks per row of a grid; a single row or column otherwise. */
		columns?: number | null;
		onmark: (index: number | null) => void;
		onpick?: ((index: number) => void) | null;
	} = $props();

	let active = $state(0);
	let nodes: HTMLElement[] = $state([]);
	let current = $derived(Math.min(active, marks.length - 1));

	function move(event: KeyboardEvent, index: number) {
		const last = marks.length - 1;
		const row = columns ?? 1;
		const steps: Record<string, number> = {
			ArrowRight: 1,
			ArrowLeft: -1,
			ArrowDown: row,
			ArrowUp: -row,
			Home: -index,
			End: last - index
		};
		const step = steps[event.key];
		if (step === undefined) return;
		event.preventDefault();
		const next = index + step;
		if (next < 0 || next > last) return;
		active = next;
		nodes[next]?.focus();
	}
</script>

<!-- One tab stop: the arrow keys move between the marks. The pointer goes through to the chart. -->
<div class="pointer-events-none absolute inset-0" role="group" aria-label={label}>
	{#each marks as mark, index (mark.key)}
		<svelte:element
			this={onpick ? 'button' : 'span'}
			bind:this={nodes[index]}
			type={onpick ? 'button' : undefined}
			role={onpick ? undefined : 'img'}
			tabindex={index === current ? 0 : -1}
			aria-label={mark.label}
			data-mark={mark.key}
			class="absolute rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
			style:left="{mark.left}px"
			style:top="{mark.top}px"
			style:width="{mark.width}px"
			style:height="{mark.height}px"
			onfocus={() => {
				active = index;
				onmark(index);
			}}
			onblur={() => onmark(null)}
			onkeydown={(event: KeyboardEvent) => move(event, index)}
			onclick={() => onpick?.(index)}
		></svelte:element>
	{/each}
</div>
