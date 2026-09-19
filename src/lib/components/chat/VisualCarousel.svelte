<script lang="ts">
	import { collectVisualHistory } from '$lib/utils/visualHistory';
	import {
		VISUAL_CAROUSEL_DEFAULT_HEIGHT,
		VISUAL_CAROUSEL_MIN_HEIGHT,
		clampVisualCarouselHeight,
		readVisualCarouselHeight,
		visualCarouselDocument
	} from '$lib/utils/visualCarousel';
	import Markdown from './Messages/Markdown.svelte';

	export let history: any;
	export let chatId = '';

	let selected = '';
	let followLatest = true;
	let previousChat = '';
	let collapsed = false;
	let height = VISUAL_CAROUSEL_DEFAULT_HEIGHT;
	let resizePointerId: number | null = null;
	let resizeStartY = 0;
	let resizeStartHeight = height;

	const storageKey = (id: string) => `visual-slide-position:${id}`;
	const maximumHeight = () =>
		Math.max(
			VISUAL_CAROUSEL_MIN_HEIGHT,
			Math.floor((typeof window === 'undefined' ? 800 : window.innerHeight) * 0.8)
		);

	$: slides = collectVisualHistory(history);
	$: if (chatId !== previousChat) {
		previousChat = chatId;
		selected = '';
		followLatest = true;
		height = readVisualCarouselHeight(chatId);

		if (typeof localStorage !== 'undefined' && chatId) {
			try {
				const saved = JSON.parse(localStorage.getItem(storageKey(chatId)) ?? 'null');
				if (saved && typeof saved.selected === 'string') {
					selected = saved.selected;
					followLatest = saved.followLatest !== false;
				}
			} catch {
				// Storage is optional in private or quota-limited browsers.
			}
		}
	}

	$: if (slides.length && (followLatest || !slides.some((slide) => slide.id === selected))) {
		selected = slides[slides.length - 1].id;
	}

	$: index = slides.findIndex((slide) => slide.id === selected);
	$: slide = slides[index];

	$: if (chatId && selected && typeof localStorage !== 'undefined') {
		try {
			localStorage.setItem(storageKey(chatId), JSON.stringify({ selected, followLatest }));
		} catch {}
	}

	function move(delta: number) {
		const next = slides[index + delta];
		if (next) {
			selected = next.id;
			followLatest = false;
		}
	}

	function persistHeight() {
		if (!chatId || typeof localStorage === 'undefined') return;

		try {
			localStorage.setItem(`visual-slide-size:${chatId}`, JSON.stringify({ height }));
		} catch {
			// Storage is optional in private or quota-limited browsers.
		}
	}

	function updateHeight(nextHeight: number) {
		height = clampVisualCarouselHeight(
			nextHeight,
			typeof window === 'undefined' ? 800 : window.innerHeight
		);
		persistHeight();
	}

	function startResize(event: PointerEvent) {
		event.preventDefault();
		resizePointerId = event.pointerId;
		resizeStartY = event.clientY;
		resizeStartHeight = height;
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	function resize(event: PointerEvent) {
		if (event.pointerId !== resizePointerId) return;
		height = clampVisualCarouselHeight(
			resizeStartHeight + event.clientY - resizeStartY,
			typeof window === 'undefined' ? 800 : window.innerHeight
		);
	}

	function finishResize(event: PointerEvent) {
		if (event.pointerId !== resizePointerId) return;
		resizePointerId = null;
		persistHeight();
	}
</script>

<svelte:window
	on:resize={() => {
		height = clampVisualCarouselHeight(height, window.innerHeight);
	}}
/>

{#if slide}
	<section
		aria-label="Visual slides"
		style={collapsed ? '' : `height:${height}px`}
		class="relative z-20 flex shrink-0 flex-col bg-gray-900 text-gray-100"
	>
		<div class="flex h-11 shrink-0 items-center gap-2 border-b border-gray-800 px-3 text-sm">
			<button
				aria-label="Previous slide"
				disabled={index <= 0}
				on:click={() => move(-1)}
				class="px-2 disabled:opacity-30">Previous</button
			>
			<span aria-live="polite">{index + 1} / {slides.length}</span>
			<button
				aria-label="Next slide"
				disabled={index >= slides.length - 1}
				on:click={() => move(1)}
				class="px-2 disabled:opacity-30">Next</button
			>
			<strong class="min-w-0 flex-1 truncate">{slide.title}</strong>
			<button
				on:click={() => {
					followLatest = true;
				}}
				class="px-2">Latest</button
			>
			<button aria-expanded={!collapsed} on:click={() => (collapsed = !collapsed)}>
				{collapsed ? 'Show' : 'Hide'}
			</button>
		</div>

		{#if !collapsed}
			<div class="min-h-0 flex-1 overflow-auto px-4 py-3">
				{#if slide.format === 'html' || slide.format === 'svg'}
					<iframe
						title={slide.title}
						sandbox=""
						srcdoc={visualCarouselDocument(slide.text)}
						class="w-full h-full border-0 bg-gray-900"
					></iframe>
				{:else}
					<Markdown id={`slide-${selected}`} content={slide.text} done={true} />
				{/if}
			</div>

			<div
				role="separator"
				aria-orientation="horizontal"
				aria-label="Resize visual area"
				aria-valuemin={VISUAL_CAROUSEL_MIN_HEIGHT}
				aria-valuemax={maximumHeight()}
				aria-valuenow={height}
				tabindex="0"
				class="group relative z-30 h-3 shrink-0 cursor-row-resize border-b border-gray-800 bg-gray-900 focus:outline-none focus-visible:bg-gray-800"
				on:pointerdown={startResize}
				on:pointermove={resize}
				on:pointerup={finishResize}
				on:pointercancel={finishResize}
				on:keydown={(event) => {
					const step = event.shiftKey ? 48 : 16;
					if (event.key === 'ArrowUp') {
						event.preventDefault();
						updateHeight(height + step);
					} else if (event.key === 'ArrowDown') {
						event.preventDefault();
						updateHeight(height - step);
					} else if (event.key === 'Home') {
						event.preventDefault();
						updateHeight(VISUAL_CAROUSEL_MIN_HEIGHT);
					} else if (event.key === 'End') {
						event.preventDefault();
						updateHeight(maximumHeight());
					}
				}}
			>
				<div
					class="pointer-events-none absolute left-1/2 top-1/2 h-0.5 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gray-600 group-hover:bg-gray-400"
				></div>
			</div>
		{/if}
	</section>
{/if}
