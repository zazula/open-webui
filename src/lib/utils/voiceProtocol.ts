export const VOICE_RESPONSE_CHANNELS = ['both', 'display', 'voice'] as const;

export type VoiceResponseChannel = (typeof VOICE_RESPONSE_CHANNELS)[number];

export type VoiceProtocolPart =
	| {
			type?: 'voice' | 'display' | 'preview' | 'details' | 'reasoning' | string;
			channel?: 'voice' | 'display' | 'preview' | 'details' | 'reasoning' | string;
			text?: unknown;
			display?: unknown;
			voice?: unknown;
			preview?: unknown;
			reasoning?: unknown;
			format?: unknown;
			title?: unknown;
			details?: unknown;
			open?: unknown;
	  }
	| string;

export type VoiceProtocolContent =
	| string
	| {
			display?: unknown;
			voice?: unknown;
	  }
	| VoiceProtocolPart[]
	| null
	| undefined;

export type VoiceProtocolPlan = {
	requestedChannel: VoiceResponseChannel;
	hasStructuredContent: boolean;
	rawDisplayText: string | null;
	rawVoiceText: string | null;
	rawPreviewText: string | null;
	rawDetailsText: string | null;
	displayText: string | null;
	voiceText: string | null;
	// Each item is a complete structured voice record, retained separately so
	// streaming TTS can preserve record ordering and safely deduplicate repeats.
	voiceEntries?: string[];
};

export type VoiceProtocolDisplayResolution = {
	displayText: string;
	shouldUseStructuredStreamDisplay: boolean;
	usedCompletedFallback: boolean;
};

export type VisualSlide = { id: string; title: string; format: string; text: string };

