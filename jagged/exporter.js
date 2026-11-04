// Exports the result without blocking the page. Rendering and PNG/JPG
// encoding happen in a worker (export-worker.js) using OffscreenCanvas. If the
// browser can't do that, it falls back to the main thread.
import { exportBlob } from './render.js';

let worker = null;
let workerBroken = false;
// Image ids the worker already holds a bitmap for.
const sent = new Set();
const jobs = new Map();
let nextJobId = 1;

function supportsWorkerExport() {
	try {
		return (
			typeof Worker !== 'undefined' &&
			typeof createImageBitmap === 'function' &&
			typeof OffscreenCanvas !== 'undefined' &&
			typeof OffscreenCanvas.prototype.convertToBlob === 'function' &&
			!!new OffscreenCanvas(1, 1).getContext('2d')
		);
	} catch {
		return false;
	}
}

function disableWorker() {
	workerBroken = true;
	worker?.terminate();
	worker = null;
	sent.clear();
	// Anything still waiting gets redone on the main thread.
	const pending = [...jobs.values()];
	jobs.clear();
	for (const job of pending) job.fallback();
}

function getWorker() {
	if (workerBroken) return null;
	if (worker) return worker;
	if (!supportsWorkerExport()) {
		workerBroken = true;
		return null;
	}
	try {
		worker = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
	} catch {
		workerBroken = true;
		return null;
	}
	worker.onmessage = (e) => {
		const { jobId, blob, error } = e.data;
		const job = jobs.get(jobId);
		if (!job) return;
		jobs.delete(jobId);
		if (error) job.reject(new Error(error));
		else job.resolve(blob);
	};
	// Fires if the worker script can't load (e.g. no module-worker support).
	worker.onerror = (e) => {
		e.preventDefault();
		disableWorker();
	};
	worker.onmessageerror = () => disableWorker();
	return worker;
}

async function exportOnMainThread(scene, opts) {
	// Give the browser a frame to paint the "Exporting…" state first.
	await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
	return exportBlob(scene, opts);
}

/** A copy of the scene that can be posted to the worker (no DOM images). */
function plainScene(scene) {
	return {
		...scene,
		layout: {
			...scene.layout,
			items: scene.layout.items.map((it) => ({ ...it, image: { id: it.image.id } })),
		},
	};
}

/**
 * Renders `scene` to a PNG or JPEG Blob.
 * opts: { format: 'png' | 'jpeg', quality: 0..1, scale }
 */
export async function exportImage(scene, opts) {
	const w = getWorker();
	if (!w) return exportOnMainThread(scene, opts);

	try {
		// Forget images that are no longer part of the scene.
		const ids = new Set(scene.layout.items.map((it) => it.image.id));
		const stale = [...sent].filter((id) => !ids.has(id));
		if (stale.length) {
			w.postMessage({ type: 'drop', ids: stale });
			for (const id of stale) sent.delete(id);
		}
		// Send any images the worker hasn't seen yet (once each).
		for (const it of scene.layout.items) {
			const { id, img } = it.image;
			if (sent.has(id)) continue;
			const bitmap = await createImageBitmap(img);
			if (worker !== w) return exportOnMainThread(scene, opts);
			w.postMessage({ type: 'add', id, bitmap }, [bitmap]);
			sent.add(id);
		}
	} catch {
		disableWorker();
		return exportOnMainThread(scene, opts);
	}
	if (worker !== w) return exportOnMainThread(scene, opts);

	const jobId = nextJobId++;
	return new Promise((resolve, reject) => {
		jobs.set(jobId, {
			resolve,
			reject,
			fallback: () => exportOnMainThread(scene, opts).then(resolve, reject),
		});
		try {
			w.postMessage({ type: 'render', jobId, scene: plainScene(scene), opts });
		} catch {
			jobs.delete(jobId);
			disableWorker();
			exportOnMainThread(scene, opts).then(resolve, reject);
		}
	});
}
