import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as consts from "../Consts";
import { TRANSPARENT_BODY_CSS } from "../textEffect";
import { canonMysteryBox, prizeImageSrc, countdown, STAGE_W, STAGE_H } from "../mysterybox";

// the OBS browser source for the mystery box: /mysterybox?token=… . add it as a Browser Source and size it
// 4:3, the same as the firesale source. when a viewer spends a box with "!mb open" the backend pushes the
// whole open — who is opening it, the reel, and which prize it lands on — and this draws it: the prize art
// scrolling past like a slot machine, decelerating, and stopping dead on the prize they won.
//
// between opens the page draws nothing at all, so the source can live in the scene permanently.
//
// THE SERVER DECIDES THE PRIZE, not this page. the reel it sends already ends on the winner, so the animation
// here is only ever playing back a result that's already been drawn — and the effect that prize triggers fires
// on the backend at the same instant, whether or not anybody has this source open.
//
// everything is laid out inside a fixed 1000x750 stage scaled as a unit to fit the source, mirroring
// Firesale.tsx's layout and connect/reconnect lifecycle.

const WS_URL = consts.WS_URL;
let ws: WebSocket;
let reconnectTimer: any;

// how recently the reel must have landed for the prize sound to still be worth playing. a source that opens
// (or reloads) while a prize is already on screen picks up the state on its first sync, which would otherwise
// look exactly like a fresh landing to it.
const LAND_WINDOW = 4000;

// the schizo prize's voice. chat is read one line at a time and a line the voice can't get through in this
// long is cut off, because chromium's speech synthesis has been known to swallow a long utterance and then
// never fire its end event — which would leave the queue waiting on it for ever.
const SPEAK_MAX_MS = 20000;
// how many lines may wait their turn. chat moves faster than a voice, so past this the OLDEST is dropped:
// what's said should be what chat is saying now, not what it said a minute ago.
const SPEAK_QUEUE = 6;

const CARD = 240;   // one prize tile, logical px
const GAP = 24;
const STEP = CARD + GAP;

// slot-machine deceleration: fast off the line, crawling by the end. a linear spin reads like a slideshow,
// and the whole tension of the thing is in the last second.
function easeOut(t: number): number {
	const c = Math.min(1, Math.max(0, t));
	return 1 - Math.pow(1 - c, 3);
}

const CSS = `
@keyframes mb-pop {
	0%   { transform: scale(0.6); opacity: 0; }
	60%  { transform: scale(1.1);  opacity: 1; }
	100% { transform: scale(1);    opacity: 1; }
}
@keyframes mb-glow {
	0%, 100% { box-shadow: 0 0 30px 6px var(--mb-pulse-soft, rgba(255,212,0,0.55)); }
	50%      { box-shadow: 0 0 60px 18px var(--mb-pulse, rgba(255,212,0,0.95)); }
}
@keyframes mb-title-pulse {
	0%, 100% { text-shadow: 0 0 20px var(--mb-pulse-soft), 0 6px 0 rgba(0,0,0,0.55); filter: brightness(1); }
	50%      { text-shadow: 0 0 60px var(--mb-pulse), 0 0 90px var(--mb-pulse), 0 6px 0 rgba(0,0,0,0.55); filter: brightness(1.25); }
}
@keyframes mb-beat {
	0%, 100% { transform: scale(1); }
	50%      { transform: scale(1.06); }
}
@keyframes mb-panic {
	0%, 100% { transform: scale(1);    opacity: 1; }
	50%      { transform: scale(1.22); opacity: 0.75; }
}
@keyframes mb-rock {
	0%   { transform: rotate(-4deg) scale(1); }
	50%  { transform: rotate(4deg) scale(1.06); }
	100% { transform: rotate(-4deg) scale(1); }
}
@keyframes mb-flash {
	0%, 49%   { opacity: 1; filter: brightness(1.35); }
	50%, 100% { opacity: 0.92; filter: brightness(0.7); }
}
@keyframes mb-pulse {
	0%, 100% { opacity: 1; }
	50%      { opacity: 0.72; }
}
@keyframes mb-bob {
	0%, 100% { transform: translateY(0) rotate(-2deg); }
	50%      { transform: translateY(-10px) rotate(2deg); }
}
`;