// Only complete records become slides; incomplete streamed HTML must never execute.
export const extractVisualSlides = (content: VoiceProtocolContent): VisualSlide[] => {
	let parts: VoiceProtocolPart[] = [];
	if (Array.isArray(content)) parts = content;
	else if (typeof content === 'string') {
		parts = extractJsonArrayFromString(content) ?? extractPartialJsonArrayFromString(content) ?? [];
		if (!parts.length) {
			const record = extractJsonObjectFromString(content);
			if (record) parts = [record];
		}
	}

	const wrapped = extractResponseMessageText(parts);
	if (wrapped) return extractVisualSlides(wrapped);

	return parts.flatMap((part, index) => {
		if (!isRecord(part)) return [];

		const legacy = extractLegacyPartChannelAndText(part);
		const channel = normalizePartChannel(part.channel ?? part.type) ?? legacy?.channel;
		if (channel !== 'preview') return [];

		const text = extractStructuredPartText(part) ?? legacy?.text;
		if (!text) return [];

		return [
			{
				id: String(index),
				title: toOptionalText(part.title) ?? 'Visual',
				format: typeof part.format === 'string' ? part.format.toLowerCase() : 'markdown',
				text
			}
		];
	});
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const toOptionalText = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value : null;

const extractFencedJsonCandidates = (content: string) =>
	[
		content
			.trim()
			.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
			?.trim(),
		content
			.trim()
			.match(/^```\s*([\s\S]*?)\s*```$/)?.[1]
			?.trim()
	].filter((value): value is string => typeof value === 'string' && value.length > 0);

const looksLikeStructuredTransport = (content: string) => {
	const trimmed = content.trim();
	const firstArrayIndex = trimmed.indexOf('[');
	const firstObjectIndex = trimmed.indexOf('{');
	const candidates = [trimmed, ...extractFencedJsonCandidates(trimmed)].filter(
		(value): value is string => typeof value === 'string' && value.length > 0
	);
	if (firstArrayIndex >= 0) {
		candidates.push(trimmed.slice(firstArrayIndex));
	}
	if (firstObjectIndex >= 0) {
		candidates.push(trimmed.slice(firstObjectIndex));
	}

	return candidates.some((candidate) => {
		const normalized = candidate.trim();
		if (!normalized.startsWith('[') && !normalized.startsWith('{')) {
			return false;
		}

		return /"(?:type|channel)"\s*:/.test(normalized);
	});
};

const normalizePartChannel = (
	value: unknown
): VoiceResponseChannel | 'preview' | 'details' | 'reasoning' | null => {
	if (typeof value !== 'string') return null;
	const normalized = value.trim().toLowerCase();
	if (
		normalized === 'display' ||
		normalized === 'voice' ||
		normalized === 'preview' ||
		normalized === 'details' ||
		normalized === 'reasoning'
	) {
		return normalized;
	}
	return null;
};

const extractStructuredPartText = (part: VoiceProtocolPart) => {
	if (typeof part === 'string') {
		return toOptionalText(part);
	}

	if (!part || typeof part !== 'object') return null;
	const rawText =
		toOptionalText(part.text) ?? toOptionalText((part as Record<string, unknown>).details);
	return rawText;
};

const extractLegacyPartChannelAndText = (
	part: Extract<VoiceProtocolPart, object>
): { channel: VoiceResponseChannel | 'preview' | 'reasoning'; text: string } | null => {
	const displayText = toOptionalText(part.display);
	if (displayText) return { channel: 'display', text: displayText };

	const voiceText = toOptionalText(part.voice);
	if (voiceText) return { channel: 'voice', text: voiceText };

	const previewText = toOptionalText(part.preview);
	if (previewText) return { channel: 'preview', text: previewText };

	const reasoningText = toOptionalText(part.reasoning);
	if (reasoningText) return { channel: 'reasoning', text: reasoningText };

	return null;
};

const stringifyPreviewPart = (part: Extract<VoiceProtocolPart, object>) => {
	const format =
		typeof part.format === 'string' && part.format.trim() !== ''
			? part.format.trim().toLowerCase()
			: '';
	const text = extractStructuredPartText(part) ?? '';
	if (!text) return null;

	if (format === 'svg' || format === 'html' || format === 'markdown') {
		return `\n\`\`\`${format}\n${text}\n\`\`\``;
	}

	return `\n\`\`\`\n${text}\n\`\`\``;
};

const stringifyDetailsPart = (part: Extract<VoiceProtocolPart, object>) => {
	const text = extractStructuredPartText(part) ?? '';
	if (!text) return null;
	const title = toOptionalText(part.title) ?? 'Details';
	const openAttr = part.open === true ? ' open' : '';
	return `<details${openAttr}>\n<summary>${title}</summary>\n${text}\n</details>`;
};

const buildPreviewText = (parts: VoiceProtocolPart[]) =>
	parts
		.map((part) => {
			if (typeof part === 'string' || !part || typeof part !== 'object') return null;
			const channel = normalizePartChannel(part.channel ?? part.type);
			if (channel !== 'preview') return null;
			return stringifyPreviewPart(part);
		})
		.filter((part): part is string => typeof part === 'string' && part.length > 0)
		.join('\n')
		.trim() || null;

const buildDetailsText = (parts: VoiceProtocolPart[]) =>
	parts
		.map((part) => {
			if (typeof part === 'string' || !part || typeof part !== 'object') return null;
			const channel = normalizePartChannel(part.channel ?? part.type);
			if (channel !== 'details') return null;
			return stringifyDetailsPart(part);
		})
		.filter((part): part is string => typeof part === 'string' && part.length > 0)
		.join('\n')
		.trim() || null;

const buildStructuredPartTexts = (parts: VoiceProtocolPart[]) => {
	const displayParts: string[] = [];
	const voiceParts: string[] = [];

	for (const part of parts) {
		if (typeof part === 'string') {
			displayParts.push(part);
			continue;
		}

		if (!part || typeof part !== 'object') continue;
		const legacy = extractLegacyPartChannelAndText(part);
		const channel = normalizePartChannel(part.channel ?? part.type) ?? legacy?.channel ?? null;
		const text = extractStructuredPartText(part) ?? legacy?.text ?? null;
		if (!channel || !text) continue;

		if (channel === 'voice') {
			voiceParts.push(text);
		} else if (channel === 'display') {
			displayParts.push(text);
		} else if (channel === 'preview') {
			const previewBlock = stringifyPreviewPart(part);
			if (previewBlock) {
				displayParts.push(previewBlock);
			}
		} else if (channel === 'details') {
			const detailsBlock = stringifyDetailsPart(part);
			if (detailsBlock) {
				displayParts.push(detailsBlock);
			}
		}
	}

	return {
		displayText: displayParts.join('\n').trim() || null,
		voiceText: voiceParts.join(' ').trim() || null,
		voiceEntries: voiceParts
	};
};

export const extractResponseMessageText = (content: unknown): string | null => {
	const items = Array.isArray(content) ? content : [content];
	const textParts: string[] = [];

	for (const item of items) {
		if (!isRecord(item) || item.type !== 'message' || !Array.isArray(item.content)) continue;

		for (const contentPart of item.content) {
			if (!isRecord(contentPart)) continue;
			const text = toOptionalText(contentPart.text);
			if (text) textParts.push(text);
		}
	}

	return textParts.join('\n').trim() || null;
};

const extractConcatenatedJsonArrays = (content: string): VoiceProtocolPart[] | null => {
	const normalized = content.trim();
	if (!normalized.startsWith('[')) return null;

	const parts: VoiceProtocolPart[] = [];
	let start = 0;

	while (start < normalized.length) {
		while (start < normalized.length && /\s/.test(normalized[start])) {
			start += 1;
		}

		if (start >= normalized.length) break;
		if (normalized[start] !== '[') return null;

		let inString = false;
		let escaped = false;
		let squareDepth = 0;
		let arrayEnd = -1;

		for (let i = start; i < normalized.length; i += 1) {
			const ch = normalized[i];

			if (inString) {
				if (escaped) {
					escaped = false;
					continue;
				}

				if (ch === '\\') {
					escaped = true;
					continue;
				}

				if (ch === '"') {
					inString = false;
				}
				continue;
			}

			if (ch === '"') {
				inString = true;
				continue;
			}

			if (ch === '[') {
				squareDepth += 1;
				continue;
			}

			if (ch === ']') {
				squareDepth -= 1;
				if (squareDepth === 0) {
					arrayEnd = i;
					break;
				}
			}
		}

		if (arrayEnd < 0) return null;

		try {
			const parsed = JSON.parse(normalized.slice(start, arrayEnd + 1));
			if (!Array.isArray(parsed)) return null;
			parts.push(...(parsed as VoiceProtocolPart[]));
		} catch {
			return null;
		}

		start = arrayEnd + 1;
	}

	return parts.length > 0 ? parts : null;
};

const extractJsonArrayFromString = (content: string): VoiceProtocolPart[] | null => {
	const trimmed = content.trim();

	const fencedCandidates = extractFencedJsonCandidates(trimmed);

	const candidates = [
		trimmed,
		...fencedCandidates,
		trimmed.startsWith('[') ? null : trimmed.match(/\[[\s\S]*\]/)?.[0]?.trim()
	].filter((value): value is string => typeof value === 'string' && value.length > 0);

	for (const candidate of candidates) {
		const concatenatedArrays = extractConcatenatedJsonArrays(candidate);
		if (concatenatedArrays) {
			return concatenatedArrays;
		}

		try {
			const parsed = JSON.parse(candidate);
			if (Array.isArray(parsed)) {
				return parsed as VoiceProtocolPart[];
			}
		} catch {}
	}

	return null;
};

const extractPartialConcatenatedJsonArrays = (content: string): VoiceProtocolPart[] | null => {
	const normalized = content.trim();
	if (!normalized.startsWith('[')) return null;

	const parts: VoiceProtocolPart[] = [];
	let start = 0;

	while (start < normalized.length) {
		while (start < normalized.length && /\s/.test(normalized[start])) {
			start += 1;
		}

		if (start >= normalized.length) break;
		if (normalized[start] !== '[') return parts.length > 0 ? parts : null;

		let inString = false;
		let escaped = false;
		let squareDepth = 0;
		let curlyDepth = 0;
		let topLevelString = false;
		let lastItemEnd = -1;
		let arrayEnd = -1;

		for (let i = start; i < normalized.length; i += 1) {
			const ch = normalized[i];

			if (inString) {
				if (escaped) {
					escaped = false;
					continue;
				}

				if (ch === '\\') {
					escaped = true;
					continue;
				}

				if (ch === '"') {
					inString = false;
					if (topLevelString && squareDepth === 1 && curlyDepth === 0) {
						lastItemEnd = i;
						topLevelString = false;
					}
				}
				continue;
			}

			if (ch === '"') {
				inString = true;
				topLevelString = squareDepth === 1 && curlyDepth === 0;
				continue;
			}

			if (ch === '[') {
				squareDepth += 1;
				continue;
			}

			if (ch === ']') {
				squareDepth -= 1;
				if (squareDepth === 0) {
					arrayEnd = i;
					break;
				}
				continue;
			}

			if (ch === '{') {
				curlyDepth += 1;
				continue;
			}

			if (ch === '}') {
				curlyDepth = Math.max(0, curlyDepth - 1);
				if (squareDepth === 1 && curlyDepth === 0) {
					lastItemEnd = i;
				}
			}
		}

		if (arrayEnd >= 0) {
			try {
				const parsed = JSON.parse(normalized.slice(start, arrayEnd + 1));
				if (!Array.isArray(parsed)) return parts.length > 0 ? parts : null;
				parts.push(...(parsed as VoiceProtocolPart[]));
			} catch {
				return parts.length > 0 ? parts : null;
			}

			start = arrayEnd + 1;
			continue;
		}

		if (lastItemEnd >= 0) {
			const partialCandidate = `${normalized.slice(start, lastItemEnd + 1).trimEnd()}]`;
			try {
				const parsed = JSON.parse(partialCandidate);
				if (Array.isArray(parsed)) {
					parts.push(...(parsed as VoiceProtocolPart[]));
				}
			} catch {}
		}

		return parts.length > 0 ? parts : null;
	}

	return parts.length > 0 ? parts : null;
};

const extractPartialJsonArrayFromString = (content: string): VoiceProtocolPart[] | null => {
	const trimmed = content.trim();
	const firstArrayIndex = trimmed.indexOf('[');

	const candidates = [
		trimmed,
		...extractFencedJsonCandidates(trimmed),
		firstArrayIndex >= 0 ? trimmed.slice(firstArrayIndex) : null
	].filter((value): value is string => typeof value === 'string' && value.length > 0);

	for (const candidate of candidates) {
		const concatenatedArrays = extractPartialConcatenatedJsonArrays(candidate);
		if (concatenatedArrays) {
			return concatenatedArrays;
		}

		const normalized = candidate.trim();
		if (!normalized.startsWith('[')) {
			continue;
		}

		let inString = false;
		let escaped = false;
		let squareDepth = 0;
		let curlyDepth = 0;
		let topLevelString = false;
		let lastItemEnd = -1;

		for (let i = 0; i < normalized.length; i += 1) {
			const ch = normalized[i];

			if (inString) {
				if (escaped) {
					escaped = false;
					continue;
				}

				if (ch === '\\') {
					escaped = true;
					continue;
				}

				if (ch === '"') {
					inString = false;
					if (topLevelString && squareDepth === 1 && curlyDepth === 0) {
						lastItemEnd = i;
						topLevelString = false;
					}
				}
				continue;
			}

			if (ch === '"') {
				inString = true;
				topLevelString = squareDepth === 1 && curlyDepth === 0;
				continue;
			}

			if (ch === '[') {
				squareDepth += 1;
				continue;
			}

			if (ch === ']') {
				squareDepth = Math.max(0, squareDepth - 1);
				continue;
			}

			if (ch === '{') {
				curlyDepth += 1;
				continue;
			}

			if (ch === '}') {
				curlyDepth = Math.max(0, curlyDepth - 1);
				if (squareDepth === 1 && curlyDepth === 0) {
					lastItemEnd = i;
				}
			}
		}

		if (lastItemEnd < 0) {
			continue;
		}

		const partialCandidate = `${normalized.slice(0, lastItemEnd + 1).trimEnd()}]`;
		try {
			const parsed = JSON.parse(partialCandidate);
			if (Array.isArray(parsed)) {
				return parsed as VoiceProtocolPart[];
			}
		} catch {}
	}

	return null;
};

const extractJsonObjectFromString = (content: string): Record<string, unknown> | null => {
	const trimmed = content.trim();

	const fencedCandidates = extractFencedJsonCandidates(trimmed);

	const candidates = [
		trimmed,
		...fencedCandidates,
		trimmed.match(/\{[\s\S]*\}/)?.[0]?.trim()
	].filter((value): value is string => typeof value === 'string' && value.length > 0);

	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate);
			if (isRecord(parsed)) {
				return parsed;
			}
		} catch {}
	}

	return null;
};

