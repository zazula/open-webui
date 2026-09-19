import { getDisplayableVoiceProtocolText } from './voiceProtocol';

type MessagePart = {
	type?: string;
	text?: unknown;
};

type OutputItem = {
	type?: string;
	content?: MessagePart[];
};

type ChatMessageLike = {
	content?: unknown;
	output?: OutputItem[];
};

export const stripSerializedDetails = (content: string) =>
	content.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '').trim();

const normalizeTextForOverview = (value: unknown) => {
	if (typeof value !== 'string') return '';

	const withoutDetails = stripSerializedDetails(value);
	const displayText = getDisplayableVoiceProtocolText(withoutDetails, 'display').trim();
	return (displayText || withoutDetails).trim();
};

const getOutputMessageText = (message: ChatMessageLike) => {
	if (!Array.isArray(message.output)) return '';

	for (const item of message.output) {
		if (!item || item.type !== 'message' || !Array.isArray(item.content)) continue;

		for (const part of item.content) {
			if (!part || part.type !== 'output_text') continue;

			const text = normalizeTextForOverview(part.text);
			if (text) return text;
		}
	}

	return '';
};

export const getOverviewMessageText = (message: ChatMessageLike | null | undefined) => {
	if (!message) return '';

	const outputText = getOutputMessageText(message);
	if (outputText) return outputText;

	return normalizeTextForOverview(message.content);
};
