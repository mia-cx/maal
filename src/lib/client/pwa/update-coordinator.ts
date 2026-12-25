import { uuidv7 } from 'uuidv7';

import {
	pauseAllLocalCommits,
	resumeAllLocalCommits,
	waitForLocalCommitsToDrain
} from '$lib/client/local/commit-activity.js';
import { subscribeLocalDatabaseEvents } from '$lib/client/local/database-events.js';
import {
	isServiceWorkerEvent,
	isUpdateChannelMessage,
	type UpdateChannelMessage
} from '$lib/pwa/messages.js';

const CHANNEL_NAME = 'maal-pwa-updates-v1';
const HEARTBEAT_MS = 5_000;
const LIVE_TAB_MS = 15_000;

export type PwaUpdateStatus =
	'idle' | 'available' | 'preparing' | 'waiting-for-tabs' | 'activating' | 'reload-required';

export interface PwaUpdateState {
	readonly status: PwaUpdateStatus;
	readonly version: string | null;
	readonly critical: boolean;
	readonly message: string | null;
}

type Listener = (state: PwaUpdateState) => void;
type PrepareUpdateMessage = Extract<UpdateChannelMessage, { type: 'PREPARE_UPDATE' }>;

const UPDATING_STATUSES: ReadonlySet<PwaUpdateStatus> = new Set([
	'preparing',
	'waiting-for-tabs',
	'activating'
]);

interface UpdateWorker {
	readonly scriptURL: string;
	readonly state?: string;
	postMessage(message: unknown): void;
	addEventListener(type: 'statechange', listener: () => void): void;
	removeEventListener(type: 'statechange', listener: () => void): void;
}

interface UpdateRegistration {
	readonly waiting: UpdateWorker | null;
	readonly installing: UpdateWorker | null;
	addEventListener(type: 'updatefound', listener: () => void): void;
	removeEventListener(type: 'updatefound', listener: () => void): void;
}

interface UpdateServiceWorkerContainer {
	readonly ready: Promise<UpdateRegistration>;
	readonly controller: unknown;
	addEventListener(
		type: 'message',
		listener: (event: { data: unknown; source: UpdateWorker | null }) => void
	): void;
	addEventListener(type: 'controllerchange', listener: () => void): void;
	removeEventListener(
		type: 'message',
		listener: (event: { data: unknown; source: UpdateWorker | null }) => void
	): void;
	removeEventListener(type: 'controllerchange', listener: () => void): void;
}

interface UpdateChannel {
	postMessage(message: unknown): void;
	addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
	close(): void;
}

