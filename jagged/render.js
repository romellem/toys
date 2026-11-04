// Canvas renderer shared by the live preview and the exporter.
import { shiftPts, baseV, toXY } from './geometry.js';

const BIG = 1e5;

function tracePoly(ctx, stack, pts) {
	ctx.beginPath();
	for (let i = 0; i < pts.length; i++) {
		const [u, v] = pts[i];
		const x = stack === 'vertical' ? u : v;
		const y = stack === 'vertical' ? v : u;
		if (i === 0) ctx.moveTo(x, y);
		else ctx.lineTo(x, y);
	}
	ctx.closePath();
}

export function hexToRgba(hex, alpha = 1) {
	let h = String(hex || '#000').replace('#', '');
	if (h.length === 3) h = h.split('').map((c) => c + c).join('');
	const n = parseInt(h.slice(0, 6), 16) || 0;
	return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Polygon covering piece i (in output coordinates). */
function piecePolygon(scene, i) {
	const { cuts, offsets } = scene;
	const off = offsets[i];
	const top = i === 0 ? [[-BIG, -BIG], [BIG, -BIG]] : shiftPts(cuts[i - 1].startPts, cuts[i - 1].b + off);
	const bottom = i === cuts.length ? [[BIG, BIG], [-BIG, BIG]] : shiftPts(cuts[i].endPts, cuts[i].a + off).reverse();
	return top.concat(bottom);
}

function drawShadows(ctx, scene, k) {
	const { stack, cuts, offsets, gv, settings } = scene;
	const blur = Math.max(0, Number(settings.shadowBlur) || 0);
	const offset = Number(settings.shadowOffset) || 0;
	const opacity = Math.max(0, Math.min(100, Number(settings.shadowOpacity) || 0)) / 100;
	if (opacity <= 0) return;
	const depth = Math.max(0, Number(settings.depth) || 0);
	const margin = blur * 2 + Math.abs(offset) + 8;

	// Shapes are drawn far off to the left and only their shadow is shifted
	// back into view, so the solid fill itself never shows.
	const shift = scene.outWidth + scene.outHeight + margin * 4 + 2000;
	const [ox, oy] = toXY(stack, 0, offset);

	ctx.save();
	ctx.translate(-shift, 0);
	ctx.shadowColor = hexToRgba(settings.shadowColor, opacity);
	ctx.shadowBlur = blur * k;
	ctx.shadowOffsetX = (ox + shift) * k;
	ctx.shadowOffsetY = oy * k;
	ctx.fillStyle = '#000';

	cuts.forEach((cut, i) => {
		const { uStart, uEnd } = cut;
		// Edge of the piece before the cut: a strip from inside that piece out
		// to its teeth. (With insets, the strip also follows the side seams; that
		// part is hidden under the next piece.)
		const c1 = cut.a + offsets[i];
		const back1 = c1 - margin / scene.cos;
		const strip1 = shiftPts(cut.endPts, c1).concat([
			[uEnd, baseV(scene, back1, uEnd)],
			[uStart, baseV(scene, back1, uStart)],
		]);
		tracePoly(ctx, stack, strip1);
		ctx.fill();

		// Edge of the piece after the cut.
		const c2 = c1 + gv;
		const back2 = c2 + (depth + margin) / scene.cos;
		const strip2 = shiftPts(cut.startPts, c2).concat([
			[uEnd, baseV(scene, back2, uEnd)],
			[uStart, baseV(scene, back2, uStart)],
		]);
		tracePoly(ctx, stack, strip2);
		ctx.fill();
	});
	ctx.restore();
}

/**
 * Draws the scene into `ctx` at scale `k` (output pixels -> canvas pixels).
 * The caller sizes the canvas to outWidth*k x outHeight*k.
 */
export function renderScene(ctx, scene, k = 1, { background = null, quality = 'high' } = {}) {
	const { stack, layout, cuts, offsets, settings, outWidth, outHeight } = scene;

	ctx.save();
	ctx.setTransform(k, 0, 0, k, 0, 0);
	ctx.clearRect(0, 0, outWidth, outHeight);
	if (background) {
		ctx.fillStyle = background;
		ctx.fillRect(0, 0, outWidth, outHeight);
	}
	if (!settings.gapTransparent) {
		ctx.fillStyle = settings.gapColor;
		ctx.fillRect(0, 0, outWidth, outHeight);
	}

	if (settings.shadow && cuts.length) drawShadows(ctx, scene, k);

	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = quality;

	for (let i = 0; i <= cuts.length; i++) {
		const off = offsets[i];
		// Only draw images that can show up in this piece.
		const vmin = i === 0 ? -Infinity : cuts[i - 1].b + cuts[i - 1].startMin;
		const vmax = i === cuts.length ? Infinity : cuts[i].a + cuts[i].endMax;

		ctx.save();
		tracePoly(ctx, stack, piecePolygon(scene, i));
		ctx.clip();
		const [tx, ty] = toXY(stack, 0, off);
		ctx.translate(tx, ty);
		for (const it of layout.items) {
			if (it.main + it.mainSize <= vmin || it.main >= vmax) continue;
			const [x, y] = toXY(stack, it.crossPos, it.main);
			const [w, h] = toXY(stack, it.crossSize, it.mainSize);
			ctx.drawImage(it.image.img, x, y, w, h);
		}
		ctx.restore();
	}

	ctx.restore();
}

function domCanvas(w, h) {
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	return canvas;
}

/**
 * Renders the scene at `scale` to a fresh canvas and returns a Blob. Runs on
 * the main thread (default) or in a worker when given an OffscreenCanvas
 * factory.
 */
export async function exportBlob(scene, { format = 'png', quality = 0.92, scale = 1 } = {}, makeCanvas = domCanvas) {
	const w = Math.max(1, Math.round(scene.outWidth * scale));
	const h = Math.max(1, Math.round(scene.outHeight * scale));
	const tooLarge = () => new Error(`The image (${w} × ${h}) is too large for this browser to export. Try a smaller scale.`);
	let canvas;
	let ctx;
	try {
		canvas = makeCanvas(w, h);
		ctx = canvas.getContext('2d');
	} catch {
		throw tooLarge();
	}
	if (!ctx) throw tooLarge();
	const isJpeg = format === 'jpeg';
	const s = scene.settings;
	renderScene(ctx, scene, w / scene.outWidth, {
		// JPEG has no alpha, so fill in something sensible behind everything.
		background: isJpeg ? (s.gapTransparent ? '#ffffff' : s.gapColor) : null,
		quality: 'high',
	});
	const type = isJpeg ? 'image/jpeg' : 'image/png';
	let blob;
	try {
		blob =
			typeof canvas.convertToBlob === 'function'
				? await canvas.convertToBlob({ type, quality: isJpeg ? quality : undefined })
				: await new Promise((resolve) => canvas.toBlob(resolve, type, isJpeg ? quality : undefined));
	} catch {
		throw tooLarge();
	}
	if (!blob) throw tooLarge();
	return blob;
}