const buildStructuredRecordTexts = (content: Record<string, unknown>) => {
	const channel = normalizePartChannel(content.channel ?? content.type);
	const text = toOptionalText(content.text);

	if (!channel || !text) return null;

	return buildStructuredPartTexts([content as VoiceProtocolPart]);
};

const looksLikeRawStructuredTransportText = (value = '') => {
	const trimmed = value.trim();
	if (!trimmed) return false;

	return (
		(trimmed.startsWith('[') || trimmed.startsWith('{') || trimmed.startsWith('```json')) &&
		trimmed.includes('"type"')
	);
};

export const normalizeVoiceResponseChannel = (value: unknown): VoiceResponseChannel =>
	VOICE_RESPONSE_CHANNELS.includes(value as VoiceResponseChannel)
		? (value as VoiceResponseChannel)
		: 'both';

export const planVoiceProtocolContent = (
	content: VoiceProtocolContent,
	requestedChannel: unknown = 'both'
): VoiceProtocolPlan => {
	const normalizedChannel = normalizeVoiceResponseChannel(requestedChannel);

	if (typeof content === 'string') {
		const structuredObject = extractJsonObjectFromString(content);
		if (structuredObject) {
			const responseMessageText = extractResponseMessageText(structuredObject);
			if (responseMessageText) {
				return planVoiceProtocolContent(responseMessageText, normalizedChannel);
			}

			const structured = buildStructuredRecordTexts(structuredObject);
			if (structured) {
				return {
					requestedChannel: normalizedChannel,
					hasStructuredContent: true,
					rawDisplayText: structured.displayText,
					rawVoiceText: structured.voiceText,
					rawPreviewText: null,
					rawDetailsText: null,
					displayText: normalizedChannel === 'voice' ? null : structured.displayText,
					voiceText: normalizedChannel === 'display' ? null : structured.voiceText,
					voiceEntries: normalizedChannel === 'display' ? [] : structured.voiceEntries
				};
			}
		}

		const structuredArray = extractJsonArrayFromString(content);
		if (structuredArray) {
			const responseMessageText = extractResponseMessageText(structuredArray);
			if (responseMessageText) {
				return planVoiceProtocolContent(responseMessageText, normalizedChannel);
			}

			const structured = buildStructuredPartTexts(structuredArray);
			return {
				requestedChannel: normalizedChannel,
				hasStructuredContent: true,
				rawDisplayText: structured.displayText,
				rawVoiceText: structured.voiceText,
				rawPreviewText: buildPreviewText(structuredArray),
				rawDetailsText: buildDetailsText(structuredArray),
				displayText: normalizedChannel === 'voice' ? null : structured.displayText,
				voiceText: normalizedChannel === 'display' ? null : structured.voiceText,
				voiceEntries: normalizedChannel === 'display' ? [] : structured.voiceEntries
			};
		}

		const partialStructuredArray = extractPartialJsonArrayFromString(content);
		if (partialStructuredArray) {
			const structured = buildStructuredPartTexts(partialStructuredArray);
			return {
				requestedChannel: normalizedChannel,
				hasStructuredContent: true,
				rawDisplayText: structured.displayText,
				rawVoiceText: structured.voiceText,
				rawPreviewText: buildPreviewText(partialStructuredArray),
				rawDetailsText: buildDetailsText(partialStructuredArray),
				displayText: normalizedChannel === 'voice' ? null : structured.displayText,
				voiceText: normalizedChannel === 'display' ? null : structured.voiceText,
				voiceEntries: normalizedChannel === 'display' ? [] : structured.voiceEntries
			};
		}

		if (looksLikeStructuredTransport(content)) {
			return {
				requestedChannel: normalizedChannel,
				hasStructuredContent: true,
				rawDisplayText: null,
				rawVoiceText: null,
				rawPreviewText: null,
				rawDetailsText: null,
				displayText: null,
				voiceText: null,
				voiceEntries: []
			};
		}

		const text = toOptionalText(content);
		const voiceChunks: string[] = [];
		let inSpeak = false;

		for (const line of content.split('\n')) {
			const opener = line.match(/^>\s*🔊\s+(.*)$/);
			if (opener) {
				inSpeak = true;
				voiceChunks.push(opener[1].trim());
				continue;
			}

			if (inSpeak) {
				const continuation = line.match(/^>\s*(.*)$/);
				if (continuation) {
					voiceChunks.push(continuation[1].trim());
				} else {
					inSpeak = false;
				}
			}
		}

		const voiceContent = voiceChunks.filter(Boolean).join(' ');

		return {
			requestedChannel: normalizedChannel,
			hasStructuredContent: false,
			rawDisplayText: text,
			rawVoiceText: voiceContent,
			rawPreviewText: null,
			rawDetailsText: null,
			displayText: normalizedChannel === 'voice' ? null : text,
			voiceText: normalizedChannel === 'display' ? null : voiceContent,
			voiceEntries: []
		};
	}

	if (isRecord(content)) {
		const rawDisplayText = toOptionalText(content.display);
		const rawVoiceText = toOptionalText(content.voice);

		return {
			requestedChannel: normalizedChannel,
			hasStructuredContent: true,
			rawDisplayText,
			rawVoiceText,
			rawPreviewText: null,
			rawDetailsText: null,
			displayText: normalizedChannel === 'voice' ? null : rawDisplayText,
			voiceText: normalizedChannel === 'display' ? null : rawVoiceText,
			voiceEntries: normalizedChannel === 'display' || !rawVoiceText ? [] : [rawVoiceText]
		};
	}

	if (Array.isArray(content)) {
		const responseMessageText = extractResponseMessageText(content);
		if (responseMessageText) {
			return planVoiceProtocolContent(responseMessageText, normalizedChannel);
		}

		const structured = buildStructuredPartTexts(content);
		const rawPreviewText = buildPreviewText(content);

		return {
			requestedChannel: normalizedChannel,
			hasStructuredContent: true,
			rawDisplayText: structured.displayText,
			rawVoiceText: structured.voiceText,
			rawPreviewText,
			rawDetailsText: buildDetailsText(content),
			displayText: normalizedChannel === 'voice' ? null : structured.displayText,
			voiceText: normalizedChannel === 'display' ? null : structured.voiceText,
			voiceEntries: normalizedChannel === 'display' ? [] : structured.voiceEntries
		};
	}

	return {
		requestedChannel: normalizedChannel,
		hasStructuredContent: false,
		rawDisplayText: null,
		rawVoiceText: null,
		rawPreviewText: null,
		rawDetailsText: null,
		displayText: null,
		voiceText: null,
		voiceEntries: []
	};
};

