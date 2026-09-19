export const VISUAL_CAROUSEL_MIN_HEIGHT = 160;
export const VISUAL_CAROUSEL_DEFAULT_HEIGHT = 320;

export const clampVisualCarouselHeight = (height: number, viewportHeight = 800) => {
	const maximum = Math.max(
		VISUAL_CAROUSEL_MIN_HEIGHT,
		Math.floor((Number.isFinite(viewportHeight) ? viewportHeight : 800) * 0.8)
	);

	if (!Number.isFinite(height)) return VISUAL_CAROUSEL_DEFAULT_HEIGHT;
	return Math.min(maximum, Math.max(VISUAL_CAROUSEL_MIN_HEIGHT, Math.round(height)));
};

export const readVisualCarouselHeight = (
	chatId: string,
	storage: Storage | null = typeof localStorage === 'undefined' ? null : localStorage,
	viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
) => {
	if (!chatId || !storage) return VISUAL_CAROUSEL_DEFAULT_HEIGHT;

	try {
		const saved = JSON.parse(storage.getItem(`visual-slide-size:${chatId}`) ?? 'null');
		return clampVisualCarouselHeight(Number(saved?.height), viewportHeight);
	} catch {
		return VISUAL_CAROUSEL_DEFAULT_HEIGHT;
	}
};

export const visualCarouselDocument = (text: string) =>
	`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>body{background:#111827;color:#f3f4f6;font-family:system-ui;margin:20px;overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}</style>${text}`;