export interface PwaUpdateTimers {
	setInterval(callback: () => void, delay?: number): ReturnType<typeof setInterval>;
	clearInterval(handle: ReturnType<typeof setInterval>): void;
	setTimeout(callback: () => void, delay?: number): ReturnType<typeof setTimeout>;
	clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export interface PwaUpdateRuntime {
	readonly serviceWorker: UpdateServiceWorkerContainer | null;
	readonly createChannel: (name: string) => UpdateChannel;
	readonly createId: () => string;
	readonly now: () => number;
	readonly timers: PwaUpdateTimers;
	readonly pauseCommits: (reason: string) => void;
	readonly resumeCommits: (reason: string) => void;
	readonly drainCommits: () => Promise<void>;
	readonly reload: () => void;
}

const browserTimers = (): PwaUpdateTimers => {
	const receiver = globalThis;
	return {
		setInterval: (callback, delay) => receiver.setInterval(callback, delay),
		clearInterval: (handle) => receiver.clearInterval(handle),
		setTimeout: (callback, delay) => receiver.setTimeout(callback, delay),
		clearTimeout: (handle) => receiver.clearTimeout(handle)
	};
};

const browserRuntime = (): PwaUpdateRuntime => ({
	serviceWorker:
		typeof navigator === 'undefined'
			? null
			: (navigator.serviceWorker as unknown as UpdateServiceWorkerContainer),
	createChannel: (name) => new BroadcastChannel(name),
	createId: uuidv7,
	now: Date.now,
	timers: browserTimers(),
	pauseCommits: pauseAllLocalCommits,
	resumeCommits: resumeAllLocalCommits,
	drainCommits: waitForLocalCommitsToDrain,
	reload: () => window.location.reload()
});

export class PwaUpdateCoordinator {
	readonly tabId: string;
	#runtime: PwaUpdateRuntime;
	#channel: UpdateChannel | null = null;
	#registration: UpdateRegistration | null = null;
	#workerVersions = new WeakMap<UpdateWorker, string>();
	#listeners = new Set<Listener>();
	#peers = new Map<string, number>();
	#readyTabs = new Set<string>();
	/**
	 * The requests that pause this tab's commits, by ID. Critical ones cannot be cancelled. Each ends
	 * when its tab closes, see `#recoverAbandonedRequests`.
	 */
	#preparedRequests = new Map<string, PrepareUpdateMessage>();
	// A queued PREPARE_UPDATE must not reinstate a cancelled request's commit pause.
	#cancelledRequests = new Set<string>();
	/** The update request this tab started, re-sent to any tab that is not ready yet. */
	#request: PrepareUpdateMessage | null = null;
	#heartbeat: ReturnType<typeof setInterval> | null = null;
	#activationTimeout: ReturnType<typeof setTimeout> | null = null;
	#activationRetryWorker: UpdateWorker | null = null;
	#unsubscribeDatabaseEvents: (() => void) | null = null;
	#removeServiceWorkerListeners: (() => void) | null = null;
	#removeRegistrationListener: (() => void) | null = null;
	#removeInstallingListener: (() => void) | null = null;
	#lifecycle = 0;
	#started = false;
	#state: PwaUpdateState = { status: 'idle', version: null, critical: false, message: null };

	constructor(runtime: PwaUpdateRuntime = browserRuntime()) {
		this.#runtime = runtime;
		this.tabId = runtime.createId();
	}