export const planResponseOutputChannels = (
	output: unknown,
	requestedChannel: unknown = 'both'
): VoiceProtocolPlan | null => {
	const outputText = extractResponseMessageText(output);
	return outputText ? planVoiceProtocolContent(outputText, requestedChannel) : null;
};

export const getDisplayableVoiceProtocolText = (
	content: VoiceProtocolContent,
	requestedChannel: unknown = 'both'
) => {
	const plan = planVoiceProtocolContent(content, requestedChannel);

	if (plan.hasStructuredContent) {
		const hasCompleteStructuredContent =
			typeof content === 'string'
				? Boolean(extractJsonObjectFromString(content) || extractJsonArrayFromString(content))
				: Boolean(content);
		return plan.displayText ?? (hasCompleteStructuredContent ? (plan.voiceText ?? '') : '');
	}

	return plan.displayText ?? '';
};

export const resolveVoiceProtocolDisplayText = ({
	serializedOutputContent,
	rawMessageContent,
	bufferedDisplayText,
	channelPlan,
	done
}: {
	serializedOutputContent: string;
	rawMessageContent: string;
	bufferedDisplayText: string;
	channelPlan: VoiceProtocolPlan;
	done?: boolean;
}): VoiceProtocolDisplayResolution => {
	const hasParsedDisplayText = bufferedDisplayText.trim().length > 0;
	const parsedRawMessageContent =
		extractJsonObjectFromString(rawMessageContent) ?? extractJsonArrayFromString(rawMessageContent);
	const parsedSerializedOutputContent =
		extractJsonObjectFromString(serializedOutputContent) ??
		extractJsonArrayFromString(serializedOutputContent);
	const responseMessageText =
		extractResponseMessageText(parsedRawMessageContent) ??
		extractResponseMessageText(parsedSerializedOutputContent);
	const completedStructuredTransportContent =
		responseMessageText || rawMessageContent || serializedOutputContent;
	const hasRawStructuredTransport =
		looksLikeRawStructuredTransportText(serializedOutputContent) ||
		looksLikeRawStructuredTransportText(rawMessageContent);
	const hasCompletedParsedStructuredTransport =
		done === true &&
		channelPlan.hasStructuredContent &&
		Boolean(
			extractJsonObjectFromString(completedStructuredTransportContent) ||
			extractJsonArrayFromString(completedStructuredTransportContent)
		);
	const shouldUseStructuredStreamDisplay =
		channelPlan.hasStructuredContent &&
		hasRawStructuredTransport &&
		(!done || hasParsedDisplayText || hasCompletedParsedStructuredTransport);
	const structuredDisplayText =
		bufferedDisplayText || (done === true ? (channelPlan.voiceText ?? '') : '');
	const fallbackDisplayText =
		responseMessageText ||
		serializedOutputContent ||
		bufferedDisplayText ||
		(done === true ? rawMessageContent : '');

	return {
		displayText: shouldUseStructuredStreamDisplay ? structuredDisplayText : fallbackDisplayText,
		shouldUseStructuredStreamDisplay,
		usedCompletedFallback: Boolean(
			!shouldUseStructuredStreamDisplay &&
			done === true &&
			channelPlan.hasStructuredContent &&
			!hasParsedDisplayText &&
			fallbackDisplayText
		)
	};
};

export const getCopyableVoiceProtocolText = (
	content: VoiceProtocolContent,
	requestedChannel: unknown = 'both'
) => {
	const plan = planVoiceProtocolContent(content, requestedChannel);
	return plan.displayText ?? plan.voiceText ?? '';
};

export const getSpeakableVoiceProtocolText = (
	content: VoiceProtocolContent,
	requestedChannel: unknown = 'both'
) => {
	const plan = planVoiceProtocolContent(content, requestedChannel);

	if (plan.hasStructuredContent) {
		return plan.voiceText ?? '';
	}

	return plan.voiceText || plan.displayText || '';
};
