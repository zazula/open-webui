type AudioQueueEvent = 'stop' | 'empty-queue' | 'id-change';

interface AudioQueueStopDetail {
	event: AudioQueueEvent;
	id: string | null;
}

export type OnStoppedCallback = (detail: AudioQueueStopDetail) => void;

const MEDIA_ERROR_CODE_NAMES: Record<number, string> = {
	1: 'MEDIA_ERR_ABORTED',
	2: 'MEDIA_ERR_NETWORK',
	3: 'MEDIA_ERR_DECODE',
	4: 'MEDIA_ERR_SRC_NOT_SUPPORTED'
};

const normalizeMimeType = (mimeType?: string | null) =>
	mimeType?.split(';')[0]?.trim().toLowerCase() ?? null;

const bytesToHex = (bytes: Uint8Array) =>
	Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join(' ');

export const describeMediaError = (error: MediaError | null | undefined) => {
	if (!error) {
		return null;
	}

	return {
		code: error.code ?? null,
		codeName: error.code ? MEDIA_ERROR_CODE_NAMES[error.code] ?? `UNKNOWN_${error.code}` : null,
		message: error.message ?? null
	};
};

export const getAudioSupportSnapshot = (mimeType?: string | null) => {
	const normalizedMimeType = normalizeMimeType(mimeType);
	const canPlayType =
		typeof document !== 'undefined' && normalizedMimeType
			? document.createElement('audio').canPlayType(normalizedMimeType) || ''
			: null;
	const mediaSourceAvailable = typeof MediaSource !== 'undefined';

	return {
		requestedMimeType: mimeType ?? null,
		normalizedMimeType,
		canPlayType,
		mediaSourceAvailable,
		mediaSourceTypeSupported:
			normalizedMimeType && mediaSourceAvailable ? MediaSource.isTypeSupported(normalizedMimeType) : null
	};
};

export const summarizeAudioResponse = (res: Response) => ({
	ok: res.ok,
	status: res.status,
	statusText: res.statusText,
	type: res.type,
	redirected: res.redirected,
	url: res.url || null,
	contentType: res.headers.get('content-type'),
	contentLength: res.headers.get('content-length'),
	contentDisposition: res.headers.get('content-disposition'),
	cacheControl: res.headers.get('cache-control'),
	acceptRanges: res.headers.get('accept-ranges'),
	transferEncoding: res.headers.get('transfer-encoding')
});

export const summarizeAudioBlob = async (blob: Blob, mimeType?: string | null) => {
	const headBytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());

	return {
		blobType: blob.type || null,
		blobSize: blob.size,
		blobHeadHex: bytesToHex(headBytes),
		support: getAudioSupportSnapshot(blob.type || mimeType)
	};
};

export const reportAudioDebug = (payload: Record<string, unknown>) => {
	if (typeof window === 'undefined') {
		return;
	}

	const token = window.localStorage?.token;
	const headers: Record<string, string> = {
		'Content-Type': 'application/json'
	};

	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}

	void fetch('/api/v1/audio/debug', {
		method: 'POST',
		headers,
		credentials: 'include',
		keepalive: true,
		body: JSON.stringify({
			path: window.location.pathname,
			userAgent: window.navigator.userAgent,
			visibilityState: window.document.visibilityState,
			hasFocus: typeof window.document.hasFocus === 'function' ? window.document.hasFocus() : null,
			userActivation:
				typeof navigator !== 'undefined' && 'userActivation' in navigator
					? {
							isActive: navigator.userActivation?.isActive ?? null,
							hasBeenActive: navigator.userActivation?.hasBeenActive ?? null
						}
					: null,
			...payload
		})
	}).catch(() => {});
};

export class AudioQueue {
	private audio: HTMLAudioElement;
	private queue: string[] = [];
	private current: string | null = null;
	private readonly _onEnded = () => this.next();
	private readonly _onPlay = () => this.#log('event:play');
	private readonly _onPlaying = () => this.#log('event:playing');
	private readonly _onPause = () => this.#log('event:pause');
	private readonly _onLoadStart = () => this.#log('event:loadstart');
	private readonly _onLoadedData = () => this.#log('event:loadeddata');
	private readonly _onCanPlay = () => this.#log('event:canplay');
	private readonly _onCanPlayThrough = () => this.#log('event:canplaythrough');
	private readonly _onLoadedMetadata = () => this.#log('event:loadedmetadata');
	private readonly _onProgress = () => this.#log('event:progress');
	private readonly _onSuspend = () => this.#log('event:suspend');
	private readonly _onEmptied = () => this.#log('event:emptied');
	private readonly _onWaiting = () => this.#log('event:waiting');
	private readonly _onStalled = () => this.#log('event:stalled');
	private readonly _onError = () => this.#log('event:error', { error: describeMediaError(this.audio.error) });

	id: string | null = null;
	onStopped: OnStoppedCallback | null = null;

