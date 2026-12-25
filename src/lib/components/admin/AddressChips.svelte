<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import { flushSync, onMount, tick, type Snippet } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { isInviteAddress, splitInviteEntries } from '#lib/admin/invite-addresses.ts';
	import { hydration } from '#lib/hydration.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	/** A text input once hydrated: an email input drops the trailing space that ends an address. */
	let {
		label,
		name,
		textName,
		hint,
		plainHint,
		max,
		placeholder,
		testId,
		initial = '',
		search,
		addresses = $bindable([]),
		selected = $bindable(null),
		chipName,
		onadd,
		fields,
		details,
		detailsLabel
	}: {
		label: string;
		name: string;
		textName: string;
		hint: string;
		plainHint: string;
		max: number;
		placeholder?: string;
		testId: string;
		initial?: string;
		search?: (
			query: string,
			exclude: string[],
			signal: AbortSignal
		) => Promise<{ email: string; name: string }[]>;
		addresses?: string[];
		selected?: string | null;
		chipName: (address: string) => string;
		onadd: (addresses: string[]) => void;
		fields: Snippet<[string]>;
		details: Snippet<[string]>;
		detailsLabel: (address: string) => string;
	} = $props();

	const uid = $props.id();
	let input = $state<HTMLInputElement>();
	let root = $state<HTMLElement>();
	// svelte-ignore state_referenced_locally
	let text = $state(initial);
	let focused = $state(false);
	let active = $state(-1);
	let dismissed = $state(false);
	let armed = $state(false);
	let problem = $state<{ kind: 'invalid' | 'duplicate' | 'max'; address: string } | null>(null);
	let status = $state('');

	onMount(() => {
		if (text.trim()) commit(text);
	});

	/** Must match `INVITEE_SEARCH_MIN`. */
	const SEARCH_MIN = 2;
	let found = $state<{ email: string; name: string }[]>([]);

	const typing = $derived(text.split(/[,;]/).at(-1)!.trim());

	$effect(() => {
		const query = typing;
		const exclude = [...addresses];
		if (!hydration.done || !search || query.length < SEARCH_MIN) {
			found = [];
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			search(query, exclude, controller.signal).then(
				(people) => {
					if (!controller.signal.aborted) found = people;
				},
				() => {
					if (!controller.signal.aborted) found = [];
				}
			);
		}, 200);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	const matches = $derived(found.filter((person) => !addresses.includes(person.email)));
	const open = $derived(hydration.done && focused && !dismissed && matches.length > 0);

	const message = $derived(
		problem === null
			? null
			: problem.kind === 'invalid'
				? m.admin_address_invalid({ address: problem.address })
				: problem.kind === 'duplicate'
					? m.admin_address_duplicate({ address: problem.address })
					: m.admin_address_too_many({ max })
	);

	$effect(() => {
		if (!input) return;
		input.setCustomValidity(text.trim() && message ? message : '');
	});

	async function changed() {
		await tick();
		root?.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function commit(raw: string) {
		const left: string[] = [];
		let next: typeof problem = null;
		const added: string[] = [];

		for (const entry of splitInviteEntries(raw)) {
			const address = entry.toLowerCase();
			if (!isInviteAddress(address)) {
				left.push(entry);
				next ??= { kind: 'invalid', address: entry };
			} else if (addresses.includes(address)) {
				next ??= { kind: 'duplicate', address };
			} else if (addresses.length >= max) {
				left.push(entry);
				next ??= { kind: 'max', address: entry };
			} else {
				addresses = [...addresses, address];
				added.push(address);
			}
		}

		text = left.join(', ');
		problem = next;
		active = -1;
		armed = false;
		if (added.length > 0) {
			onadd(added);
			status = m.admin_address_added({ addresses: added.join(', ') });
			changed();
		}
		return left.length === 0;
	}

	/** Replaces only the part being searched: what stands before it may be an address to correct. */
	const commitFound = (email: string) => commit(`${text.replace(/[^,;]*$/, '')} ${email}`);

	function pick(email: string) {
		commitFound(email);
		input?.focus();
	}

	/**
	 * A new chip moves what is below it. Added between the press and the release of a mouse button,
	 * it would move the pressed control away, and the browser would drop the click.
	 */
	let pressing = false;
	let left = false;

	function leave() {
		focused = false;
		active = -1;
		if (pressing) left = true;
		else commitLeft();
	}

	function commitLeft() {
		left = false;
		if (text.trim()) commit(text);
	}

	/** Before the click acts, so that a submit carries the chip, or is stopped by its problem. */
	function clicked() {
		pressing = false;
		if (left) flushSync(commitLeft);
	}

	/** For a press that ends in no click; one that does comes before the timer. */
	function released() {
		setTimeout(() => {
			pressing = false;
			if (left) commitLeft();
		});
	}

	async function remove(address: string) {
		const index = addresses.indexOf(address);
		const neighbour = addresses[index + 1] ?? addresses[index - 1];
		addresses = addresses.filter((other) => other !== address);
		if (selected === address) selected = null;
		armed = false;
		status = m.admin_address_removed({ address });
		await changed();
		if (neighbour)
			root?.querySelector<HTMLButtonElement>(`[data-remove="${CSS.escape(neighbour)}"]`)?.focus();
		else input?.focus();
	}

	async function toggle(address: string) {
		selected = selected === address ? null : address;
		if (selected === null) return;
		await tick();
		document
			.getElementById(`${uid}-details`)
			?.querySelector<HTMLElement>('input:not([disabled]), button')
			?.focus();
	}

	function close() {
		const address = selected;
		selected = null;
		if (address) {
			root?.querySelector<HTMLButtonElement>(`[data-chip="${CSS.escape(address)}"]`)?.focus();
		}
	}

	function keydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		const value = text.trim();
		if (event.key !== 'Backspace') armed = false;

		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				if (matches.length === 0) return;
				event.preventDefault();
				dismissed = false;
				const step = event.key === 'ArrowDown' ? 1 : -1;
				active = (active + step + matches.length + 1) % (matches.length + 1);
				if (active === matches.length) active = -1;
				return;
			}
			case 'Escape':
				if (!open) return;
				event.preventDefault();
				dismissed = true;
				active = -1;
				return;
			case 'Enter':
				event.preventDefault();
				if (open && active >= 0) pick(matches[active]!.email);
				else if (value) commit(value);
				return;
			case 'Tab':
				if (open && active >= 0) commitFound(matches[active]!.email);
				else if (value) commit(value);
				return;
			case 'Backspace': {
				if (text !== '' || addresses.length === 0) return;
				event.preventDefault();
				const last = addresses.at(-1)!;
				if (armed) {
					remove(last).then(() => input?.focus());
				} else {
					armed = true;
					status = m.admin_address_marked({ address: last });
				}
				return;
			}
		}
	}

	/** Read from the value, not the key: phone keyboards and input methods send no usable key. */
	function typed(event: Event & { currentTarget: HTMLInputElement }) {
		const value = event.currentTarget.value;
		problem = null;
		dismissed = false;
		active = -1;
		armed = false;

		// An address being corrected in the middle is not finished.
		if (event.currentTarget.selectionStart !== value.length) return;

		const ended = /^(.*[,;\s])([^,;\s]*)$/s.exec(value);
		if (!ended) return;
		// Only after an `@`: the space in "Ada Lovelace" is part of a name search.
		const before = /([^,;\s]*)[,;\s]+$/.exec(ended[1]!)?.[1] ?? '';
		if (!before.includes('@')) return;
		const rest = ended[2]!;
		commit(ended[1]!);
		text = !text ? rest : rest ? `${text}, ${rest}` : `${text} `;
	}

	function paste(event: ClipboardEvent & { currentTarget: HTMLInputElement }) {
		const pasted = event.clipboardData?.getData('text').trim() ?? '';
		// Part of an address: the browser inserts it like typed text.
		if (!/[\s,;<>]/.test(pasted) && !isInviteAddress(pasted.toLowerCase())) return;
		event.preventDefault();
		const { selectionStart, selectionEnd } = event.currentTarget;
		const before = text.slice(0, selectionStart ?? text.length);
		const after = text.slice(selectionEnd ?? text.length);
		commit([before, pasted, after].join(', '));
	}

	// A form reset empties the field but not the chips, which are state.
	$effect(() => {
		const form = input?.form;
		if (!form) return;
		const reset = () => {
			addresses = [];
			selected = null;
			text = '';
			problem = null;
		};
		form.addEventListener('reset', reset);
		return () => form.removeEventListener('reset', reset);
	});