	subscribe(listener: Listener): () => void {
		this.#listeners.add(listener);
		listener(this.#state);
		return () => this.#listeners.delete(listener);
	}

	async start(): Promise<void> {
		const serviceWorker = this.#runtime.serviceWorker;
		if (!serviceWorker || this.#started) return;
		this.#started = true;
		const lifecycle = ++this.#lifecycle;
		try {
			this.#channel = this.#runtime.createChannel(CHANNEL_NAME);
			this.#channel.addEventListener('message', (event) => this.#receiveChannel(event.data));
			const receiveServiceWorkerMessage = (event: {
				data: unknown;
				source: UpdateWorker | null;
			}) => {
				if (!this.#started || !isServiceWorkerEvent(event.data)) return;
				if (event.data.type !== 'UPDATE_WAITING' || !event.source) return;
				if (
					this.#registration &&
					event.source !== this.#registration.waiting &&
					event.source !== this.#registration.installing
				)
					return;
				this.#workerVersions.set(event.source, event.data.version);
				this.#announceUpdate(event.data.version, event.data.critical);
			};
			const handleControllerChange = () => {
				if (!this.#started || !this.#updating()) return;
				this.#post({
					type: 'RELOAD',
					tabId: this.tabId,
					version: this.#state.version ?? 'unknown'
				});
				this.#runtime.reload();
			};
			serviceWorker.addEventListener('message', receiveServiceWorkerMessage);
			serviceWorker.addEventListener('controllerchange', handleControllerChange);
			this.#removeServiceWorkerListeners = () => {
				serviceWorker.removeEventListener('message', receiveServiceWorkerMessage);
				serviceWorker.removeEventListener('controllerchange', handleControllerChange);
			};
			this.#unsubscribeDatabaseEvents = subscribeLocalDatabaseEvents((event) => {
				if (!this.#started) return;
				this.#setState({
					status: 'reload-required',
					version: this.#state.version,
					critical: true,
					message:
						event.type === 'blocked'
							? 'Another tab is waiting to finish a database upgrade.'
							: 'Local storage changed in another tab. Reload to continue safely.'
				});
			});
			this.#sendHeartbeat();
			this.#heartbeat = this.#runtime.timers.setInterval(() => this.#sendHeartbeat(), HEARTBEAT_MS);
			const registration = await serviceWorker.ready;
			if (!this.#started || lifecycle !== this.#lifecycle) return;
			this.#registration = registration;
			this.#watchRegistration(registration);
			if (registration.waiting && !this.#updating()) {
				if (this.#state.critical && this.#state.version) void this.activate();
				else registration.waiting.postMessage({ type: 'GET_VERSION' });
			}
		} catch (error) {
			if (this.#started && lifecycle === this.#lifecycle) this.dispose();
			throw error;
		}
	}

	dispose(): void {
		if (!this.#started && !this.#channel) return;
		this.#started = false;
		this.#lifecycle += 1;
		if (this.#heartbeat !== null) this.#runtime.timers.clearInterval(this.#heartbeat);
		if (this.#activationTimeout !== null) {
			this.#runtime.timers.clearTimeout(this.#activationTimeout);
		}
		this.#heartbeat = null;
		this.#activationTimeout = null;
		this.#removeInstallingListener?.();
		this.#removeRegistrationListener?.();
		this.#removeServiceWorkerListeners?.();
		this.#removeInstallingListener = null;
		this.#removeRegistrationListener = null;
		this.#removeServiceWorkerListeners = null;
		this.#unsubscribeDatabaseEvents?.();
		this.#unsubscribeDatabaseEvents = null;
		this.#channel?.close();
		this.#channel = null;
		this.#registration = null;
		this.#request = null;
		this.#readyTabs.clear();
		this.#peers.clear();
		this.#resumeCommits();
	}

	async activate(): Promise<void> {
		if (!this.#state.version || !this.#registration) return;
		this.#readyTabs.clear();
		this.#setState({ ...this.#state, status: 'preparing', message: 'Finishing local changes…' });
		const message: PrepareUpdateMessage = {
			type: 'PREPARE_UPDATE',
			tabId: this.tabId,
			requestId: this.#runtime.createId(),
			version: this.#state.version,
			critical: this.#state.critical
		};
		this.#request = message;
		this.#post(message);
		await this.#prepareTab(message);
	}

	/** Abandons the pending update in every tab, so local saving resumes everywhere. */
	cancel(): void {
		if (this.#state.status === 'activating') return;
		for (const [requestId, { critical }] of this.#preparedRequests) {
			if (critical) continue;
			this.#post({ type: 'CANCEL_UPDATE', tabId: this.tabId, requestId });
			this.#abandonUpdate(requestId);
		}
	}

	#watchRegistration(registration: UpdateRegistration): void {
		const updateFound = () => {
			this.#removeInstallingListener?.();
			this.#removeInstallingListener = null;
			const installing = registration.installing;
			if (!installing) return;
			const stateChanged = () => {
				if (!this.#started) return;
				if (installing.state !== 'installed' || !this.#runtime.serviceWorker?.controller) return;
				installing.postMessage({ type: 'GET_VERSION' });
				// The worker that was still installing when activation was attempted is waiting now.
				this.#tryActivation();
			};
			installing.addEventListener('statechange', stateChanged);
			this.#removeInstallingListener = () =>
				installing.removeEventListener('statechange', stateChanged);
		};
		registration.addEventListener('updatefound', updateFound);
		this.#removeRegistrationListener = () =>
			registration.removeEventListener('updatefound', updateFound);
	}

	#announceUpdate(version: string, critical: boolean): void {
		if (this.#updating()) {
			if (this.#state.status === 'activating') return;
			if (version === this.#state.version) {
				this.#tryActivation();
				return;
			}
			// Supersession retires even critical requests; user cancellation still cannot.
			for (const requestId of this.#preparedRequests.keys()) {
				this.#post({ type: 'SUPERSEDE_UPDATE', tabId: this.tabId, requestId, version, critical });
				this.#abandonUpdate(requestId);
			}
		}
		this.#setState({ status: 'available', version, critical, message: null });
		this.#post({ type: 'UPDATE_AVAILABLE', tabId: this.tabId, version, critical });
		if (critical) void this.activate();
	}

	#receiveChannel(value: unknown): void {
		if (!isUpdateChannelMessage(value) || value.tabId === this.tabId) return;
		this.#peers.set(value.tabId, this.#runtime.now());
		switch (value.type) {
			case 'HEARTBEAT':
				this.#peers.set(value.tabId, value.sentAt);
				// A tab opened after PREPARE_UPDATE went out still has to drain before activation.
				if (this.#request && !this.#readyTabs.has(value.tabId)) this.#post(this.#request);
				break;
			case 'UPDATE_AVAILABLE':
				if (this.#state.status === 'idle') {
					this.#setState({
						status: 'available',
						version: value.version,
						critical: value.critical,
						message: null
					});
				}
				break;
			case 'PREPARE_UPDATE':
				void this.#prepareTab(value);
				break;
			case 'UPDATE_READY':
				if (value.requestId === this.#request?.requestId) {
					this.#readyTabs.add(value.tabId);
					this.#tryActivation();
				}
				break;
			case 'UPDATE_PREPARING':
				break;
			case 'CANCEL_UPDATE':
				if (!this.#preparedRequests.get(value.requestId)?.critical) {
					this.#abandonUpdate(value.requestId);
				}
				break;
			case 'SUPERSEDE_UPDATE': {
				if (this.#state.status === 'activating') break;
				const prepared = this.#preparedRequests.has(value.requestId);
				this.#abandonUpdate(value.requestId);
				if (prepared && this.#preparedRequests.size === 0) {
					this.#setState({
						status: 'available',
						version: value.version,
						critical: value.critical,
						message: null
					});
				}
				break;
			}
			case 'RELOAD':
				this.#runtime.reload();
				break;
		}
	}

	async #prepareTab(message: PrepareUpdateMessage): Promise<void> {
		if (!this.#started || this.#cancelledRequests.has(message.requestId)) return;
		const lifecycle = this.#lifecycle;
		if (message.tabId !== this.tabId) {
			this.#post({ type: 'UPDATE_PREPARING', tabId: this.tabId, requestId: message.requestId });
		}
		const pauseReason = `service-worker-update:${message.requestId}`;
		if (!this.#preparedRequests.has(message.requestId)) {
			this.#runtime.pauseCommits(pauseReason);
			this.#preparedRequests.set(message.requestId, message);
		}
		this.#setState({
			status: 'preparing',
			version: message.version,
			critical: message.critical,
			message: 'Finishing local changes…'
		});
		await this.#runtime.drainCommits();
		if (!this.#started || lifecycle !== this.#lifecycle) return;
		if (!this.#preparedRequests.has(message.requestId)) return;
		if (message.tabId === this.tabId) {
			this.#readyTabs.add(this.tabId);
			if (this.#activationTimeout !== null) {
				this.#runtime.timers.clearTimeout(this.#activationTimeout);
			}
			this.#activationTimeout = this.#runtime.timers.setTimeout(() => {
				this.#activationTimeout = null;
				this.#tryActivation();
			}, 250);
		} else {
			this.#post({ type: 'UPDATE_READY', tabId: this.tabId, requestId: message.requestId });
		}
	}

	#tryActivation(): void {
		if (this.#state.status === 'activating') return;
		if (!this.#request || !this.#readyTabs.has(this.tabId)) return;
		if (!this.#state.version) return;
		const waiting = this.#registration?.waiting ?? null;
		if (!waiting) {
			this.#watchInstallingForActivation();
			return;
		}
		// A registration can replace its waiting worker before that worker announces its version.
		if (this.#workerVersions.get(waiting) !== this.#request.version) {
			waiting.postMessage({ type: 'GET_VERSION' });
			return;
		}
		const now = this.#runtime.now();
		const livePeers = [...this.#peers]
			.filter(([, seenAt]) => now - seenAt <= LIVE_TAB_MS)
			.map(([tabId]) => tabId);
		if (!livePeers.every((tabId) => this.#readyTabs.has(tabId))) {
			this.#setState({
				...this.#state,
				status: 'waiting-for-tabs',
				message: 'Waiting for another open Maal tab…'
			});
			return;
		}
		waiting.postMessage({
			type: 'SKIP_WAITING',
			version: this.#state.version
		});
		this.#setState({ ...this.#state, status: 'activating' });
	}

	/** Retries activation once the worker that is still installing reaches `installed`. */
	#watchInstallingForActivation(): void {
		const installing = this.#registration?.installing ?? null;
		if (!installing || installing === this.#activationRetryWorker) return;
		this.#activationRetryWorker = installing;
		const stateChanged = () => {
			if (installing.state !== 'installed') return;
			this.#activationRetryWorker = null;
			installing.removeEventListener('statechange', stateChanged);
			this.#tryActivation();
		};
		installing.addEventListener('statechange', stateChanged);
	}

	#sendHeartbeat(): void {
		const now = this.#runtime.now();
		for (const [tabId, seenAt] of this.#peers) {
			if (now - seenAt > LIVE_TAB_MS) this.#peers.delete(tabId);
		}
		this.#post({ type: 'HEARTBEAT', tabId: this.tabId, sentAt: now });
		this.#recoverAbandonedRequests();
		if (this.#state.status === 'waiting-for-tabs') this.#tryActivation();
	}

	/**
	 * Ends the requests of tabs that closed before they could activate the update, so this tab can
	 * save again. A critical update starts again from here, which drains every open tab as usual. A tab
	 * that was only asleep gets the message when it wakes, and joins the new request.
	 */
	#recoverAbandonedRequests(): void {
		for (const { requestId, tabId, version, critical } of [...this.#preparedRequests.values()]) {
			if (tabId === this.tabId || this.#peers.has(tabId)) continue;
			this.#post({ type: 'SUPERSEDE_UPDATE', tabId: this.tabId, requestId, version, critical });
			this.#abandonUpdate(requestId);
			if (critical && this.#preparedRequests.size === 0 && this.#state.status === 'available') {
				void this.activate();
			}
		}
	}

	#abandonUpdate(requestId: string): void {
		this.#cancelledRequests.add(requestId);
		if (this.#request?.requestId === requestId) {
			this.#request = null;
			this.#readyTabs.clear();
			if (this.#activationTimeout !== null) {
				this.#runtime.timers.clearTimeout(this.#activationTimeout);
				this.#activationTimeout = null;
			}
		}
		if (this.#preparedRequests.delete(requestId)) {
			this.#runtime.resumeCommits(`service-worker-update:${requestId}`);
		}
		if (this.#preparedRequests.size === 0 && this.#updating()) {
			this.#setState({ ...this.#state, status: 'available', message: null });
		}
	}

	#resumeCommits(): void {
		for (const requestId of this.#preparedRequests.keys()) {
			this.#runtime.resumeCommits(`service-worker-update:${requestId}`);
		}
		this.#preparedRequests.clear();
	}

	#updating(): boolean {
		return UPDATING_STATUSES.has(this.#state.status);
	}

	#post(message: UpdateChannelMessage): void {
		this.#channel?.postMessage(message);
	}

	#setState(state: PwaUpdateState): void {
		this.#state = state;
		for (const listener of this.#listeners) listener(state);
	}
}

let singleton: PwaUpdateCoordinator | null = null;

export const getPwaUpdateCoordinator = (): PwaUpdateCoordinator =>
	(singleton ??= new PwaUpdateCoordinator());
