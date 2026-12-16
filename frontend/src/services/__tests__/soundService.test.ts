import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

interface RecordedOscillator {
	type: string;
	freq: number;
}

// Oscillators created during a single test run, in creation order.
let created: RecordedOscillator[] = [];
let createdPans: number[] = [];
let throwOnConstruct = false;
let disableStereoPanner = false;

class FakeOscillatorNode {
	type = "sine";
	private record: RecordedOscillator;
	frequency = {
		exponentialRampToValueAtTime: () => {},
		setValueAtTime: (value: number) => {
			this.record.freq = value;
		},
	};
	constructor(record: RecordedOscillator) {
		this.record = record;
	}
	connect() {}
	start() {}
	stop() {}
	disconnect() {}
}

class FakeGainNode {
	gain = {
		setValueAtTime: () => {},
		linearRampToValueAtTime: () => {},
		exponentialRampToValueAtTime: () => {},
	};
	connect() {}
	disconnect() {}
}

class FakeStereoPannerNode {
	pan = {
		setValueAtTime: (value: number) => {
			createdPans.push(value);
		},
	};
	connect() {}
	disconnect() {}
}

class FakeAudioContext {
	currentTime = 0;
	state: "running" | "suspended" = "running";
	destination = {};

	constructor() {
		if (throwOnConstruct) {
			throw new Error("AudioContext unavailable");
		}
	}

	createOscillator() {
		const record: RecordedOscillator = { type: "sine", freq: 0 };
		const node = new FakeOscillatorNode(record);
		// The service sets node.type after construction; mirror it back so the
		// recorded oscillator reflects the final type at assertion time.
		created.push(record);
		return new Proxy(node, {
			set(target, prop, value) {
				if (prop === "type") record.type = value as string;
				return Reflect.set(target, prop, value);
			},
		});
	}

	createGain() {
		return new FakeGainNode();
	}

	get createStereoPanner(): (() => FakeStereoPannerNode) | undefined {
		if (disableStereoPanner) return undefined;
		return () => new FakeStereoPannerNode();
	}

	resume() {
		return Promise.resolve();
	}
}

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
		setItem: (k: string, v: string) => {
			map.set(k, String(v));
		},
		removeItem: (k: string) => {
			map.delete(k);
		},
		clear: () => {
			map.clear();
		},
		key: (i: number) => Array.from(map.keys())[i] ?? null,
		get length() {
			return map.size;
		},
	} as Storage;
}

async function loadService() {
	vi.resetModules();
	const mod = await import("../soundService");
	return mod.soundService;
}

