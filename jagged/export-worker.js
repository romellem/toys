// Module worker that renders and encodes exports off the main thread, so a
// big PNG doesn't freeze the page. The main thread sends each image once as an
// ImageBitmap; render jobs then refer to images by id.
import { exportBlob } from './render.js';

const bitmaps = new Map();

self.onmessage = async (e) => {
	const msg = e.data;

	if (msg.type === 'add') {
		bitmaps.get(msg.id)?.close();
		bitmaps.set(msg.id, msg.bitmap);
		return;
	}

	if (msg.type === 'drop') {
		for (const id of msg.ids) {
			bitmaps.get(id)?.close();
			bitmaps.delete(id);
		}
		return;
	}

	if (msg.type === 'render') {
		const { jobId, scene, opts } = msg;
		try {
			for (const it of scene.layout.items) {
				const bitmap = bitmaps.get(it.image.id);
				if (!bitmap) throw new Error('Image data is missing; please try again.');
				it.image.img = bitmap;
			}
			const blob = await exportBlob(scene, opts, (w, h) => new OffscreenCanvas(w, h));
			self.postMessage({ jobId, blob });
		} catch (err) {
			self.postMessage({ jobId, error: (err && err.message) || String(err) });
		}
	}
};
