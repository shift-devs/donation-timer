// plays one audio/video file on the /events source, and downloads scheduled ones before they're due.
//
// a clip used to start downloading at the moment it had to be on screen, and any network error took it off
// again. on a slow night that is a black or frozen picture for half a minute and then nothing at all.

export interface Clip {
	kind: "audio" | "video";
	src: string;
	volume: number;
	startSec: number | null;
	endSec: number | null;
}

interface Ready {
	blobUrl: string;                 // the whole file in memory, once it's here
	el: HTMLMediaElement | null;     // for a host that won't let us read the file: an element left buffering
	abort: AbortController | null;   // download still running
	askedAt: number;
}

const FETCH_LIMIT_MS = 4 * 60 * 1000;  // past this the download isn't going to make it; let the element buffer
const MAX_BLOB_BYTES = 400 * 1024 * 1024;
const KEEP_MS = 10 * 60 * 1000;        // drop a clip nobody has mentioned for this long
const STUCK_RELOAD_MS = 8 * 1000;      // no picture AND nothing arriving: the connection is dead, open another
const SLOW_START_MS = 18 * 1000;        // the same before anything has arrived: a disk waking up or a server converting
const GIVE_UP_MS = 30 * 1000;          // standing still this long in one go: clear the source
const RETRY_MS = 2 * 1000;             // between attempts after an outright error

const ready = new Map<string, Ready>();

function makeElement(kind: Clip["kind"], src: string): HTMLMediaElement {
	const el = document.createElement(kind);
	el.preload = "auto";
	if (el instanceof HTMLVideoElement)
		el.playsInline = true;
	el.src = src;
	return el;
}

function release(el: HTMLMediaElement) {
	el.pause();
	el.removeAttribute("src");
	el.load(); // the documented way to make the browser let go of the download
}

function drop(src: string) {
	const r = ready.get(src);
	if (!r)
		return;
	ready.delete(src);
	r.abort?.abort();
	if (r.el)
		release(r.el);
	if (r.blobUrl)
		URL.revokeObjectURL(r.blobUrl);
}

async function download(src: string, signal: AbortSignal): Promise<Blob> {
	const res = await fetch(src, { signal });
	if (!res.ok)
		throw new Error(`http ${res.status}`);
	if (Number(res.headers.get("content-length")) > MAX_BLOB_BYTES)
		throw new Error("too big to hold in memory");
	return res.blob();
}

// called over and over while a clip is due, so it has to be harmless when there's nothing left to do
export function preloadClip(kind: Clip["kind"], src: string) {
	const now = Date.now();
	for (const [key, r] of Array.from(ready))
		if (now - r.askedAt > KEEP_MS)
			drop(key);

	const have = ready.get(src);
	if (have && !(have.el && have.el.error)) {
		have.askedAt = now;
		return;
	}
	drop(src); // the buffering element failed; start over

	const abort = new AbortController();
	const entry: Ready = { blobUrl: "", el: null, abort, askedAt: now };
	ready.set(src, entry);
	const limit = setTimeout(() => abort.abort(), FETCH_LIMIT_MS);
	download(src, abort.signal)
		.then((blob) => {
			if (ready.get(src) === entry)
				entry.blobUrl = URL.createObjectURL(blob);
		})
		.catch((err) => {
			// dropbox and most other hosts don't allow a page to read the file, only to play it
			if (ready.get(src) !== entry)
				return;
			console.log(`could not download ${src} ahead of time (${err}), buffering it instead`);
			entry.el = makeElement(kind, src);
		})
		.finally(() => {
			clearTimeout(limit);
			entry.abort = null;
		});
}

// put a clip in `host` and play it. returns the cleanup. onDone runs once, when it ends or can't be saved.
export function playClip(host: HTMLElement, clip: Clip, onDone: () => void): () => void {
	const early = ready.get(clip.src);
	ready.delete(clip.src);
	early?.abort?.abort(); // still downloading: the element takes over, so the two don't share the line

	let blobUrl = early?.blobUrl || "";
	const el = early?.el && !early.el.error ? early.el : makeElement(clip.kind, blobUrl || clip.src);
	el.volume = clip.volume;
	el.style.cssText = "width:100%;height:100%;object-fit:contain";

	let closed = false;
	let position = clip.startSec || 0; // where to pick up again after a reload
	let lastTime = -1;
	let lastBuffered = -1;
	let movedAt = Date.now();
	let arrivedAt = Date.now();
	let retryTimer: any = null;

	const finish = () => {
		if (closed)
			return;
		cleanup();
		onDone();
	};
	const play = () => {
		el.play().catch(() => {}); // a real failure also shows up as an error event or as no movement
	};
	const seek = () => {
		if (position > 0 && Math.abs(el.currentTime - position) > 0.25)
			try { el.currentTime = position; } catch {}
	};
	const reload = () => {
		retryTimer = null;
		if (closed)
			return;
		arrivedAt = Date.now();
		lastBuffered = -1;
		el.src = blobUrl || clip.src; // onMeta seeks back to `position`
		play();
	};
	const onMeta = () => seek();
	const onTime = () => {
		if (clip.endSec != null && el.currentTime >= clip.endSec)
			finish();
	};
	const onError = () => {
		if (blobUrl) {
			// whatever was downloaded isn't playable (cut short, or a web page instead of a file)
			URL.revokeObjectURL(blobUrl);
			blobUrl = "";
		}
		if (!retryTimer)
			retryTimer = setTimeout(reload, RETRY_MS);
	};
	const watch = () => {
		const now = Date.now();
		const t = el.currentTime;
		const loaded = el.readyState > 0 && !el.error;
		if (loaded && !el.seeking && t !== lastTime) {
			// the jump to the start point, or back to where a reload left off, isn't the clip playing
			if (lastTime >= 0 && t > position) {
				position = t;
				movedAt = now;
			}
			lastTime = t;
		}
		const buffered = el.buffered.length ? el.buffered.end(el.buffered.length - 1) : 0;
		if (buffered !== lastBuffered) {
			lastBuffered = buffered;
			arrivedAt = now;
		}
		if (now - movedAt > GIVE_UP_MS) {
			console.log(`gave up on ${clip.src}: no movement for ${GIVE_UP_MS / 1000}s`);
			finish();
			return;
		}
		const patience = el.readyState > 0 ? STUCK_RELOAD_MS : SLOW_START_MS;
		if (!retryTimer && now - movedAt > patience && now - arrivedAt > patience)
			reload();
	};
	const watchTimer = setInterval(watch, 250);

	el.addEventListener("loadedmetadata", onMeta);
	el.addEventListener("timeupdate", onTime);
	el.addEventListener("ended", finish);
	el.addEventListener("error", onError);
	if (el.readyState > 0) // buffered ahead of time, so its metadata event has been and gone
		seek();
	host.appendChild(el);
	play();

	function cleanup() {
		if (closed)
			return;
		closed = true;
		clearInterval(watchTimer);
		clearTimeout(retryTimer);
		el.removeEventListener("loadedmetadata", onMeta);
		el.removeEventListener("timeupdate", onTime);
		el.removeEventListener("ended", finish);
		el.removeEventListener("error", onError);
		release(el);
		el.remove();
		if (blobUrl)
			URL.revokeObjectURL(blobUrl);
	}
	return cleanup;
}