beforeEach(() => {
	created = [];
	createdPans = [];
	throwOnConstruct = false;
	disableStereoPanner = false;
	vi.stubGlobal("localStorage", createMemoryStorage());
	vi.stubGlobal("AudioContext", FakeAudioContext as unknown as typeof AudioContext);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("soundService", () => {
	describe("frequency synthesis", () => {
		it("plays a low triangle tone at 140Hz on move()", async () => {
			const soundService = await loadService();
			soundService.move();
			expect(created).toHaveLength(1);
			expect(created[0].freq).toBe(140);
			expect(created[0].type).toBe("triangle");
		});

		it("plays a descending two-tone triangle on capture()", async () => {
			const soundService = await loadService();
			soundService.capture();
			expect(created.map((o) => o.freq)).toEqual([300, 220]);
			expect(created.every((o) => o.type === "triangle")).toBe(true);
		});

		it("plays a repeated 880Hz alert on check()", async () => {
			const soundService = await loadService();
			soundService.check();
			expect(created.map((o) => o.freq)).toEqual([880, 880]);
		});

		it("plays a four-note rising arpeggio on promote()", async () => {
			const soundService = await loadService();
			soundService.promote();
			expect(created.map((o) => o.freq)).toEqual([440, 550, 660, 880]);
		});
	});

	describe("enable / disable state", () => {
		it("produces no audio while disabled", async () => {
			const soundService = await loadService();
			soundService.setEnabled(false);
			soundService.move();
			expect(created).toHaveLength(0);
			expect(soundService.isEnabled()).toBe(false);
		});

		it("toggle() flips and reports the new state", async () => {
			const soundService = await loadService();
			const first = soundService.toggle();
			expect(first).toBe(false);
			const second = soundService.toggle();
			expect(second).toBe(true);
		});

		it("clamps volume into the 0..1 range", async () => {
			const soundService = await loadService();
			soundService.setVolume(5);
			expect(soundService.getVolume()).toBe(1);
			soundService.setVolume(-2);
			expect(soundService.getVolume()).toBe(0);
		});
	});

	describe("sound packs and preview", () => {
		it("switches sound pack and persists to localStorage", async () => {
			const soundService = await loadService();
			soundService.setSoundPack("modern-digital");
			expect(soundService.getSoundPack()).toBe("modern-digital");
			expect(localStorage.getItem("chesster_sound_pack")).toBe("modern-digital");
		});

		it("previews sound using previewSound()", async () => {
			const soundService = await loadService();
			soundService.previewSound("move");
			expect(created).toHaveLength(1);
			soundService.previewSound("capture");
			expect(created.length).toBeGreaterThan(1);
		});
	});

	describe("error handling", () => {
		it("does not throw when AudioContext construction fails", async () => {
			const soundService = await loadService();
			throwOnConstruct = true;
			expect(() => soundService.move()).not.toThrow();
			expect(created).toHaveLength(0);
		});
	});

	describe("spatial stereo panning (#799)", () => {
		it("maps board files a..h to expected stereo pan values for white orientation", async () => {
			vi.resetModules();
			const { getFilePanValue } = await import("../soundService");

			expect(getFilePanValue("a4", "white")).toBe(-0.75);
			expect(getFilePanValue("b2", "white")).toBe(-0.5);
			expect(getFilePanValue("c5", "white")).toBe(-0.25);
			expect(getFilePanValue("d4", "white")).toBe(0);
			expect(getFilePanValue("e4", "white")).toBe(0);
			expect(getFilePanValue("f6", "white")).toBe(0.25);
			expect(getFilePanValue("g1", "white")).toBe(0.5);
			expect(getFilePanValue("h8", "white")).toBe(0.75);
			expect(getFilePanValue(undefined, "white")).toBe(0);
			expect(getFilePanValue("z9", "white")).toBe(0);
		});

		it("inverts pan coordinates for black orientation", async () => {
			vi.resetModules();
			const { getFilePanValue } = await import("../soundService");

			expect(getFilePanValue("a4", "black")).toBe(0.75);
			expect(getFilePanValue("c3", "black")).toBe(0.25);
			expect(getFilePanValue("d4", "black")).toBe(0);
			expect(getFilePanValue("h5", "black")).toBe(-0.75);
		});

		it("routes move sounds through StereoPannerNode with computed pan", async () => {
			const soundService = await loadService();
			soundService.setSpatialAudioEnabled(true);

			soundService.playMoveSound("move", "a4", "white");
			soundService.playMoveSound("move", "h5", "white");
			soundService.playMoveSound("move", "a4", "black");

			expect(createdPans).toEqual([-0.75, 0.75, 0.75]);
		});

		it("bypasses StereoPannerNode when spatial audio is disabled", async () => {
			const soundService = await loadService();
			soundService.setSpatialAudioEnabled(false);

			soundService.playMoveSound("move", "a4", "white");

			expect(created).toHaveLength(1);
			expect(createdPans).toEqual([]);
		});

		it("falls back gracefully when createStereoPanner is unsupported", async () => {
			disableStereoPanner = true;
			const soundService = await loadService();
			soundService.setSpatialAudioEnabled(true);

			expect(() => soundService.playMoveSound("move", "h8", "white")).not.toThrow();
			expect(created).toHaveLength(1);
			expect(createdPans).toEqual([]);
		});
	});
});
