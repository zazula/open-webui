import { extractVisualSlides, type VisualSlide } from '$lib/utils/voiceProtocol';
import { getOutputText } from '$lib/components/chat/Messages/structuredOutput';

export const collectVisualHistory = (history: any): VisualSlide[] => {
	const chain: any[] = [];
	const seen = new Set<string>();
	let id = history?.currentId;

	while (id && !seen.has(id) && history?.messages?.[id]) {
		seen.add(id);
		const message = history.messages[id];
		chain.unshift(message);
		id = message.parentId;
	}

	return chain.flatMap((message) => {
		if (message.role !== 'assistant') return [];

		const outputSlides = extractVisualSlides(getOutputText(message.output));
		const slides = outputSlides.length ? outputSlides : extractVisualSlides(message.content);
		return slides.map((slide) => ({ ...slide, id: `${message.id}:${slide.id}` }));
	});
};