</script>

<svelte:window
	onmousedowncapture={() => (pressing = true)}
	onmouseupcapture={released}
	onclickcapture={clicked}
/>

<div bind:this={root} class="grid gap-1.5">
	<label for="{uid}-input" class="text-sm font-medium text-ink">{label}</label>

	<div class="relative">
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div
			class="flex min-h-9 flex-wrap [contain:inline-size] items-center gap-1.5 rounded-lg border bg-panel px-1.5 py-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent {problem
				? 'border-danger'
				: 'border-line-strong'}"
			onclick={(event) => {
				if (event.target === event.currentTarget) input?.focus();
			}}
		>
			{#each addresses as address, index (address)}
				{@const person = chipName(address)}
				<span
					data-testid="{testId}-chip"
					data-address={address}
					class="inline-flex max-w-full items-center rounded-full border bg-panel-muted text-sm {armed &&
					index === addresses.length - 1
						? 'border-accent ring-2 ring-accent'
						: 'border-line'}"
				>
					<button
						type="button"
						data-chip={address}
						title={address}
						class="flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-2.5 text-left hover:bg-panel {selected ===
						address
							? 'bg-accent-surface'
							: ''}"
						aria-expanded={selected === address}
						aria-controls={selected === address ? `${uid}-details` : undefined}
						onclick={() => toggle(address)}
					>
						{#if person}<span class="truncate font-medium text-ink">{person}</span>{/if}
						<span class="truncate {person ? 'text-ink-muted' : 'text-ink'}">{address}</span>
					</button>
					<button
						type="button"
						data-remove={address}
						class="mr-0.5 rounded-full p-1 text-ink-muted hover:bg-panel hover:text-ink"
						aria-label={m.admin_address_remove({ address })}
						onclick={() => remove(address)}
					>
						<X size={14} aria-hidden="true" />
					</button>
					<input type="hidden" {name} value={address} />
					{@render fields(address)}
				</span>
			{/each}

			<input
				bind:this={input}
				bind:value={text}
				id="{uid}-input"
				type={hydration.done ? 'text' : 'email'}
				inputmode="email"
				name={textName}
				multiple={!hydration.done}
				required={addresses.length === 0}
				autocomplete="off"
				spellcheck="false"
				placeholder={addresses.length === 0 ? placeholder : undefined}
				data-testid={testId}
				class="h-7 min-w-48 flex-1 bg-transparent px-1.5 text-base text-ink placeholder:text-ink-faint focus-visible:outline-none"
				aria-invalid={problem?.kind === 'invalid' || problem?.kind === 'max' || undefined}
				aria-describedby="{uid}-hint{message ? ` ${uid}-problem` : ''}"
				role={hydration.done ? 'combobox' : undefined}
				aria-autocomplete={hydration.done ? 'list' : undefined}
				aria-expanded={hydration.done ? open : undefined}
				aria-controls={hydration.done ? `${uid}-list` : undefined}
				aria-activedescendant={open && active >= 0 ? `${uid}-option-${active}` : undefined}
				onkeydown={keydown}
				oninput={typed}
				onpaste={paste}
				onfocus={() => (focused = true)}
				onblur={leave}
			/>
		</div>

		{#if hydration.done}
			<!-- Always rendered, so `aria-controls` names an element that exists. -->
			<ul
				id="{uid}-list"
				role="listbox"
				aria-label={m.admin_address_suggestions()}
				hidden={!open}
				class="absolute inset-x-0 top-full z-20 mt-1 grid max-h-60 gap-0.5 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-md"
			>
				{#each matches as person, index (person.email)}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<li
						id="{uid}-option-{index}"
						role="option"
						aria-selected={index === active}
						data-testid="{testId}-option"
						class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm {index ===
						active
							? 'bg-accent-surface'
							: 'hover:bg-panel-muted'}"
						onmousedown={(event) => event.preventDefault()}
						onclick={() => pick(person.email)}
					>
						{#if person.name}<span class="font-medium text-ink">{person.name}</span>{/if}
						<span class="text-ink-muted">{person.email}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<span id="{uid}-hint" class="text-sm text-ink-muted">{hydration.done ? hint : plainHint}</span>
	{#if message}
		<span
			id="{uid}-problem"
			role="alert"
			data-testid="{testId}-problem"
			class="text-sm text-danger"
		>
			{message}
		</span>
	{/if}
	<p class="sr-only" aria-live="polite">{status}</p>

	{#if selected && addresses.includes(selected)}
		{@const address = selected}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			id="{uid}-details"
			role="group"
			aria-labelledby="{uid}-details-title"
			data-testid="{testId}-details"
			class="mt-1 grid gap-3 rounded-lg border border-line bg-panel-muted p-3"
			onkeydown={(event) => {
				const done =
					event.key === 'Escape' ||
					(event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLInputElement);
				if (!done) return;
				// Enter would submit the page's form, and an invitation cannot be recalled.
				event.preventDefault();
				close();
			}}
		>
			<p id="{uid}-details-title" class="text-sm font-medium text-ink">
				{detailsLabel(address)}
			</p>
			{@render details(address)}
			<Button
				type="button"
				class="justify-self-start"
				data-testid="{testId}-details-done"
				onclick={close}
			>
				{m.admin_address_done()}
			</Button>
		</div>
	{/if}
</div>