const MysteryBox: React.FC = () => {
	const params = new URLSearchParams(window.location.search);
	const token = params.get("token");

	const [state, setState] = useState<any>(null);
	// a bonfire sale outlives the reveal that started it by a long way, so it's tracked apart from the open:
	// the source keeps a banner up for as long as one runs, which is the only way chat learns it's on.
	const [boost, setBoost] = useState<any>(null);
	// a timebomb's countdown is the whole game — chat can only chain contributions if they can see how long
	// they have left. a plain pause gets no banner: nothing they do changes it, and the frozen timer on the
	// widget already says it's frozen.
	const [bomb, setBomb] = useState<any>(null);
	// the quick revive challenge: the operator starts it by hand and chat races the clock for sub points. it
	// has the frame to itself — a box can't be opened while it runs, and it can't start while one is open.
	const [revive, setRevive] = useState<any>(null);
	// which run's result sound has played, keyed on the run's nonce for the same reason landCue is
	const [reviveCue, setReviveCue] = useState("");
	const decided = useRef<{ [nonce: string]: boolean }>({});
	// the same again for a drop's sting as it appears
	const [dropCue, setDropCue] = useState("");
	const dropped = useRef<{ [nonce: string]: boolean }>({});
	// which open's prize sound has already been played, keyed on the open's nonce. NOT a bare "have i played
	// one" flag: that stays truthy after the overlay goes idle, so the element would remount — and replay —
	// the moment the next box was opened. (the firesale source learned this the hard way.)
	const [landCue, setLandCue] = useState("");
	const landed = useRef<{ [nonce: string]: boolean }>({});

	// the schizo prize: chat read aloud in the browser's own voice (speechSynthesis — the machine's built-in
	// text-to-speech, nothing fetched). the lines arrive as targeted pushes while it runs; the state that says
	// it IS running rides the mysterybox payload. refs, not state, because the socket handler below is set up
	// once and has to see the current run and the current queue rather than the ones from its first render.
	const schizoRef = useRef<any>(null);
	const speakQueue = useRef<{ name: string; text: string }[]>([]);
	const speakingNow = useRef(false);
	// chromium garbage-collects an utterance it no longer sees a reference to — mid-speech — and its onend
	// never fires. holding on to them until they're done is the documented way round it.
	const utterances = useRef<SpeechSynthesisUtterance[]>([]);
	// chromium won't speak until the page has been clicked or typed in, the same rule it applies to autoplay
	// — the utterance comes straight back with "not-allowed". obs launches its browser with that rule turned
	// off, so the source is fine; a tab opened by hand to test with is not, until it's clicked once. rather
	// than burn the queue against a closed door, the line goes back and the voice waits for the click.
	const needGesture = useRef(false);
	const toldGesture = useRef(false);
	const toldVoiceless = useRef(false);

	const speakNext = () => {
		const synth: SpeechSynthesis | undefined = (window as any).speechSynthesis;
		if (!synth || speakingNow.current || needGesture.current)
			return;
		const cur = schizoRef.current;
		if (!cur || Date.now() >= Number(cur.until || 0)){
			speakQueue.current = [];
			return;
		}
		const line = speakQueue.current.shift();
		if (!line)
			return;
		// the server already cuts a line to 200 characters, about 13 seconds at normal speed. slowed down it
		// would run past the ~15 seconds that chromium's windows voice is known to give up at mid-sentence
		// (and then stay silent), so the cut shrinks with the speed. sped up, the server's cut is the cut.
		const rate = Number(cur.rate) || 1;
		const maxChars = Math.max(60, Math.round(200 * Math.min(1, rate)));
		const text = line.text.length > maxChars ? line.text.slice(0, maxChars) : line.text;
		const u = new SpeechSynthesisUtterance(cur.sayNames ? `${line.name} says ${text}` : text);
		// which voice is left to the browser, but the language is pinned: a machine with thousands of voices
		// (espeak ships one per language) otherwise picks whichever the page's lang happens to match — or none
		u.lang = document.documentElement.lang || navigator.language || "en-US";
		u.rate = rate;
		u.pitch = Number.isFinite(Number(cur.pitch)) ? Number(cur.pitch) : 1;
		u.volume = Number.isFinite(Number(cur.volume)) ? Number(cur.volume) : 1;
		speakingNow.current = true;
		utterances.current.push(u);
		let finished = false;
		let watchdog: any;
		const finish = () => {
			if (finished)
				return false;
			finished = true;
			clearTimeout(watchdog);
			speakingNow.current = false;
			utterances.current = utterances.current.filter((x) => x !== u);
			return true;
		};
		const done = () => {
			if (finish())
				speakNext();
		};
		u.onend = done;
		u.onerror = (ev: any) => {
			if (ev && ev.error === "not-allowed"){
				if (finish()){
					speakQueue.current.unshift(line);
					needGesture.current = true;
					if (!toldGesture.current){
						toldGesture.current = true;
						console.log("speechSynthesis refused to speak without a user gesture — click anywhere on this page once. (obs's browser source has this rule turned off.)");
					}
				}
				return;
			}
			// a browser with no voices installed fails every utterance this way. on linux, chromium and obs's
			// cef alike only load the system voices when launched with --enable-speech-dispatcher.
			if (ev && ev.error === "synthesis-failed" && !toldVoiceless.current && synth.getVoices().length === 0){
				toldVoiceless.current = true;
				console.log("speechSynthesis failed and this browser has no voices. on linux, launch obs (or the browser) with --enable-speech-dispatcher; on windows the system voices are used as they are.");
			}
			done();
		};
		watchdog = setTimeout(() => {
			try { synth.cancel(); } catch {}
			done();
		}, SPEAK_MAX_MS);
		try {
			synth.speak(u);
		} catch {
			done();
		}
	};

	const hushSchizo = () => {
		speakQueue.current = [];
		try {
			const synth: SpeechSynthesis | undefined = (window as any).speechSynthesis;
			if (synth)
				synth.cancel(); // fires onend/onerror on whatever was mid-sentence, which clears speakingNow
		} catch {}
		speakingNow.current = false;
	};

	const wrapRef = useRef<HTMLDivElement>(null);
	const [scale, setScale] = useState(1);
	// the strip is moved by the rAF loop below, never by react — a re-render mid-spin must not yank it back
	const stripRef = useRef<HTMLDivElement>(null);
	const rafRef = useRef(0);

	const connectWs = () => {
		// tear down any prior socket so handlers/reconnects can't stack
		if (ws) {
			ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
			try { ws.close(); } catch {}
		}
		ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token || "")}&page=mysterybox`);

		ws.onmessage = (event: any) => {
			const response = JSON.parse(event.data);
			// the same payload arrives two ways: pushed the moment the phase turns over, and carried on the
			// periodic sync, which is what recovers a source that reconnected mid-spin
			if ("mysterybox" in response && response.mysterybox){
				setState(response.mysterybox);
				schizoRef.current = response.mysterybox.schizo || null;
			}
			// a chat line to read out, while a schizo prize runs. queued rather than spoken on the spot: the
			// voice takes one line at a time, and chat doesn't wait for it
			if ("schizoLine" in response && response.schizoLine && schizoRef.current){
				const l = response.schizoLine;
				const text = String(l.text || "").trim();
				if (text){
					speakQueue.current.push({ name: String(l.name || ""), text });
					while (speakQueue.current.length > SPEAK_QUEUE)
						speakQueue.current.shift();
					speakNext();
				}
			}
			// only the sync carries this, and it carries it every time (null included) — a targeted mysterybox
			// push has no opinion on it, so the key's absence must not read as "the sale ended"
			if ("timeBoost" in response)
				setBoost(response.timeBoost);
			if ("timerPause" in response)
				setBomb(response.timerPause && response.timerPause.rollMs ? response.timerPause : null);
			// pushed the moment the clock starts, a sub lands or it's decided, and carried on the sync as well
			if ("quickRevive" in response && response.quickRevive)
				setRevive(response.quickRevive);
			if (!("mysterybox" in response) && "error" in response)
				console.log(`error: ${response.error}`);
		};

		ws.onclose = (event) => {
			console.log(`socket closed, attempting reconnect in 5 seconds... (${event.reason})`);
			clearTimeout(reconnectTimer);
			reconnectTimer = setTimeout(connectWs, 5000);
		};

		ws.onerror = (event) => {
			console.error(`socket encountered error: ${event} - closing socket`);
			ws.close();
		};
	};

	// the click that unlocks the voice — see needGesture. listened for the whole time the page is up, since
	// the refusal can only be found out by trying.
	useEffect(() => {
		const onGesture = () => {
			if (!needGesture.current)
				return;
			needGesture.current = false;
			speakNext();
		};
		document.addEventListener("pointerdown", onGesture);
		document.addEventListener("keydown", onGesture);
		return () => {
			document.removeEventListener("pointerdown", onGesture);
			document.removeEventListener("keydown", onGesture);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		connectWs();
		return () => {
			clearTimeout(reconnectTimer);
			if (ws) {
				ws.onclose = ws.onmessage = ws.onerror = null;
				ws.close();
			}
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// scale the 4:3 stage to fill the source, letterboxing whatever doesn't match
	useEffect(() => {
		const fit = () => {
			const el = wrapRef.current;
			if (!el)
				return;
			const w = el.clientWidth || window.innerWidth;
			const h = el.clientHeight || window.innerHeight;
			setScale(Math.max(0.05, Math.min(w / STAGE_W, h / STAGE_H)));
		};
		fit();
		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
		if (ro && wrapRef.current)
			ro.observe(wrapRef.current);
		window.addEventListener("resize", fit);
		return () => {
			if (ro) ro.disconnect();
			window.removeEventListener("resize", fit);
		};
	}, []);

	const cfg = canonMysteryBox(state || {});
	const active = !!(state && state.active);
	const phase: string = (state && state.phase) || "idle";
	const reel: string[] = state && Array.isArray(state.reel) ? state.reel : [];
	const prizes: any[] = state && Array.isArray(state.prizes) ? state.prizes : [];
	const prize = (state && state.prize) || null;
	const byId: { [id: string]: any } = {};
	for (const p of prizes)
		byId[p.id] = p;
	const nonce = String((state && state.nonce) || "");
	// where the spin starts and where it stops. the tiles outside that span are padding, held either side so
	// there is always art beyond the frame in both directions — a strip that began and ended on the two tiles
	// chat is watching hardest would give the whole thing away as a short filmstrip.
	const startIndex = Number((state && state.startIndex) || 0);
	const landIndex = Number(state && Number.isFinite(state.landIndex) ? state.landIndex : Math.max(0, reel.length - 1));
	const startedAt = Number((state && state.startedAt) || 0);
	const endsAt = Number((state && state.endsAt) || 0);

	// drive the strip. the position comes off the WALL CLOCK (startedAt → endsAt), not off a counter started
	// when this page happened to see the open — that's what lets a source opened halfway through a spin drop
	// straight into the right place instead of replaying it from the beginning.
	useLayoutEffect(() => {
		cancelAnimationFrame(rafRef.current);
		const el = stripRef.current;
		if (!el || !reel.length)
			return;
		// the strip's own left edge starts at the middle of the window, so offsetting by one step per index
		// puts card `pos` dead centre under the marker
		const place = (pos: number) => {
			el.style.transform = `translateX(${-pos * STEP}px)`;
		};
		if (phase !== "spinning" || !endsAt || endsAt <= startedAt){
			place(landIndex); // landed (or nothing to animate): the winner is centre, padding either side
			return;
		}
		const run = () => {
			const t = (Date.now() - startedAt) / (endsAt - startedAt);
			place(startIndex + easeOut(t) * (landIndex - startIndex));
			if (t < 1)
				rafRef.current = requestAnimationFrame(run);
		};
		run();
		return () => cancelAnimationFrame(rafRef.current);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [phase, nonce, reel.length, startIndex, landIndex, startedAt, endsAt]);

	// the prize sound, once per open. same two guards the firesale source uses on its win sound: keyed on the
	// open so a later push can't replay it, and gated on wonAt being recent so a source that loads while a
	// prize is already up stays quiet.
	useEffect(() => {
		if (phase !== "reveal" || !nonce || landed.current[nonce])
			return;
		landed.current[nonce] = true;
		if (state && state.wonAt && Date.now() - state.wonAt < LAND_WINDOW)
			setLandCue(nonce);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [phase, nonce]);

	// the jukebox prize's long clip. it rides the mysterybox payload and holds nothing: the reel, a sale, a
	// challenge all draw over it while it plays on.
	const juke = (state && state.jukebox) || null;
	const showJuke = !!(juke && juke.track);
	const jukeNonce = Number((juke && juke.nonce) || 0);

	// the schizo prize, while it runs. on until the server clears it or its clock passes, whichever the source
	// sees first — the tick below keeps this re-evaluated so the voice stops on time even if the push is late
	const schizo = (state && state.schizo) || null;
	const schizoOn = !!(schizo && Number(schizo.until || 0) > Date.now());

	const reviveActive = !!(revive && revive.active);
	const revivePhase: string = (revive && revive.phase) || "idle";
	const reviveRunning = revivePhase === "running";
	const reviveNonce = String((revive && revive.nonce) || "");

	// re-render once a second purely to move the banner's countdown on
	const [, setTick] = useState(0);
	useEffect(() => {
		if (!boost && !bomb && !reviveRunning && !schizoOn)
			return;
		const id = setInterval(() => setTick((n) => n + 1), 250);
		return () => clearInterval(id);
	}, [!!boost, !!bomb, reviveRunning, schizoOn]);

	// the voice stops the moment the schizo prize is over — mid-sentence if need be. the server stops
	// forwarding lines at the same instant, so this only has to deal with what's already queued or in the
	// air. a source with no speech synthesis at all (an old cef) simply stays quiet: nothing here throws.
	useEffect(() => {
		if (schizoOn)
			return;
		hushSchizo();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [schizoOn]);

	// the result sound, once per run: keyed on the run, and gated on the decision being recent so a source
	// that loads while the result is already up stays quiet — the same two guards as the prize sound
	useEffect(() => {
		if ((revivePhase !== "won" && revivePhase !== "lost") || !reviveNonce || decided.current[reviveNonce])
			return;
		decided.current[reviveNonce] = true;
		if (revive && revive.resultAt && Date.now() - revive.resultAt < LAND_WINDOW)
			setReviveCue(reviveNonce);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [revivePhase, reviveNonce]);

	useEffect(() => {
		if (revivePhase === "idle"){
			setReviveCue("");
			decided.current = {};
			setDropCue("");
			dropped.current = {};
		}
	}, [revivePhase]);

	// a drop's sting, once, as it appears — gated on the start being recent so a source that loads mid-drop
	// stays quiet, the same as the result sound
	useEffect(() => {
		if (revivePhase !== "running" || !reviveNonce || !(revive && revive.kicker) || dropped.current[reviveNonce])
			return;
		dropped.current[reviveNonce] = true;
		if (revive.startedAt && Date.now() - revive.startedAt < LAND_WINDOW)
			setDropCue(reviveNonce);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [revivePhase, reviveNonce]);

	useEffect(() => {
		if (phase === "idle"){
			setLandCue("");   // let the element unmount, so the next open can mount a fresh one and play
			landed.current = {};
		}
	}, [phase]);

	// a sale keeps the source on screen after the box that granted it has gone, and can bring it back with no
	// box open at all
	const boostLeft = boost ? boost.until - Date.now() : 0;
	const showBoost = !!boost && boostLeft > 0;
	const bombLeft = bomb ? bomb.until - Date.now() : 0;
	const showBomb = !!bomb && bombLeft > 0;
	// full size only when the sale has the frame to itself. with a box being opened underneath it, the reel
	// is what chat is watching and a banner this big would land on top of the title.
	const saleBig = showBoost && !active;
	// the prize's NAME is whatever the operator typed, so the size has to come off its length or a long one
	// would run off both sides of the frame — and the rock below swings it wider still. 0.55em is about the
	// average glyph width of the display face; the firesale source sizes its winner names the same way.
	const saleName = String((boost && boost.reason) || "");
	const saleFs = saleBig
		? Math.max(40, Math.min(116, Math.floor((STAGE_W - 150) / (Math.max(4, saleName.length) * 0.55))))
		: Math.max(28, Math.min(56, Math.floor((STAGE_W - 150) / (Math.max(4, saleName.length) * 0.55))));
	const saleSubFs = saleBig ? 46 : 32;
	// the freeze gets the middle of the frame whenever it isn't sharing it with a reveal
	const bombBig = showBomb && !active;
	const bombName = String((bomb && bomb.reason) || "");
	const bombFs = bombBig
		? Math.max(44, Math.min(104, Math.floor((STAGE_W - 150) / (Math.max(4, bombName.length) * 0.55))))
		: Math.max(28, Math.min(52, Math.floor((STAGE_W - 150) / (Math.max(4, bombName.length) * 0.55))));
	// whole seconds, rounded UP so a freeze with any time left never reads as 0
	const bombSecs = Math.max(0, Math.ceil(bombLeft / 1000));
	// a keep-it-alive reward: how much longer chat has to hold it, or that they already have
	const bombGoalMs = bomb ? Number(bomb.goalMs || 0) : 0;
	const bombGoalLeft = bombGoalMs > 0 ? Math.max(0, Number(bomb.goalFrom || 0) + bombGoalMs - Date.now()) : 0;
	const bombGoalPaid = !!(bomb && bomb.goalPaid);
	// how much room the whole banner takes, so the timebomb's can sit under it rather than through it.
	// a name too long to fit on one line even at the smallest size WRAPS rather than running off the frame,
	// so the line count is part of the height — otherwise a wordy prize name would push the timebomb's
	// banner up underneath its own second line.
	const salePad = saleBig ? 56 : 24;
	const saleLines = Math.max(1, Math.ceil((saleName.length * saleFs * 0.55) / (STAGE_W - 80)));
	const saleH = Math.round(salePad + saleFs * 0.95 * saleLines + 8 + saleSubFs * 1.5 * 1.1);
	// the challenge's own numbers. whole seconds, rounded up, so a clock with any time left never reads 0.
	const reviveLeft = reviveRunning ? Math.max(0, (revive.endsAt || 0) - Date.now()) : 0;
	const reviveSecs = Math.max(0, Math.ceil(reviveLeft / 1000));
	const reviveGoal = Math.max(1, Number((revive && revive.goal) || 1));
	const revivePts = Math.max(0, Number((revive && revive.points) || 0));
	const reviveFill = Math.min(1, revivePts / reviveGoal);
	// a streak just broke: the count flinches red for a moment as it drops, so chat sees WHY it's back at zero
	const reviveFlinch = reviveRunning && revive.resetAt && Date.now() - revive.resetAt < 900;
	const reviveTitle = String((revive && revive.title) || "QUICK REVIVE");
	const reviveRound = Number((revive && revive.round) || 0);
	// an infection has no goal: the count is the whole story, and the names it's spreading through
	const reviveInfection = !!(revive && revive.kind === "infection");
	const reviveNames: string[] = revive && Array.isArray(revive.names) ? revive.names : [];
	// bffs: no goal either — the count of pairs, and the pairs themselves as they form ("A & B", newest last)
	const reviveBff = !!(revive && revive.kind === "bff");
	// monkey bomb: goal-less as well, with everyone who said it listed like the infected
	const reviveMonkey = !!(revive && revive.kind === "monkey");
	const revivePairs: string[] = revive && Array.isArray(revive.pairs) ? revive.pairs : [];
	const pairRow = (all: boolean) => (
		<div style={{ color: cfg.nameColor, fontSize: 30, lineHeight: 1.3, marginTop: 16, padding: "0 50px", textShadow: outline }}>
			{(all ? revivePairs : revivePairs.slice(-6)).map((n, i, arr) => (
				<span key={`${n}${i}`} style={{ display: "inline-block", marginRight: 18, color: !all && i === arr.length - 1 ? "#ff7ad9" : cfg.nameColor, animation: !all && i === arr.length - 1 ? "mb-pop 300ms ease-out both" : undefined }}>
					💕 {n}
				</span>
			))}
		</div>
	);
	const reviveRounds = Number((revive && revive.rounds) || 1);
	// a drop: the heading and the reward's art go above the title, so everything under them draws smaller to
	// leave the room. scramble has no count to show — its letters are the whole game — and a secret phrase
	// shows its hint there instead; count shows which number is up next.
	const reviveKicker = String((revive && revive.kicker) || "");
	const reviveDrop = !!reviveKicker;
	const reviveArt = reviveDrop ? prizeImageSrc(String(revive.image || "")) : "";
	const reviveScramble = !!(revive && revive.kind === "scramble");
	const reviveSecret = !!(revive && revive.kind === "secret");
	const reviveCount = !!(revive && revive.kind === "count");
	const reviveLetters = String((revive && revive.scrambled) || "");
	const reviveLettersFs = Math.max(48, Math.min(120, Math.floor((STAGE_W - 120) / (Math.max(4, reviveLetters.length) * 0.62))));
	// a hint is a sentence, so it wraps rather than shrinking out of sight, and only needs a floor
	const reviveHint = String((revive && revive.hint) || "");
	// …or the hint is a picture, which goes up in the words' place
	const reviveHintImage = reviveSecret ? prizeImageSrc(String((revive && revive.hintImage) || "")) : "";
	const reviveHintFs = Math.max(40, Math.min(80, Math.floor((STAGE_W - 120) / (Math.max(10, reviveHint.length) * 0.5))));
	const reviveWinner = String((revive && revive.winner) || "");
	// a number guess: where the number can still be, and the last miss with which way it was off
	const reviveGuess = !!(revive && revive.kind === "guess");
	// shell game: a row of numbered shells. once it's decided, the prize's shell lights up green and a wrong
	// pick goes red.
	const reviveShell = !!(revive && revive.kind === "shell");
	// solve for x: the equation, sized to fit on one or two lines
	const reviveAlgebra = !!(revive && revive.kind === "algebra");
	const equation = String((revive && revive.equation) || "");
	const equationFs = Math.max(34, Math.min(72, Math.floor((STAGE_W - 120) / (Math.max(16, equation.length) * 0.32))));
	const wrongAnswers = Number((revive && revive.wrongAnswers) || 0);
	const shellCount = Math.max(0, Number((revive && revive.shells) || 0));
	const shellPick = Number((revive && revive.shellPick) || 0);
	const shellAnswer = Number((revive && revive.shellAnswer) || 0);
	const shellArt = reviveShell ? prizeImageSrc(String((revive && revive.shellImage) || "")) : "";
	const shellSize = Math.max(70, Math.min(140, Math.floor((STAGE_W - 160) / Math.max(3, shellCount) - 24)));
	const shellRow = (
		<div style={{ display: "flex", justifyContent: "center", gap: 24, marginTop: 18 }}>
			{Array.from({ length: shellCount }, (_, i) => i + 1).map((n) => {
				const prizeHere = shellAnswer === n;
				const wrongPick = shellPick === n && !prizeHere;
				const lift = shellPick === n && !shellAnswer ? "translateY(-10px)" : undefined;
				if (shellArt)
					// the client's art as the shell, its number over it. the result shows as a glow round the
					// art — green where the prize was, red on a wrong pick — so the art itself stays as drawn.
					return (
						<div key={n} style={{ textAlign: "center", animation: prizeHere ? "mb-pop 420ms ease-out both" : undefined }}>
							<div style={{ position: "relative", width: shellSize, height: shellSize, transform: lift }}>
								<img
									src={shellArt}
									alt=""
									style={{
										width: "100%",
										height: "100%",
										objectFit: "contain",
										filter: prizeHere
											? "drop-shadow(0 0 18px rgba(47,211,107,1)) drop-shadow(0 0 30px rgba(47,211,107,0.8))"
											: wrongPick
											? "drop-shadow(0 0 18px rgba(255,75,75,1)) grayscale(0.4)"
											: "drop-shadow(0 6px 0 rgba(0,0,0,0.55))",
									}}
								/>
								<div
									style={{
										position: "absolute",
										inset: 0,
										display: "flex",
										alignItems: "center",
										justifyContent: "center",
										fontSize: shellSize * 0.5,
										fontWeight: 700,
										color: prizeHere ? "#2fd36b" : wrongPick ? "#ff4b4b" : cfg.titleColor,
										WebkitTextStrokeWidth: "4px",
										WebkitTextStrokeColor: "#000",
										paintOrder: "stroke fill",
										textShadow: "0 4px 0 rgba(0,0,0,0.6)",
									}}
								>
									{prizeHere ? "★" : n}
								</div>
							</div>
						</div>
					);
				return (
					<div key={n} style={{ textAlign: "center", animation: prizeHere ? "mb-pop 420ms ease-out both" : undefined }}>
						<div
							style={{
								width: shellSize,
								height: shellSize * 0.8,
								borderRadius: "50% 50% 14px 14px",
								background: prizeHere ? "#2fd36b" : wrongPick ? "#ff4b4b" : cfg.titleColor,
								border: "4px solid #000",
								boxShadow: prizeHere ? "0 0 40px rgba(47,211,107,0.9)" : "0 6px 0 rgba(0,0,0,0.55)",
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								fontSize: shellSize * 0.45,
								color: "#000",
								fontWeight: 700,
								transform: lift,
							}}
						>
							{prizeHere ? "★" : n}
						</div>
						<div style={{ color: cfg.nameColor, fontSize: 30, marginTop: 6, textShadow: outline }}>{n}</div>
					</div>
				);
			})}
		</div>
	);
	const guessLow = Number((revive && revive.low) || 0);
	const guessHigh = Number((revive && revive.high) || 0);
	const guessLast = revive && revive.lastGuess !== null && revive.lastGuess !== undefined ? Number(revive.lastGuess) : null;
	const guessWay = String((revive && revive.lastGuessWay) || "");
	const guessBy = String((revive && revive.lastGuessBy) || "");
	const guessRangeFs = Math.max(56, Math.min(110, Math.floor((STAGE_W - 120) / (Math.max(5, `${guessLow} – ${guessHigh}`.length) * 0.6))));
	// a count that made it names everyone who said a number in the run that got there
	const reviveCounters: string[] = revive && Array.isArray(revive.counters) ? revive.counters : [];
	// roll call: who's up, what they have to say, how long they've got, and what the answers so far are worth
	const reviveRollCall = !!(revive && revive.kind === "rollcall");
	const rollCalled = String((revive && revive.called) || "");
	const rollPhrase = String((revive && revive.phrase) || "");
	const rollLeft = reviveRunning && rollCalled ? Math.max(0, Number(revive.callEndsAt || 0) - Date.now()) : 0;
	const rollSecs = Math.ceil(rollLeft / 1000);
	const rollEach = Math.max(0, Number((revive && revive.rewardSeconds) || 0));
	const rollNameFs = Math.max(48, Math.min(96, Math.floor((STAGE_W - 120) / (Math.max(4, rollCalled.length + 1) * 0.55))));
	// hot potato / cup and ball: one name holds it, and it's the name chat is watching
	// …and beat 'em up, where the one name is who's being hit, and the names under it are the hitters
	const reviveBeat = !!(revive && revive.kind === "beatemup");
	const reviveHolderGame = !!(revive && (revive.kind === "potato" || revive.kind === "cup" || reviveBeat));
	const reviveHolder = String((revive && revive.holder) || "");
	const holderFs = Math.max(48, Math.min(110, Math.floor((STAGE_W - 120) / (Math.max(4, reviveHolder.length + 1) * 0.55))));
	// vote 'em out: the standings, and how many of them go
	// vote 'em up shares the board; only the colour and the words at the end change
	const reviveVoteUp = !!(revive && revive.kind === "voteup");
	const reviveVote = !!(revive && (revive.kind === "vote" || reviveVoteUp));
	const voteBoard: { name: string; votes: number }[] = revive && Array.isArray(revive.board) ? revive.board : [];
	const voteTop = Math.max(1, Number((revive && revive.topCount) || 1));
	// weenie hunt: the phrase nobody may say, and who said it if somebody did
	const reviveWeenie = !!(revive && revive.kind === "weenie");
	const weeniePhrase = String((revive && revive.phrase) || "");
	const weenieFs = Math.max(44, Math.min(110, Math.floor((STAGE_W - 120) / (Math.max(4, weeniePhrase.length + 2) * 0.55))));
	const weenieBy = String((revive && revive.saidBy) || "");
	// these four can run for minutes, so their clock reads as one once it's over a minute
	const reviveLongClock = reviveRollCall || ((reviveHolderGame || reviveVote || reviveWeenie || reviveBff || reviveMonkey) && reviveLeft > 60000);
	const reviveTitleFs = Math.max(reviveDrop ? 48 : 56, Math.min(reviveDrop ? 90 : 110, Math.floor((STAGE_W - 120) / (Math.max(4, reviveTitle.length) * 0.55))));
	const reviveUnit = String((revive && revive.unit) || "SUB POINTS");
	// the instruction line wraps rather than shrinking past legibility, so it only needs a floor
	const reviveSub = String((revive && revive.subtitle) || "");
	const reviveSubFs = Math.max(30, Math.min(46, Math.floor((STAGE_W - 120) / (Math.max(8, reviveSub.length) * 0.55))));
	// the clock is smaller when it shares the frame with an instruction line, so the two fit
	// a roll call shares it with the person being called, and runs minutes rather than seconds
	const reviveClockFs = reviveDrop ? (reviveArt ? 110 : 130) : revive && revive.kind === "rollcall" ? 100 : reviveHolderGame || reviveVote || reviveWeenie ? 110 : reviveSub ? 150 : 200;
	const reviveResult = revivePhase === "won" ? String(revive.winText || "") : revivePhase === "lost" ? String(revive.failText || "") : "";
	const reviveResultFs = Math.max(56, Math.min(130, Math.floor((STAGE_W - 120) / (Math.max(4, reviveResult.length) * 0.55))));
	const reviveResultSound = revivePhase === "won" ? revive.winSound : revivePhase === "lost" ? revive.failSound : "";
	const reviveResultVolume = revivePhase === "won" ? Number(revive.winVolume) : revive ? Number(revive.failVolume) : 1;
	const lost = revivePhase === "lost";

	// a game's count sound: once per step up of the count, on a fresh Audio each time so a quick run of passes
	// overlaps instead of every one cutting the last off. the first sight of a run (a reload mid-game) only
	// notes where the count is — it doesn't play the whole backlog.
	const countSeen = useRef<{ nonce: string; pts: number }>({ nonce: "", pts: 0 });
	const countAt = useRef(0);
	const countSound = String((revive && revive.countSound) || "");
	const countVolume = Math.min(1, Math.max(0, Number(revive && revive.countVolume !== undefined ? revive.countVolume : 1)));
	useEffect(() => {
		const seen = countSeen.current;
		const up = seen.nonce === reviveNonce && revivePts > seen.pts;
		countSeen.current = { nonce: reviveNonce, pts: revivePts };
		if (!up || !reviveRunning || !countSound)
			return;
		// a burst (a gift bomb's worth of monkeys) is capped at a dozen a second rather than a wall of noise
		const now = Date.now();
		if (now - countAt.current < 80)
			return;
		countAt.current = now;
		try {
			const a = new Audio(`/media/${encodeURIComponent(countSound)}`);
			a.volume = countVolume;
			a.play().catch(() => {});
		} catch {}
	}, [reviveNonce, revivePts, reviveRunning, countSound, countVolume]);

	if (!token || (!active && !showBoost && !showBomb && !reviveActive && !showJuke))
		return <style>{TRANSPARENT_BODY_CSS}</style>;

	const transparent = cfg.bgColor === "transparent";
	const revealed = phase === "reveal";

	// how big the landed prize's name and blurb draw. one line when it fits at a legible size, otherwise
	// wrapped at the floor — the same 0.55em-per-glyph estimate the sale banner uses for its name.
	const revealName = String((prize && prize.name) || "???");
	const revealBlurb = String((prize && prize.blurb) || "");
	const fitOneLine = (text: string, max: number, floor: number, width: number) =>
		Math.max(floor, Math.min(max, Math.floor(width / (Math.max(4, text.length) * 0.55))));
	const revealNameFs = fitOneLine(revealName, 72, 44, STAGE_W - 100);
	const revealBlurbFs = fitOneLine(revealBlurb, 40, 28, STAGE_W - 100);

	const wrap: React.CSSProperties = {
		position: "fixed",
		inset: 0,
		margin: 0,
		overflow: "hidden",
		background: cfg.bgColor,
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
	};

	// the colour the title and the winning tile pulse in: the wonder box has its own, the mystery box uses
	// its title colour (the yellow it always glowed). handed to the keyframes as css variables.
	const pulseHex = /^#[0-9a-f]{6}$/i.test(String((state && state.pulseColor) || "")) ? String(state.pulseColor) : cfg.titleColor;
	const isWonder = !!(state && state.kind === "wonder" && active);
	// the michelin box (hell's slophouse's kitchen events) gets a kitchen look: michelin stars round the title, a
	// red-and-white checked tablecloth rail above and below the reel, and tiles framed like plates
	const isMichelin = !!(state && state.kind === "michelin" && active);
	const rail: React.CSSProperties = {
		width: STAGE_W - 60,
		height: 14,
		backgroundImage: `repeating-conic-gradient(${pulseHex} 0% 25%, #ffffff 0% 50%)`,
		backgroundSize: "28px 28px",
		borderTop: "2px solid #000",
		borderBottom: "2px solid #000",
		boxShadow: "0 0 10px rgba(0,0,0,0.7)",
	};
	const stage: React.CSSProperties = {
		["--mb-pulse" as any]: `${pulseHex}f2`,
		["--mb-pulse-soft" as any]: `${pulseHex}8c`,
		position: "relative",
		width: STAGE_W,
		height: STAGE_H,
		flex: "0 0 auto",
		transform: `scale(${scale})`,
		transformOrigin: "center center",
		overflow: "hidden",
		fontFamily: "'Staatliches', cursive",
		display: "flex",
		flexDirection: "column",
		alignItems: "center",
		justifyContent: "center",
		textAlign: "center",
	};

	// a hard black edge on everything, so the overlay stays readable wherever it sits over the scene
	const outline = "2px 2px 0 #000, -2px 2px 0 #000, 2px -2px 0 #000, -2px -2px 0 #000, 0 0 24px rgba(0,0,0,0.9)";

	// one tile on the reel. the winning tile grows and glows once the spin has stopped on it.
	const card = (id: string, key: string, isWinner: boolean) => {
		const p = byId[id];
		const src = p ? prizeImageSrc(p.image) : "";
		return (
			<div
				key={key}
				style={{
					width: CARD,
					height: CARD,
					marginRight: GAP,
					flex: "0 0 auto",
					borderRadius: 18,
					background: isMichelin ? "radial-gradient(circle, rgba(255,255,255,0.22) 0 58%, rgba(0,0,0,0.6) 60%)" : "rgba(0,0,0,0.55)",
					border: `4px solid ${isWinner ? (isMichelin ? pulseHex : cfg.titleColor) : "rgba(255,255,255,0.35)"}`,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					overflow: "hidden",
					boxSizing: "border-box",
					transform: isWinner ? "scale(1.06)" : "none",
					animation: isWinner ? "mb-glow 900ms ease-in-out infinite" : undefined,
					transition: "transform 250ms ease-out, border-color 250ms linear",
				}}
			>
				{src ? (
					<img src={src} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
				) : (
					// a prize with no art still has to be something to look at, so it shows its own name
					<div
						style={{
							color: cfg.nameColor,
							// room for about two lines of it across the tile; longer names shrink toward the floor
							fontSize: Math.max(20, Math.min(34, Math.floor((CARD - 20) * 2 / (Math.max(4, String((p && p.name) || "?").length) * 0.55)))),
							lineHeight: 1.1,
							padding: 10,
							overflowWrap: "anywhere",
							wordBreak: "break-word",
							textShadow: outline,
						}}
					>
						{(p && p.name) || "?"}
					</div>
				)}
			</div>
		);
	};

	return (
		<div style={wrap} ref={wrapRef}>
			{transparent && <style>{TRANSPARENT_BODY_CSS}</style>}
			<style>{CSS}</style>

			{/* the spin music, keyed on the open so a back-to-back second box restarts it from the top rather
			    than carrying on mid-track. deliberately NOT looped: it's a stinger the length of one open, and
			    looping it would leave the tail of the last spin playing under the reveal.
			    gated on `active` as well as the setting: a bonfire sale or a timebomb keeps this page on
			    screen with no box open, and without that guard a source reconnecting (or a scene switching
			    back) during one would mount this element fresh and blast the stinger over nothing. */}
			{cfg.music && active && (
				<audio
					key={`m${nonce}`}
					src={`/media/${encodeURIComponent(cfg.music)}`}
					autoPlay
					ref={(el) => { if (el) el.volume = cfg.volume; }}
				/>
			)}

			{/* a sale's own music, looped for exactly as long as it runs. keyed on when the sale STARTED, not
			    on when it ends, so a second sale extending the first carries on playing instead of jumping
			    back to the top of the track — and a source that joins halfway simply comes in mid-loop,
			    which is what a loop is for. */}
			{showBoost && boost.sound && (
				<audio
					key={`b${boost.startedAt}`}
					src={`/media/${encodeURIComponent(boost.sound)}`}
					autoPlay
					loop
					ref={(el) => { if (el) el.volume = boost.volume; }}
				/>
			)}

			{/* the same for a timebomb: looped for as long as the freeze holds, keyed on when the freeze began
			    so every contribution that pushes the deadline out extends the music rather than restarting it */}
			{showBomb && bomb.sound && (
				<audio
					key={`tb${bomb.startedAt}`}
					src={`/media/${encodeURIComponent(bomb.sound)}`}
					autoPlay
					loop
					ref={(el) => { if (el) el.volume = bomb.volume; }}
				/>
			)}

			{/* the challenge's music, looped for exactly as long as the clock runs and keyed on the run so a second
			    start begins it from the top. it stops the moment the run is decided — the result has its own sound
			    and the two would fight. */}
			{reviveRunning && revive.music && (
				<audio
					key={`qr${reviveNonce}`}
					src={`/media/${encodeURIComponent(revive.music)}`}
					autoPlay
					loop
					ref={(el) => { if (el) el.volume = Number(revive.musicVolume); }}
				/>
			)}

			{/* a drop's sting, once, as it appears */}
			{dropCue && reviveActive && revive.startSound && (
				<audio
					key={`qrd${dropCue}`}
					src={`/media/${encodeURIComponent(revive.startSound)}`}
					autoPlay
					ref={(el) => { if (el) el.volume = Number(revive.startVolume); }}
				/>
			)}

			{/* the win or the fail sound, once, as it's decided */}
			{reviveCue && reviveResultSound && (
				<audio
					key={`qrr${reviveCue}`}
					src={`/media/${encodeURIComponent(reviveResultSound)}`}
					autoPlay
					ref={(el) => { if (el) el.volume = Number(reviveResultVolume); }}
				/>
			)}

			{/* the jukebox: one long clip, once, keyed on its run so a replacement starts fresh. a source that
			    joins partway through (a reload, a scene switch) seeks to where the track is, off the server's
			    start time, rather than starting the seven-minute clip over. when it ends, the server is told
			    which run finished so the tab stops saying it's playing. */}
			{showJuke && (
				<audio
					key={`jk${jukeNonce}`}
					src={`/media/${encodeURIComponent(juke.track)}`}
					autoPlay
					ref={(el) => { if (el) el.volume = Number(juke.volume); }}
					onLoadedMetadata={(e) => {
						const el = e.currentTarget;
						const offset = (Date.now() - Number(juke.startedAt || 0)) / 1000;
						if (offset > 2 && Number.isFinite(el.duration) && offset < el.duration)
							el.currentTime = offset;
					}}
					onEnded={() => {
						try {
							if (ws && ws.readyState === WebSocket.OPEN)
								ws.send(JSON.stringify({ event: "jukeboxEnded", nonce: jukeNonce }));
						} catch {}
					}}
				/>
			)}

			{/* the prize's own sound, once, as the reel stops on it */}
			{prize && prize.sound && landCue && active && (
				<audio
					key={`p${landCue}`}
					src={`/media/${encodeURIComponent(prize.sound)}`}
					autoPlay
					ref={(el) => { if (el) el.volume = prize.volume; }}
				/>
			)}

			<div style={stage}>
				{showBomb && (
					<div
						style={bombBig ? {
							// the middle of the frame, which it can have to itself: an open is refused while a
							// freeze is running, so the only time a reel shares the screen with this is the few
							// seconds of the reveal that started it — and that's what the other branch is for.
							position: "absolute",
							inset: 0,
							display: "flex",
							flexDirection: "column",
							alignItems: "center",
							justifyContent: "center",
							zIndex: 5,
						} : {
							// the prize is still being revealed underneath, so stay out of its way
							position: "absolute",
							top: showBoost ? saleH : 0,
							left: 0,
							right: 0,
							padding: "10px 0 14px",
							background: "linear-gradient(180deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0) 100%)",
							zIndex: 5,
						}}
					>
						<div style={{ animation: "mb-rock 700ms ease-in-out infinite" }}>
							<div
								style={{
									animation: "mb-flash 420ms steps(1, end) infinite",
									color: cfg.titleColor,
									fontSize: bombFs,
									lineHeight: 0.95,
									letterSpacing: "0.03em",
									WebkitTextStrokeWidth: bombBig ? "6px" : "4px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
									textShadow: "0 0 44px rgba(120,220,255,0.95), 0 8px 0 rgba(0,0,0,0.55)",
								}}
							>
								{bomb.reason}
							</div>
						</div>
						<div
							style={{
								color: cfg.nameColor,
								fontSize: bombBig ? 44 : 30,
								letterSpacing: "0.12em",
								marginTop: bombBig ? 4 : 0,
								textShadow: outline,
							}}
						>
							TIMER FROZEN
						</div>
						{/* whole seconds. the tenths were a number nobody could read off a moving screen anyway,
						    and they made the one thing chat is watching look busy rather than urgent. */}
						<div
							style={{
								color: bombLeft <= 5000 ? cfg.titleColor : cfg.nameColor,
								fontSize: bombBig ? 190 : 56,
								lineHeight: 0.9,
								WebkitTextStrokeWidth: bombBig ? "7px" : "4px",
								WebkitTextStrokeColor: "#000",
								paintOrder: "stroke fill",
								textShadow: "0 0 50px rgba(120,220,255,0.9), 0 10px 0 rgba(0,0,0,0.5)",
								animation: bombLeft <= 5000
									? "mb-panic 380ms ease-in-out infinite"
									: "mb-beat 1000ms ease-in-out infinite",
							}}
						>
							{bombSecs}
						</div>
						{bombGoalMs > 0 && (
							<div
								key={bombGoalPaid ? "paid" : "goal"}
								style={{
									color: bombGoalPaid ? "#5bff8a" : cfg.nameColor,
									fontSize: bombBig ? 36 : 24,
									letterSpacing: "0.06em",
									marginTop: bombBig ? 10 : 2,
									textShadow: outline,
									animation: bombGoalPaid ? "mb-pop 420ms ease-out both" : undefined,
								}}
							>
								{bombGoalPaid
									? `SURVIVED! ${String(bomb.goalWhat || "").toUpperCase()}`
									: `KEEP IT ALIVE ${countdown(bombGoalLeft)} FOR ${String(bomb.goalWhat || "A REWARD").toUpperCase()}`}
							</div>
						)}
					</div>
				)}

				{showBoost && (
					<div
						style={{
							position: "absolute",
							top: 0,
							left: 0,
							right: 0,
							padding: saleBig ? "26px 0 30px" : "10px 0 14px",
							background: "linear-gradient(180deg, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0) 100%)",
							zIndex: 5,
						}}
					>
						{/* two rhythms, deliberately out of step: a slow rock on the outside and a fast flash on
						    the type itself. that mismatch is most of why the firesale reads as loud rather than
						    as a caption, and this is the same trick at the same speeds. */}
						<div style={{ animation: "mb-rock 700ms ease-in-out infinite" }}>
							<div
								style={{
									animation: "mb-flash 420ms steps(1, end) infinite",
									color: cfg.titleColor,
									fontSize: saleFs,
									lineHeight: 0.95,
									letterSpacing: "0.03em",
									WebkitTextStrokeWidth: saleBig ? "6px" : "4px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
									textShadow: "0 0 40px rgba(255,140,0,0.9), 0 8px 0 rgba(0,0,0,0.55)",
								}}
							>
								{boost.reason}
							</div>
						</div>
						<div
							style={{
								color: cfg.nameColor,
								fontSize: saleSubFs,
								lineHeight: 1.1,
								marginTop: saleBig ? 6 : 2,
								textShadow: outline,
							}}
						>
							EVERYTHING IS WORTH{" "}
							<span
								style={{
									color: cfg.titleColor,
									fontSize: Math.round(saleSubFs * 1.5),
									WebkitTextStrokeWidth: "3px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
									textShadow: "0 0 26px rgba(255,140,0,0.95)",
								}}
							>
								x{boost.factor}
							</span>{" "}
							— {countdown(boostLeft)}
						</div>
					</div>
				)}

				{/* over the reel, not instead of it: a chant prize starts its clock the moment the reel lands, so
				    for the few seconds of the reveal this sits on top of the prize that started it — with a
				    backdrop, so the strip underneath doesn't fight the numbers */}
				{reviveActive && (
					<div
						style={{
							position: "absolute",
							inset: 0,
							display: "flex",
							flexDirection: "column",
							alignItems: "center",
							justifyContent: "center",
							background: active ? "rgba(0,0,0,0.72)" : undefined,
							zIndex: 6,
						}}
					>
						{reviveDrop && (
							<div
								key={`drop${reviveNonce}`}
								style={{
									color: cfg.nameColor,
									fontSize: 48,
									lineHeight: 1,
									letterSpacing: "0.16em",
									WebkitTextStrokeWidth: "3px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
									textShadow: "0 0 30px rgba(255,212,0,0.9)",
									animation: "mb-pop 420ms ease-out both",
								}}
							>
								{reviveKicker}
							</div>
						)}
						{/* the reward's art, as the power-up itself: it bobs while it's there to be grabbed, and glows
						    once it's been had */}
						{reviveArt && (
							<div
								style={{
									width: 150,
									height: 150,
									margin: "8px 0 6px",
									borderRadius: 18,
									overflow: "hidden",
									animation: revivePhase === "won" ? "mb-glow 900ms ease-in-out infinite" : reviveRunning ? "mb-bob 1200ms ease-in-out infinite" : undefined,
									opacity: lost ? 0.35 : 1,
									filter: lost ? "grayscale(1)" : undefined,
									transition: "opacity 400ms linear",
								}}
							>
								<img src={reviveArt} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
							</div>
						)}
						<div
							style={{
								color: cfg.titleColor,
								fontSize: reviveTitleFs,
								lineHeight: 1,
								letterSpacing: "0.04em",
								WebkitTextStrokeWidth: "5px",
								WebkitTextStrokeColor: "#000",
								paintOrder: "stroke fill",
								textShadow: "0 0 40px rgba(255,212,0,0.8), 0 6px 0 rgba(0,0,0,0.55)",
								animation: reviveRunning ? "mb-bob 1200ms ease-in-out infinite" : undefined,
							}}
						>
							{reviveTitle}
						</div>
						{/* the instruction, popped in afresh each round (keyed on the round) so a new chant announces
						    itself rather than quietly swapping the words */}
						{revive.subtitle && (
							<div
								key={`sub${reviveNonce}-${reviveRound}`}
								style={{
									color: cfg.nameColor,
									fontSize: reviveSubFs,
									lineHeight: 1.1,
									marginTop: 8,
									padding: "0 40px",
									letterSpacing: "0.04em",
									textShadow: outline,
									animation: reviveRunning ? "mb-pop 420ms ease-out both" : undefined,
								}}
							>
								{reviveRounds > 1 && (
									<span style={{ color: cfg.titleColor, WebkitTextStrokeWidth: "2px", WebkitTextStrokeColor: "#000", paintOrder: "stroke fill", marginRight: 18 }}>
										ROUND {Math.max(1, reviveRound)}/{reviveRounds}
									</span>
								)}
								{revive.subtitle}
							</div>
						)}

						{reviveRunning ? (<>
							{/* the clock is the whole game, so it gets the middle of the frame and the panic beat
							    under five seconds, exactly as the timebomb's does */}
							<div
								style={{
									color: reviveLeft <= 5000 ? "#ff4b4b" : cfg.nameColor,
									fontSize: reviveClockFs,
									lineHeight: 0.9,
									marginTop: 10,
									WebkitTextStrokeWidth: "7px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
									textShadow: "0 0 50px rgba(255,212,0,0.7), 0 10px 0 rgba(0,0,0,0.5)",
									animation: reviveLeft <= 5000
										? "mb-panic 380ms ease-in-out infinite"
										: "mb-beat 1000ms ease-in-out infinite",
								}}
							>
								{reviveLongClock ? countdown(reviveLeft) : reviveSecs}
							</div>
							{/* a scramble's letters take the place of the count — they're what chat is staring at. a secret
							    phrase puts its hint there, the same way */}
							{reviveRollCall ? (
								<div key={`call${rollCalled}${revive.callAt || 0}`} style={{ marginTop: 6, animation: "mb-pop 420ms ease-out both" }}>
									{rollCalled ? (<>
										<div style={{ color: cfg.nameColor, fontSize: 30, letterSpacing: "0.14em", textShadow: outline }}>NOW CALLING</div>
										<div
											style={{
												color: cfg.titleColor,
												fontSize: rollNameFs,
												lineHeight: 1.05,
												WebkitTextStrokeWidth: "4px",
												WebkitTextStrokeColor: "#000",
												paintOrder: "stroke fill",
												textShadow: "0 0 40px rgba(255,212,0,0.8), 0 6px 0 rgba(0,0,0,0.55)",
											}}
										>
											@{rollCalled}
										</div>
										<div style={{ color: cfg.nameColor, fontSize: 40, marginTop: 4, textShadow: outline }}>
											SAY <span style={{ color: cfg.titleColor }}>&ldquo;{rollPhrase.toUpperCase()}&rdquo;</span>
											<span style={{ color: rollLeft <= 5000 ? "#ff4b4b" : cfg.nameColor, marginLeft: 18 }}>{rollSecs}s</span>
										</div>
									</>) : (
										<div style={{ color: cfg.nameColor, fontSize: 40, textShadow: outline, opacity: 0.85 }}>WAITING FOR CHATTERS…</div>
									)}
									<div style={{ color: cfg.nameColor, fontSize: 34, letterSpacing: "0.1em", marginTop: 14, textShadow: outline }}>
										<span key={`ans${revivePts}`} style={{ display: "inline-block", color: cfg.titleColor, animation: "mb-pop 300ms ease-out both" }}>{revivePts}</span>
										{" "}ANSWERED{rollEach > 0 ? ` · +${countdown(revivePts * rollEach * 1000)}` : ""}
									</div>
									{reviveNames.length > 0 && (
										<div style={{ color: cfg.nameColor, fontSize: 26, lineHeight: 1.2, marginTop: 8, padding: "0 60px", textShadow: outline, opacity: 0.85 }}>
											{reviveNames.slice(-6).map((n, i) => (
												<span key={`${n}${i}`} style={{ marginRight: 14 }}>@{n}</span>
											))}
										</div>
									)}
								</div>
							) : reviveHolderGame ? (
								<div key={`hold${revive.holderAt || 0}`} style={{ marginTop: 6, animation: "mb-pop 420ms ease-out both" }}>
									<div style={{ color: cfg.nameColor, fontSize: 30, letterSpacing: "0.14em", textShadow: outline }}>
										{reviveBeat ? "GETTING BEAT UP" : revive.kind === "potato" ? "HOLDING THE POTATO" : "IT"}
									</div>
									<div
										style={{
											color: reviveBeat ? "#ff4b4b" : revive.kind === "potato" ? "#ff8a3d" : cfg.titleColor,
											fontSize: holderFs,
											lineHeight: 1.05,
											WebkitTextStrokeWidth: "4px",
											WebkitTextStrokeColor: "#000",
											paintOrder: "stroke fill",
											textShadow: "0 0 40px rgba(255,140,40,0.85), 0 6px 0 rgba(0,0,0,0.55)",
											animation: revive.kind === "potato" && reviveLeft <= 5000 ? "mb-panic 380ms ease-in-out infinite" : undefined,
										}}
									>
										@{reviveHolder}
									</div>
									<div style={{ color: cfg.nameColor, fontSize: 34, letterSpacing: "0.1em", marginTop: 10, textShadow: outline }}>
										<span key={`p${revivePts}`} style={{ display: "inline-block", color: cfg.titleColor, animation: "mb-pop 300ms ease-out both" }}>{revivePts}</span>
										{" "}{reviveUnit}
										{(revive.kind === "potato" || reviveBeat) && Number(revive.rewardSeconds) > 0 ? ` · +${countdown(revivePts * Number(revive.rewardSeconds) * 1000)}` : ""}
										{reviveBeat && Number(revive.timeoutSeconds) > 0 ? ` · ${countdown(revivePts * Number(revive.timeoutSeconds) * 1000)} TIMEOUT` : ""}
									</div>
									{reviveBeat ? (reviveNames.length > 0 && (
										<div style={{ color: cfg.nameColor, fontSize: 26, lineHeight: 1.2, marginTop: 8, padding: "0 60px", textShadow: outline, opacity: 0.85 }}>
											{reviveNames.slice(-6).map((n, i) => (
												<span key={`${n}${i}`} style={{ marginRight: 14 }}>👊 @{n}</span>
											))}
										</div>
									)) : reviveNames.length > 1 && (
										<div style={{ color: cfg.nameColor, fontSize: 26, lineHeight: 1.2, marginTop: 8, padding: "0 60px", textShadow: outline, opacity: 0.85 }}>
											{reviveNames.slice(-6, -1).map((n, i) => (
												<span key={`${n}${i}`} style={{ marginRight: 14 }}>@{n} →</span>
											))}
										</div>
									)}
								</div>
							) : reviveVote ? (
								<div style={{ marginTop: 10, width: 640 }}>
									{voteBoard.length === 0 ? (
										<div style={{ color: cfg.nameColor, fontSize: 40, textShadow: outline, opacity: 0.85 }}>NO VOTES YET</div>
									) : voteBoard.slice(0, 6).map((v, i) => (
										<div
											key={v.name}
											style={{
												display: "flex",
												justifyContent: "space-between",
												fontSize: i < voteTop ? 44 : 32,
												lineHeight: 1.15,
												color: i < voteTop ? (reviveVoteUp ? "#4bff7a" : "#ff4b4b") : cfg.nameColor,
												textShadow: outline,
												opacity: i < voteTop ? 1 : 0.8,
											}}
										>
											<span>{i + 1}. @{v.name}</span>
											<span key={`${v.name}${v.votes}`} style={{ display: "inline-block", animation: "mb-pop 300ms ease-out both" }}>{v.votes}</span>
										</div>
									))}
								</div>
							) : reviveWeenie ? (
								<div style={{ marginTop: 10 }}>
									<div style={{ color: cfg.nameColor, fontSize: 34, letterSpacing: "0.14em", textShadow: outline }}>DON&apos;T SAY</div>
									<div
										style={{
											color: cfg.titleColor,
											fontSize: weenieFs,
											lineHeight: 1.05,
											padding: "0 40px",
											WebkitTextStrokeWidth: "4px",
											WebkitTextStrokeColor: "#000",
											paintOrder: "stroke fill",
											textShadow: "0 0 40px rgba(255,212,0,0.8), 0 6px 0 rgba(0,0,0,0.55)",
											animation: "mb-pop 420ms ease-out both",
										}}
									>
										&ldquo;{weeniePhrase.toUpperCase()}&rdquo;
									</div>
								</div>
							) : reviveAlgebra ? (
								<div style={{ marginTop: 14, padding: "0 40px" }}>
									<div
										style={{
											color: cfg.titleColor,
											fontSize: equationFs,
											lineHeight: 1.15,
											fontFamily: "'Azeret Mono', monospace",
											fontWeight: 700,
											WebkitTextStrokeWidth: "3px",
											WebkitTextStrokeColor: "#000",
											paintOrder: "stroke fill",
											textShadow: "0 0 30px rgba(255,212,0,0.6), 0 5px 0 rgba(0,0,0,0.55)",
											animation: "mb-pop 420ms ease-out both",
										}}
									>
										{equation}
									</div>
									<div style={{ color: cfg.nameColor, fontSize: 34, marginTop: 12, textShadow: outline }}>
										TYPE x IN CHAT
										{wrongAnswers > 0 && (
											<span key={`wa${wrongAnswers}`} style={{ display: "inline-block", marginLeft: 18, color: "#ff4b4b", animation: "mb-pop 300ms ease-out both" }}>
												{wrongAnswers} WRONG
											</span>
										)}
									</div>
								</div>
							) : reviveShell ? (
								shellRow
							) : reviveGuess ? (
								<div style={{ marginTop: 10 }}>
									{/* the range pops each time a miss closes it in, so chat sees its guess land */}
									<div
										key={`rng${guessLow}_${guessHigh}`}
										style={{
											color: cfg.titleColor,
											fontSize: guessRangeFs,
											lineHeight: 1,
											WebkitTextStrokeWidth: "4px",
											WebkitTextStrokeColor: "#000",
											paintOrder: "stroke fill",
											textShadow: "0 0 40px rgba(255,212,0,0.8), 0 6px 0 rgba(0,0,0,0.55)",
											animation: "mb-pop 420ms ease-out both",
										}}
									>
										{guessLow} – {guessHigh}
									</div>
									{guessLast !== null && (
										<div key={`gs${revive.guessAt || 0}`} style={{ color: cfg.nameColor, fontSize: 40, marginTop: 10, textShadow: outline, animation: "mb-pop 300ms ease-out both" }}>
											{guessLast} — <span style={{ color: cfg.titleColor }}>{guessWay === "higher" ? "HIGHER ▲" : "LOWER ▼"}</span>
											{guessBy && <span style={{ fontSize: 28, opacity: 0.85, marginLeft: 14 }}>@{guessBy}</span>}
										</div>
									)}
								</div>
							) : reviveSecret && reviveHintImage ? (
								<div style={{ marginTop: 14, animation: "mb-pop 420ms ease-out both" }}>
									<img
										src={reviveHintImage}
										alt=""
										style={{
											maxWidth: STAGE_W - 160,
											maxHeight: reviveDrop ? 260 : 340,
											objectFit: "contain",
											filter: "drop-shadow(0 6px 0 rgba(0,0,0,0.55)) drop-shadow(0 0 30px rgba(255,212,0,0.5))",
										}}
									/>
								</div>
							) : reviveScramble || reviveSecret ? (
								<div
									style={{
										color: cfg.titleColor,
										fontSize: reviveSecret ? reviveHintFs : reviveLettersFs,
										lineHeight: reviveSecret ? 1.1 : 1,
										marginTop: 14,
										padding: reviveSecret ? "0 40px" : 0,
										letterSpacing: reviveSecret ? "0.03em" : "0.12em",
										WebkitTextStrokeWidth: "4px",
										WebkitTextStrokeColor: "#000",
										paintOrder: "stroke fill",
										textShadow: "0 0 40px rgba(255,212,0,0.8), 0 6px 0 rgba(0,0,0,0.55)",
										animation: "mb-pop 420ms ease-out both",
									}}
								>
									{reviveSecret ? `“${reviveHint}”` : reviveLetters}
								</div>
							) : (<>
							<div style={{ color: cfg.nameColor, fontSize: reviveDrop ? 54 : 64, lineHeight: 1, marginTop: reviveDrop ? 10 : 18, textShadow: outline }}>
								<span
									key={reviveInfection || reviveBff || reviveMonkey ? `inf${revivePts}` : undefined}
									style={{
										display: "inline-block",
										color: reviveFlinch ? "#ff4b4b" : cfg.titleColor,
										WebkitTextStrokeWidth: "3px",
										WebkitTextStrokeColor: "#000",
										paintOrder: "stroke fill",
										// a chant flinches when a streak breaks; an infection pops each time it spreads
										animation: reviveFlinch ? "mb-panic 300ms ease-in-out 2" : reviveInfection || reviveBff || reviveMonkey ? "mb-pop 300ms ease-out both" : undefined,
									}}
								>
									{revivePts}
								</span>
								{!reviveInfection && !reviveBff && !reviveMonkey && <>{" / "}{reviveGoal}</>}
							</div>
							<div style={{ color: cfg.nameColor, fontSize: 34, letterSpacing: "0.14em", marginTop: 2, textShadow: outline }}>
								{reviveCount ? <>NEXT UP: <span style={{ color: cfg.titleColor }}>{Number(revive.next)}</span></> : reviveUnit}
							</div>
							{/* who's caught it, newest last — the names are what make it spread, since seeing yours
							    go up is the moment you go looking for somebody to @ */}
							{(reviveInfection || reviveMonkey) && reviveNames.length > 0 && (
								<div
									style={{
										color: cfg.nameColor,
										fontSize: 30,
										lineHeight: 1.2,
										marginTop: 16,
										padding: "0 60px",
										textShadow: outline,
										opacity: 0.9,
									}}
								>
									{reviveNames.slice(-6).map((n, i, arr) => (
										<span key={`${n}${i}`} style={{ color: i === arr.length - 1 ? "#ff4b4b" : cfg.nameColor, marginRight: 14 }}>
											@{n}
										</span>
									))}
								</div>
							)}
							{reviveBff && revivePairs.length > 0 && pairRow(false)}
							{/* how far along they are, at a glance — what chat reads from across the room */}
							{!reviveInfection && !reviveBff && !reviveMonkey && <div
								style={{
									width: 700,
									height: 34,
									marginTop: 18,
									borderRadius: 17,
									border: "4px solid #000",
									background: "rgba(0,0,0,0.6)",
									overflow: "hidden",
									boxSizing: "border-box",
								}}
							>
								<div
									style={{
										width: `${Math.round(reviveFill * 100)}%`,
										height: "100%",
										background: cfg.titleColor,
										boxShadow: "0 0 24px rgba(255,212,0,0.9)",
										transition: "width 300ms ease-out",
									}}
								/>
							</div>}
							</>)}
						</>) : (<>
							<div style={{ animation: "mb-pop 420ms ease-out both", marginTop: 20 }}>
								<div
									style={{
										color: lost ? "#ff4b4b" : cfg.titleColor,
										fontSize: reviveResultFs,
										lineHeight: 1,
										WebkitTextStrokeWidth: "5px",
										WebkitTextStrokeColor: "#000",
										paintOrder: "stroke fill",
										textShadow: lost
											? "0 0 50px rgba(255,60,60,0.9), 0 8px 0 rgba(0,0,0,0.55)"
											: "0 0 50px rgba(255,212,0,0.9), 0 8px 0 rgba(0,0,0,0.55)",
										animation: lost ? "mb-pulse 900ms ease-in-out infinite" : "mb-glow 900ms ease-in-out infinite",
										borderRadius: 24,
										padding: "6px 30px",
									}}
								>
									{reviveResult || (lost ? "FAILED" : "REVIVED!")}
								</div>
							</div>
							<div style={{ color: cfg.nameColor, fontSize: 44, marginTop: 22, textShadow: outline }}>
								{reviveHolderGame
									? (reviveBeat ? `@${reviveHolder} TOOK ${revivePts} HIT${revivePts === 1 ? "" : "S"}` : `@${reviveHolder} ${revive.kind === "potato" ? "GOT BURNED" : "WINS"}`)
									: reviveVote
									? (voteBoard.length ? (reviveVoteUp ? "WINNER:" : "VOTED OUT:") : "NOBODY GOT A VOTE")
									: reviveWeenie
									? (weenieBy ? `@${weenieBy} SAID "${weeniePhrase.toUpperCase()}"` : `NOBODY SAID "${weeniePhrase.toUpperCase()}"`)
									: reviveAlgebra
									? (revivePhase === "won" ? `@${String(revive.winner || "")} — x = ${String(revive.xAnswer || "")}` : `x = ${String(revive.xAnswer || "")}`)
									: reviveShell
									? (shellPick ? `@${String(revive.shellPickedBy || revive.shellPlayer || "")} PICKED #${shellPick} — IT WAS #${shellAnswer}` : `IT WAS UNDER #${shellAnswer}`)
									: reviveGuess
									? `IT WAS ${String(revive.answer || "")}`
									: reviveScramble || reviveSecret
									? `IT WAS "${String(revive.answer || "").toUpperCase()}"`
									: reviveInfection || reviveRollCall || reviveBff || reviveMonkey ? `${revivePts} ${reviveUnit}` : `${revivePts} / ${reviveGoal} ${reviveUnit}`}
							</div>
							{reviveBff && revivePairs.length > 0 && pairRow(true)}
							{reviveShell && shellRow}
							{reviveVote && voteBoard.length > 0 && (
								<div style={{ color: reviveVoteUp ? "#4bff7a" : "#ff4b4b", fontSize: voteTop > 4 ? 32 : 42, lineHeight: 1.2, marginTop: 8, padding: "0 50px", textShadow: outline }}>
									{voteBoard.slice(0, voteTop).map((v) => (
										<span key={v.name} style={{ display: "inline-block", marginRight: 18 }}>@{v.name} ({v.votes})</span>
									))}
								</div>
							)}
							{/* a count is everybody's: the names of the run that made it, all of them, wrapping and
							    shrinking as the list grows */}
							{reviveCount && revivePhase === "won" && reviveCounters.length > 0 && (
								<div
									style={{
										color: cfg.titleColor,
										fontSize: reviveCounters.length > 24 ? 22 : reviveCounters.length > 12 ? 28 : 36,
										lineHeight: 1.25,
										marginTop: 10,
										padding: "0 50px",
										textShadow: outline,
									}}
								>
									{reviveCounters.map((n, i) => (
										<span key={`${n}${i}`} style={{ display: "inline-block", marginRight: 16 }}>@{n}</span>
									))}
								</div>
							)}
							{/* who finished it, for a drop — the name is the payoff for whoever typed the last one */}
							{reviveDrop && reviveWinner && revivePhase === "won" && !(reviveCount && reviveCounters.length) && (
								<div style={{ color: cfg.titleColor, fontSize: 40, marginTop: 8, textShadow: outline }}>
									@{reviveWinner}
								</div>
							)}
						</>)}
					</div>
				)}

				{active && (<>
				<div
					style={{
						color: cfg.titleColor,
						fontSize: 86,
						lineHeight: 1,
						letterSpacing: "0.04em",
						WebkitTextStrokeWidth: "5px",
						WebkitTextStrokeColor: "#000",
						paintOrder: "stroke fill",
						textShadow: `0 0 40px ${pulseHex}cc, 0 6px 0 rgba(0,0,0,0.55)`,
						// the wonder box's title pulses in its own colour the whole time it's up
						animation: [
							revealed ? "" : "mb-bob 1200ms ease-in-out infinite",
							isWonder || isMichelin ? "mb-title-pulse 900ms ease-in-out infinite" : "",
						].filter((a) => a).join(", ") || undefined,
					}}
				>
					{/* the wonder box spins here too, under its own name */}
					{isMichelin ? <>
						<span style={{ fontSize: 54, verticalAlign: "middle", marginRight: 18 }}>★★★</span>
						{String(state.title || "MICHELIN BOX")}
						<span style={{ fontSize: 54, verticalAlign: "middle", marginLeft: 18 }}>★★★</span>
					</> : String(state.title || "MYSTERY BOX")}
				</div>
				<div style={{ color: cfg.nameColor, fontSize: 40, marginBottom: 18, textShadow: outline }}>
					{state.opener}
				</div>

				{isMichelin && <div style={{ ...rail, marginBottom: 6 }} />}
				{/* the reel. a fixed window with the strip sliding under it, and a marker over the middle:
				    with padding either side the strip no longer ends on the winner, so the centre is where
				    the result is and nothing else says so. */}
				<div
					style={{
						position: "relative",
						width: STAGE_W - 60,
						height: CARD + 20,
						overflow: "hidden",
						maskImage: "linear-gradient(90deg, transparent 0, #000 12%, #000 88%, transparent 100%)",
						WebkitMaskImage: "linear-gradient(90deg, transparent 0, #000 12%, #000 88%, transparent 100%)",
					}}
				>
					{/* the stop line: two ticks, top and bottom, drawn OVER the tiles. they're taller than the
					    gap the strip leaves, so behind them the last third of each arrow was clipped by the
					    card it was pointing at — and clipped hardest at the reveal, when the winning tile
					    grows. in front they point AT the prize and stay whole, which is the job. the drop
					    shadow is what keeps them legible over the art they now overlap. */}
					{[0, 1].map((edge) => (
						<div
							key={edge}
							style={{
								position: "absolute",
								left: "50%",
								[edge ? "bottom" : "top"]: 0,
								width: 0,
								height: 0,
								marginLeft: -14,
								borderLeft: "14px solid transparent",
								borderRight: "14px solid transparent",
								[edge ? "borderBottom" : "borderTop"]: `18px solid ${cfg.titleColor}`,
								filter: "drop-shadow(0 0 4px rgba(0,0,0,0.9))",
								zIndex: 3,
							}}
						/>
					))}

					<div
						ref={stripRef}
						style={{
							position: "absolute",
							top: 10,
							// the strip's origin is the centre of the window, so a translate of -pos*STEP puts
							// tile `pos` under the marker
							left: (STAGE_W - 60) / 2 - CARD / 2,
							display: "flex",
							willChange: "transform",
							zIndex: 1,
						}}
					>
						{reel.map((id, i) => card(id, `${id}-${i}`, revealed && i === landIndex))}
					</div>
				</div>

				{isMichelin && <div style={{ ...rail, marginTop: 6 }} />}
				{/* the prize, once it's landed. the reel stays on screen underneath it — seeing what it stopped
				    on is the whole payoff, so nothing covers it. */}
				{/* sized to the words, and allowed to WRAP: the name and the line under it are whatever the
				    operator typed, and at a fixed size a long one ran straight off both sides of the 4:3 frame.
				    the name shrinks to fit one line down to a floor, then wraps rather than shrinking into
				    illegibility; the blurb does the same at its own sizes. the box grows to hold the lines, up
				    to the room the frame has left under the reel, and clips only past that. */}
				<div
					style={{
						minHeight: 150,
						maxHeight: 250,
						width: STAGE_W - 80,
						display: "flex",
						flexDirection: "column",
						justifyContent: "center",
						overflow: "hidden",
					}}
				>
					{revealed && prize && (
						<div style={{ animation: "mb-pop 420ms ease-out both" }}>
							<div
								style={{
									color: cfg.titleColor,
									fontSize: revealNameFs,
									lineHeight: 1,
									overflowWrap: "anywhere",
									wordBreak: "break-word",
									WebkitTextStrokeWidth: revealNameFs >= 56 ? "4px" : "3px",
									WebkitTextStrokeColor: "#000",
									paintOrder: "stroke fill",
								}}
							>
								{prize.name || "???"}
							</div>
							{prize.blurb && (
								<div
									style={{
										color: cfg.nameColor,
										fontSize: revealBlurbFs,
										lineHeight: 1.15,
										marginTop: 6,
										overflowWrap: "anywhere",
										wordBreak: "break-word",
										textShadow: outline,
									}}
								>
									{prize.blurb}
								</div>
							)}
						</div>
					)}
				</div>
				</>)}
			</div>

			{/* every prize's art, fetched once and never drawn: the first spin of a session would otherwise be
			    the browser loading images one tile at a time as they scroll into view */}
			<div style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", opacity: 0 }}>
				{prizes.map((p, i) => (p.image ? <img key={`${p.id}-${i}`} src={prizeImageSrc(p.image)} alt="" /> : null))}
			</div>
		</div>
	);
};

export default MysteryBox;
