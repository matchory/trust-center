<script lang="ts">
	import { X } from '@lucide/svelte';
	import { onMount, tick, type Snippet } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { isInviteAddress, splitInviteEntries } from '#lib/admin/invite-addresses.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Email addresses as chips: each address typed (ended by Enter, Tab, or a
	 * comma or space after something with an `@`) or pasted becomes a chip once
	 * it is one, and the field offers known people as it is typed in, as an ARIA
	 * combobox. A space after a word without an `@` is part of a name being
	 * searched for, not the end of an address.
	 *
	 * Each chip posts its address as a hidden `name` input, plus whatever
	 * `fields` renders beside it, so a caller's per-address fields stay in the
	 * chip's order. A chip with `details` opens an editor below the field.
	 *
	 * The text field itself is named `textName` and is a plain
	 * `<input type="email" multiple>` in the server's HTML: without JavaScript
	 * it is the whole field, comma-separated addresses and all, and a submit
	 * before the page has hydrated carries what was typed rather than nothing.
	 * Once hydrated, every address it takes becomes a chip and leaves it, and an
	 * entry that is not an address holds the submit back, so an address is
	 * never posted from both. One element rather than a `<noscript>` twin for
	 * exactly that before-hydration submit, which a twin would lose. Hydrated, it
	 * is a text field: an email field drops the trailing space that ends an
	 * address before the page can see it.
	 */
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
		/** Each chip's hidden input. */
		name: string;
		/** The text field's own name, for the browser without JavaScript. */
		textName: string;
		/** How the chips are entered, shown once they can be. */
		hint: string;
		/** How the plain field is filled, shown until then. */
		plainHint: string;
		max: number;
		placeholder?: string;
		testId: string;
		/**
		 * The field's text as the server last saw it, for a page rendered after a
		 * refused submit: the plain field shows it, and once hydrated it becomes
		 * chips.
		 */
		initial?: string;
		/**
		 * Known people matching the entry being typed, with the name a person
		 * reads beside each address, leaving out `exclude` (the chips). Asked
		 * after a pause in typing; `signal` aborts a question the next keystroke
		 * has made stale. Without it, the field offers no suggestions.
		 */
		search?: (
			query: string,
			exclude: string[],
			signal: AbortSignal
		) => Promise<{ email: string; name: string }[]>;
		addresses?: string[];
		/** The chip whose `details` are open. */
		selected?: string | null;
		/** The name a chip shows before its address, when it has one. */
		chipName?: (address: string) => string;
		/** Called once per change with every address that just became a chip. */
		onadd?: (addresses: string[]) => void;
		fields?: Snippet<[string]>;
		details?: Snippet<[string]>;
		detailsLabel?: (address: string) => string;
	} = $props();

	const uid = $props.id();
	let input = $state<HTMLInputElement>();
	let root = $state<HTMLElement>();
	// svelte-ignore state_referenced_locally
	// Seeded once: the server's echo of a refused submit, never re-read.
	let text = $state(initial);
	let enhanced = $state(false);
	let focused = $state(false);
	let active = $state(-1);
	let dismissed = $state(false);
	// The first Backspace in an empty field marks the last chip, the second
	// removes it: one key that deletes a whole address unannounced is too easy
	// to press once too often.
	let armed = $state(false);
	let problem = $state<{ kind: 'invalid' | 'duplicate' | 'max'; address: string } | null>(null);
	let status = $state('');

	// False on the server and before hydration, when the field is the plain one.
	// What the plain field held (a refused submit's echo, or text typed before
	// hydration) becomes chips now that it can.
	onMount(() => {
		enhanced = true;
		if (text.trim()) commit(text);
	});

	/** The minimum the search answers to (`INVITEE_SEARCH_MIN`). */
	const SEARCH_MIN = 2;
	let found = $state<{ email: string; name: string }[]>([]);

	// Asked after a pause rather than per keystroke, and only the latest
	// question's answer is shown: an earlier, slower one must not replace it.
	// The entry being typed: what follows the last comma or semicolon, so an
	// entry left in the field that could not become a chip is not searched for
	// along with it. A space stays in, as a name has one.
	const typing = $derived(text.split(/[,;]/).at(-1)!.trim());

	$effect(() => {
		const query = typing;
		const exclude = [...addresses];
		if (!enhanced || !search || query.length < SEARCH_MIN) {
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
					// A refused or aborted lookup offers nothing; typing still works.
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
	const open = $derived(enhanced && focused && !dismissed && matches.length > 0);

	const message = $derived(
		problem === null
			? null
			: problem.kind === 'invalid'
				? m.admin_address_invalid({ address: problem.address })
				: problem.kind === 'duplicate'
					? m.admin_address_duplicate({ address: problem.address })
					: m.admin_address_too_many({ max })
	);

	// What the browser refuses to submit: an entry left in the field that could
	// not become a chip (not an address, or one past the limit), and, through
	// `required`, an empty field with no chips. The message is the one shown
	// under the field, so the browser's bubble and the page say the same.
	$effect(() => {
		if (!input) return;
		input.setCustomValidity(text.trim() && message ? message : '');
	});

	// A chip changes no field the person typed in, and a form's listeners learn
	// of changes from `input` events bubbling up to them.
	async function changed() {
		await tick();
		// Gone when the change was the blur of a page being left.
		root?.dispatchEvent(new Event('input', { bubbles: true }));
	}

	/**
	 * Turns what is in the field into chips and leaves only what could not be
	 * one: parsed as the server parses a pasted list, so a mail client's
	 * `"Doe, Jane" <jane@acme.example>` is one address.
	 */
	function commit(raw: string) {
		const left: string[] = [];
		let next: typeof problem = null;
		const added: string[] = [];

		// What stays in the field stays as it was typed; only a chip is lowercased.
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
			onadd?.(added);
			status = m.admin_address_added({ addresses: added.join(', ') });
			changed();
		}
		return left.length === 0;
	}

	function pick(email: string) {
		commit(email);
		input?.focus();
	}

	async function remove(address: string) {
		const index = addresses.indexOf(address);
		const neighbour = addresses[index + 1] ?? addresses[index - 1];
		addresses = addresses.filter((other) => other !== address);
		if (selected === address) selected = null;
		armed = false;
		status = m.admin_address_removed({ address });
		await changed();
		// The button pressed is gone; focus stays with the field rather than
		// falling to the page's body.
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
				// Inside a form: Escape closes the list and does nothing else.
				if (!open) return;
				event.preventDefault();
				dismissed = true;
				active = -1;
				return;
			case 'Enter':
				// Never the form's implicit submit: Enter here means "this address".
				event.preventDefault();
				if (open && active >= 0) pick(matches[active]!.email);
				else if (value) commit(value);
				return;
			case 'Tab':
				// Takes the highlighted suggestion or what was typed, and moves on as
				// usual either way: an entry that is not an address keeps its message
				// and holds the send back, so there is no need to hold focus too.
				if (open && active >= 0) commit(matches[active]!.email);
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

	/**
	 * A comma, a semicolon or a space ends an address. Read from what arrived in
	 * the field rather than from the key pressed: a phone's keyboard and an
	 * input method insert text without a key anybody could match.
	 */
	function typed(event: Event & { currentTarget: HTMLInputElement }) {
		const value = event.currentTarget.value;
		problem = null;
		dismissed = false;
		active = -1;
		armed = false;

		const ended = /^(.*[,;\s])([^,;\s]*)$/s.exec(value);
		if (!ended) return;
		// Only an entry with an `@` is ended by it: "Ada Lovelace" is a search
		// for a name, and its space is part of it.
		const before = /([^,;\s]*)[,;\s]+$/.exec(ended[1]!)?.[1] ?? '';
		if (!before.includes('@')) return;
		const rest = ended[2]!;
		commit(ended[1]!);
		// What could not be a chip stays, still ended, so typing goes on after it.
		text = !text ? rest : rest ? `${text}, ${rest}` : `${text} `;
	}

	function paste(event: ClipboardEvent) {
		const pasted = event.clipboardData?.getData('text') ?? '';
		if (!pasted) return;
		event.preventDefault();
		commit(`${text}, ${pasted}`);
	}

	// A form reset (the page's answer to a send) empties the field; the chips
	// are state, not fields, so they are emptied with it.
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

<div bind:this={root} class="grid gap-1.5">
	<label for="{uid}-input" class="text-sm font-medium text-ink">{label}</label>

	<div class="relative">
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<!-- The box looks like one field, so a click on its empty part goes where
		     typing goes; the keyboard reaches the input directly. Its width is
		     contained, so a long address truncates in its chip rather than
		     widening every grid around the field past a phone's screen. -->
		<div
			class="flex min-h-9 flex-wrap [contain:inline-size] items-center gap-1.5 rounded-lg border bg-panel px-1.5 py-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent {problem
				? 'border-danger'
				: 'border-line-strong'}"
			onclick={(event) => {
				if (event.target === event.currentTarget) input?.focus();
			}}
		>
			{#each addresses as address, index (address)}
				{@const person = chipName?.(address) ?? ''}
				<span
					data-testid="{testId}-chip"
					data-address={address}
					class="inline-flex max-w-full items-center rounded-full border bg-panel-muted text-sm {armed &&
					index === addresses.length - 1
						? 'border-accent ring-2 ring-accent'
						: 'border-line'}"
				>
					{#if details}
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
					{:else}
						<span class="truncate py-0.5 pr-1 pl-2.5 text-ink">{address}</span>
					{/if}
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
					{@render fields?.(address)}
				</span>
			{/each}

			<input
				bind:this={input}
				bind:value={text}
				id="{uid}-input"
				type={enhanced ? 'text' : 'email'}
				inputmode="email"
				name={textName}
				multiple={!enhanced}
				required={addresses.length === 0}
				autocomplete="off"
				spellcheck="false"
				placeholder={addresses.length === 0 ? placeholder : undefined}
				data-testid={testId}
				class="h-7 min-w-48 flex-1 bg-transparent px-1.5 text-base text-ink placeholder:text-ink-faint focus-visible:outline-none"
				aria-invalid={problem?.kind === 'invalid' || problem?.kind === 'max' || undefined}
				aria-describedby="{uid}-hint{message ? ` ${uid}-problem` : ''}"
				role={enhanced ? 'combobox' : undefined}
				aria-autocomplete={enhanced ? 'list' : undefined}
				aria-expanded={enhanced ? open : undefined}
				aria-controls={enhanced ? `${uid}-list` : undefined}
				aria-activedescendant={open && active >= 0 ? `${uid}-option-${active}` : undefined}
				onkeydown={keydown}
				oninput={typed}
				onpaste={paste}
				onfocus={() => (focused = true)}
				onblur={() => {
					focused = false;
					active = -1;
					// Clicking away keeps what was typed: as a chip if it is an address.
					if (text.trim()) commit(text);
				}}
			/>
		</div>

		{#if enhanced}
			<!-- Always in the tree, so `aria-controls` names an element that exists;
		     hidden while it offers nothing. -->
			<ul
				id="{uid}-list"
				role="listbox"
				aria-label={m.admin_address_suggestions()}
				hidden={!open}
				class="absolute inset-x-0 top-full z-20 mt-1 grid max-h-60 gap-0.5 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-md"
			>
				{#each matches as person, index (person.email)}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<!-- The keyboard picks through the combobox's `aria-activedescendant`. -->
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

	<span id="{uid}-hint" class="text-sm text-ink-muted">{enhanced ? hint : plainHint}</span>
	{#if message}
		<span id="{uid}-problem" data-testid="{testId}-problem" class="text-sm text-danger">
			{message}
		</span>
	{/if}
	<p class="sr-only" aria-live="polite">{status}</p>

	{#if details && selected && addresses.includes(selected)}
		{@const address = selected}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<!-- Escape anywhere in the editor closes it and returns to its chip. -->
		<div
			id="{uid}-details"
			role="group"
			aria-labelledby="{uid}-details-title"
			data-testid="{testId}-details"
			class="mt-1 grid gap-3 rounded-lg border border-line bg-panel-muted p-3"
			onkeydown={(event) => {
				if (event.key !== 'Escape') return;
				event.preventDefault();
				close();
			}}
		>
			<p id="{uid}-details-title" class="text-sm font-medium text-ink">
				{detailsLabel?.(address) ?? address}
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
