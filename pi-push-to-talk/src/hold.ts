/**
 * Hold a key to dictate.
 *
 * [omp-windows patch] The hold is recognised from the OS key state
 * (`GlobalKey`), which calls `beginGlobal`; the physical key coming up ends
 * the dictation. Upstream's hold-Space state machine on the raw terminal path
 * is gone: OMP drops key-up records, and since OMP 19 the composer no longer
 * offers the editing calls it needed to take typed spaces back.
 */
import { trace } from "./debug.ts";
import type { DictationEditor } from "./editor.ts";
import { DictationSession, type SessionUi } from "./session.ts";
import type { Stt } from "./stt.ts";
import { keyDown, VK_SPACE } from "./win-keystate.ts";

/** [omp-windows patch] How often the OS key state is read while a hold is live. */
const RELEASE_POLL_MS = 25;

export type HoldDeps = {
	getEditor: () => DictationEditor | undefined;
	getStt: () => Promise<Stt>;
	notify: (message: string, level: "info" | "warning" | "error") => void;
	status: (text: string | undefined) => void;
	/** Indicator text for a blink phase, already coloured. */
	indicator: (state: "loading" | "listening", filled: boolean, client?: string) => string;
	/** Test seam; production uses DictationSession. */
	createSession?: (stt: Stt | Promise<Stt>, ui: SessionUi) => DictationSession;
	/** [omp-windows patch] A dictation session is starting (e.g. silence speech output). */
	onStart?: () => void;
	/** [omp-windows patch] A session ended with text in the editor (voice-only mode submits it). */
	onCommitted?: () => void;
};

export class SpaceHold {
	private readonly deps: HoldDeps;
	private session: DictationSession | undefined;
	/** The hold key is down, as far as this state machine knows. */
	private holding = false;
	private starting = false;
	private beginQueued = false;
	/** Bumped by each new hold and by cancel; an older begin must not claim it. */
	private holdId = 0;
	/** Resolves when the previous session finished its final decode. */
	private stopping: Promise<unknown> = Promise.resolve();
	/** [omp-windows patch] Reads the physical hold key while a hold is live. */
	private releasePoll: ReturnType<typeof setInterval> | undefined;
	/** [omp-windows patch] The key whose release ends the live hold. */
	private holdVk = VK_SPACE;

	constructor(deps: HoldDeps) {
		this.deps = deps;
	}

	/** Abandon any open session without committing, e.g. when the prompt is submitted. */
	cancel(): void {
		trace("cancel");
		this.holding = false;
		this.holdId++;
		this.beginQueued = false;
		this.stopReleasePoll();
		this.session?.cancel();
		this.session = undefined;
	}

	/** [omp-windows patch] Start a hold on key `vk`; the OS poll ends it. */
	beginGlobal(vk: number): void {
		if (this.session?.isActive() || this.starting) return;
		trace(`global key 0x${vk.toString(16)} held`);
		this.holdVk = vk;
		this.holding = true;
		this.holdId++;
		this.requestBegin(this.holdId);
	}

	private finish(): void {
		this.holding = false;
		this.stopReleasePoll();
		if (!this.session) return;
		this.stopping = this.session
			.stop()
			.then((committed) => {
				if (committed) this.deps.onCommitted?.();
			})
			.catch((error: unknown) => {
				this.deps.notify(`Dictation: ${String(error)}`, "error");
			});
	}

	/**
	 * [omp-windows patch] The terminal never reports the release on Windows, so
	 * watch the physical key from the moment a hold is recognised.
	 */
	private startReleasePoll(id: number): void {
		this.stopReleasePoll();
		if (keyDown(this.holdVk) === undefined) return;
		this.releasePoll = setInterval(() => {
			try {
				if (id !== this.holdId) {
					this.stopReleasePoll();
					return;
				}
				if (keyDown(this.holdVk) === false) {
					trace("release from OS key state");
					this.finish();
				}
			} catch (error) {
				this.stopReleasePoll();
				trace(`release poll failed: ${String(error)}`);
			}
		}, RELEASE_POLL_MS);
	}

	private stopReleasePoll(): void {
		if (this.releasePoll) {
			clearInterval(this.releasePoll);
			this.releasePoll = undefined;
		}
	}

	/** Start against the given hold; queue it when an older begin is still unwinding. */
	private requestBegin(id: number): void {
		if (id !== this.holdId) return;
		if (this.starting) {
			this.beginQueued = true;
			return;
		}
		void this.begin(id);
	}

	private async begin(id: number): Promise<void> {
		if (this.starting) {
			this.beginQueued = true;
			return;
		}
		this.starting = true;
		this.startReleasePoll(id);
		try {
			const editor = this.deps.getEditor();
			if (!editor) return;

			// A previous stop may still be decoding its tail; its text must land
			// before anything this session produces.
			await this.stopping;
			// A newer hold owns the composer and will start its own session.
			if (id !== this.holdId) return;
			// Released before capture began.
			if (!this.holding) return;

			const stt = this.deps.getStt();
			const ui: SessionUi = {
				preview: (text) => editor.preview(text),
				insert: (text) => editor.insert(text),
				status: (text) => this.deps.status(text),
				indicator: (state, filled, client) => this.deps.indicator(state, filled, client),
				notify: (message, level) => this.deps.notify(message, level),
			};
			const create = this.deps.createSession ?? ((engine, sessionUi) => new DictationSession(engine, sessionUi));
			const session = create(stt, ui);
			this.session = session;
			this.deps.onStart?.();
			await session.start();

			// Cancelled while the device was opening.
			if (id !== this.holdId) return;

			// Released while the capture device was opening: close it.
			if (!this.holding && (await session.stop())) this.deps.onCommitted?.();
		} catch (error) {
			this.deps.notify(`Dictation: ${String(error)}`, "error");
		} finally {
			this.starting = false;
			if (this.beginQueued) {
				this.beginQueued = false;
				if (this.holding && !this.session?.isActive()) this.requestBegin(this.holdId);
			}
		}
	}
}