	constructor(audioElement: HTMLAudioElement) {
		this.audio = audioElement;
		this.audio.addEventListener('ended', this._onEnded);
		this.audio.addEventListener('play', this._onPlay);
		this.audio.addEventListener('playing', this._onPlaying);
		this.audio.addEventListener('pause', this._onPause);
		this.audio.addEventListener('loadstart', this._onLoadStart);
		this.audio.addEventListener('loadeddata', this._onLoadedData);
		this.audio.addEventListener('canplay', this._onCanPlay);
		this.audio.addEventListener('canplaythrough', this._onCanPlayThrough);
		this.audio.addEventListener('loadedmetadata', this._onLoadedMetadata);
		this.audio.addEventListener('progress', this._onProgress);
		this.audio.addEventListener('suspend', this._onSuspend);
		this.audio.addEventListener('emptied', this._onEmptied);
		this.audio.addEventListener('waiting', this._onWaiting);
		this.audio.addEventListener('stalled', this._onStalled);
		this.audio.addEventListener('error', this._onError);
		this.#log('init');
	}

	setId(newId: string) {
		if (this.id === newId) return;

		this.#log('setId:start', { newId });
		this.#halt();
		this.id = newId;
		this.onStopped?.({ event: 'id-change', id: newId });
		this.#log('setId:done', { newId });
	}

	setPlaybackRate(rate: number) {
		this.audio.playbackRate = rate;
		this.#log('setPlaybackRate', { rate });
	}

	enqueue(url: string) {
		this.queue.push(url);
		this.#log('enqueue', { url });

		// Auto-play if nothing is currently playing or loaded
		if (this.audio.paused && !this.current) {
			this.#log('enqueue:auto-play');
			this.next();
		}
	}

	play() {
		this.#log('play:start');
		if (!this.current && this.queue.length > 0) {
			this.next();
		} else {
			void this.#playMuted('play');
		}
	}

	next() {
		this.current = this.queue.shift() ?? null;
		this.#log('next:start', { current: this.current });

		if (this.current) {
			this.audio.src = this.current;
			this.#log('next:src-set', { src: this.audio.src });
			void this.#playMuted('next');
		} else {
			this.#halt();
			this.onStopped?.({ event: 'empty-queue', id: this.id });
			this.#log('next:empty-queue');
		}
	}

	stop() {
		this.#log('stop:start');
		this.#halt();
		this.onStopped?.({ event: 'stop', id: this.id });
		this.#log('stop:done');
	}

	destroy() {
		this.audio.removeEventListener('ended', this._onEnded);
		this.audio.removeEventListener('play', this._onPlay);
		this.audio.removeEventListener('playing', this._onPlaying);
		this.audio.removeEventListener('pause', this._onPause);
		this.audio.removeEventListener('loadstart', this._onLoadStart);
		this.audio.removeEventListener('loadeddata', this._onLoadedData);
		this.audio.removeEventListener('canplay', this._onCanPlay);
		this.audio.removeEventListener('canplaythrough', this._onCanPlayThrough);
		this.audio.removeEventListener('loadedmetadata', this._onLoadedMetadata);
		this.audio.removeEventListener('progress', this._onProgress);
		this.audio.removeEventListener('suspend', this._onSuspend);
		this.audio.removeEventListener('emptied', this._onEmptied);
		this.audio.removeEventListener('waiting', this._onWaiting);
		this.audio.removeEventListener('stalled', this._onStalled);
		this.audio.removeEventListener('error', this._onError);
		this.#halt();
		this.onStopped = null;
		this.#log('destroy');
	}

	/**
	 * Pause audio and clear queue without firing onStopped.
	 * Callers that need the callback should invoke it themselves.
	 */
	#halt() {
		this.#log('halt:start');
		this.audio.pause();
		this.audio.currentTime = 0;
		this.audio.removeAttribute('src');
		this.audio.load();
		this.queue = [];
		this.current = null;
		this.#log('halt:done');
	}

	#playMuted(stage: 'play' | 'next') {
		this.audio.muted = true;
		this.#log(`${stage}:muted-before-play`);

		void this.audio
			.play()
			.then(() => {
				this.audio.muted = false;
				this.#log(`${stage}:play:resolved`);
			})
			.catch((error) => {
				this.audio.muted = false;
				this.#log(`${stage}:play:rejected`, { error: `${error}` });
			});
	}

	#log(stage: string, extra: Record<string, unknown> = {}) {
		const detail = {
			id: this.id,
			current: this.current,
			queueLength: this.queue.length,
			paused: this.audio.paused,
			muted: this.audio.muted,
			readyState: this.audio.readyState,
			networkState: this.audio.networkState,
			currentSrc: this.audio.currentSrc,
			src: this.audio.src,
			currentTime: this.audio.currentTime,
			duration: Number.isFinite(this.audio.duration) ? this.audio.duration : null,
			playbackRate: this.audio.playbackRate,
			volume: this.audio.volume,
			ended: this.audio.ended,
			seeking: this.audio.seeking,
			preload: this.audio.preload,
			error: describeMediaError(this.audio.error),
			...extra
		};

		console.debug('[AudioQueue]', stage, detail);
		reportAudioDebug({ stage, id: this.id, detail });
	}
}
