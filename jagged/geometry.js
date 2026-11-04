// Pure geometry for jagged: image layout, edge shapes and the "scene" that
// both the preview and the exporter draw from.
//
// Coordinates: everything is computed in a (u, v) frame where v is the "main"
// axis (the axis that gets shortened) and u is the "cross" axis. For a
// horizontal cut the main axis is y; for a vertical cut it is x. `toXY`
// converts back to canvas coordinates.

// --- Edge shapes -----------------------------------------------------------

function sample(fn, n) {
	const pts = [];
	for (let i = 0; i < n; i++) {
		const t = i / n;
		pts.push([t, fn(t)]);
	}
	return pts;
}

function sampleDome(n) {
	// Semi-ellipse, sampled by angle so the steep ends get enough points.
	const pts = [];
	for (let i = 0; i < n; i++) {
		const phi = (Math.PI * i) / n;
		pts.push([(1 - Math.cos(phi)) / 2, Math.sin(phi)]);
	}
	return pts;
}

// Each periodic shape lists [t, h] points for one tooth: t in [0, 1) along the
// edge, h in [0, 1] is how far the tooth reaches into the removed area.
export const SHAPES = {
	zigzag: { label: 'Zigzag', periodic: true, points: [[0, 0], [0.5, 1]] },
	sine: { label: 'Wave', periodic: true, points: sample((t) => (1 - Math.cos(2 * Math.PI * t)) / 2, 32) },
	scallop: { label: 'Scallop', periodic: true, points: sampleDome(40) },
	saw: { label: 'Sawtooth', periodic: true, points: [[0, 0], [0.82, 1]] },
	square: { label: 'Square', periodic: true, points: [[0, 0], [0.06, 1], [0.5, 1], [0.56, 0]] },
	torn: { label: 'Torn paper', periodic: false },
};

export const PRESETS = [
	{ id: 'sharp', label: 'Sharp teeth', shape: 'zigzag', period: 32, depth: 16 },
	{ id: 'short', label: 'Short teeth', shape: 'zigzag', period: 12, depth: 5 },
	{ id: 'wavy', label: 'Wavy', shape: 'sine', period: 64, depth: 12 },
	{ id: 'torn', label: 'Torn paper', shape: 'torn', period: 40, depth: 14 },
	{ id: 'scallop', label: 'Scalloped', shape: 'scallop', period: 36, depth: 10 },
	{ id: 'saw', label: 'Sawtooth', shape: 'saw', period: 28, depth: 12 },
];

// Deterministic integer hash -> [0, 1)
function hash(i, seed) {
	let h = Math.imul(i | 0, 0x9e3779b1) ^ Math.imul(seed | 0, 0x85ebca77);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
	h ^= h >>> 15;
	return (h >>> 0) / 4294967296;
}

// Linear value noise. Linear (not smooth) interpolation gives a ragged look.
function vnoise(x, seed) {
	const i = Math.floor(x);
	const f = x - i;
	return hash(i, seed) * (1 - f) + hash(i + 1, seed) * f;
}

function tornHeight(s, period, seed) {
	return (
		0.5 * vnoise(s / period, seed) +
		0.32 * vnoise(s / (period * 0.3), seed + 7919) +
		0.18 * vnoise(s / (period * 0.09), seed + 104729)
	);
}

/**
 * Builds the jagged edge for a cut line as a list of [u, dv] points, where dv
 * is relative to the cut's position. The same template is reused for both
 * sides of a cut, which is what makes the two halves interlock.
 *
 * The line is anchored at the middle of the cross axis and tilted by `slope`
 * (dv/du). Teeth point toward +v (into the removed area for the piece before
 * the cut, and into the piece after it).
 */
export function edgeTemplate(style, cross, slope, seed = 1) {
	const shape = SHAPES[style.shape] || SHAPES.zigzag;
	const depth = Math.max(0, Number(style.depth) || 0);
	const period = Math.max(2, Number(style.period) || 2);
	const theta = Math.atan(slope);
	const cos = Math.cos(theta);
	const sin = Math.sin(theta);
	// Length of the cut line from one side of the image to the other.
	const span = cross / cos;
	// Extend well past the image so polygons and shadows never show an end.
	const pad = depth + 160;
	const s0 = -pad / cos - depth;
	const s1 = span + pad / cos + depth;

	const raw = [];
	if (shape.periodic) {
		// Snap to a whole number of teeth so both sides of the image match.
		const p = span / Math.max(1, Math.round(span / period));
		const k0 = Math.floor(s0 / p) - 1;
		const k1 = Math.ceil(s1 / p) + 1;
		for (let k = k0; k <= k1; k++) {
			for (const [t, h] of shape.points) raw.push([(k + t) * p, h]);
		}
	} else {
		const step = Math.max(1, period * 0.045);
		const n = Math.ceil((s1 - s0) / step);
		for (let i = 0; i <= n; i++) {
			const s = s0 + i * step;
			raw.push([s, tornHeight(s, period, seed)]);
		}
	}

	const uc = cross / 2;
	const pts = [];
	let min = Infinity;
	let max = -Infinity;
	for (const [s, h] of raw) {
		if (s < s0 || s > s1) continue;
		const sc = s - span / 2; // distance from the anchor point
		const d = depth * h;
		const u = uc + sc * cos - sin * d;
		const dv = sc * sin + cos * d;
		pts.push([u, dv]);
		if (dv < min) min = dv;
		if (dv > max) max = dv;
	}
	return { pts, min, max, uStart: pts[0][0], uEnd: pts[pts.length - 1][0] };
}

export function shiftPts(pts, c) {
	return pts.map(([u, dv]) => [u, c + dv]);
}

// --- Axis + layout ---------------------------------------------------------

export function effectiveAngle(settings) {
	if (settings.axisMode === 'vertical') return 90;
	if (settings.axisMode === 'custom') return Number(settings.customAngle) || 0;
	return 0;
}

/**
 * Angle is in degrees: 0 is a horizontal cut line, 90 a vertical one, positive
 * angles rise to the right. Lines within 45° of horizontal shorten the image
 * vertically ("vertical" stacking); steeper ones shorten it horizontally.
 */
export function axisInfo(angle) {
	let a = ((angle % 180) + 180) % 180;
	if (a > 90) a -= 180;
	const rad = (a * Math.PI) / 180;
	let stack;
	let slope;
	if (Math.abs(a) <= 45) {
		stack = 'vertical';
		slope = -Math.tan(rad);
	} else {
		stack = 'horizontal';
		slope = -1 / Math.tan(rad);
	}
	if (Math.abs(slope) < 1e-9) slope = 0;
	return { stack, slope };
}

export function toXY(stack, u, v) {
	return stack === 'vertical' ? [u, v] : [v, u];
}

/**
 * Lays the images end to end along the main axis. With `matchSize`, every
 * image is scaled so its cross size matches the first image.
 */
export function computeLayout(images, stack, matchSize, align) {
	const vert = stack === 'vertical';
	const crossOf = (im) => (vert ? im.width : im.height);
	const mainOf = (im) => (vert ? im.height : im.width);
	const target = crossOf(images[0]);
	let main = 0;
	const items = images.map((image) => {
		const scale = matchSize ? target / crossOf(image) : 1;
		const crossSize = Math.max(1, Math.round(crossOf(image) * scale));
		const mainSize = Math.max(1, Math.round(mainOf(image) * scale));
		const item = { image, main, mainSize, crossSize, crossPos: 0 };
		main += mainSize;
		return item;
	});
	const cross = Math.max(...items.map((it) => it.crossSize));
	for (const it of items) {
		if (align === 'start') it.crossPos = 0;
		else if (align === 'end') it.crossPos = cross - it.crossSize;
		else it.crossPos = Math.round((cross - it.crossSize) / 2);
	}
	const boundaries = items.slice(1).map((it) => it.main);
	return { cross, length: main, items, boundaries };
}

// --- Cuts --------------------------------------------------------------------

let idCounter = 0;
export function newId(prefix = 'id') {
	idCounter += 1;
	return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export function randomSeed() {
	return Math.floor(Math.random() * 1e9);
}

export function makeCut(a, b) {
	return { id: newId('cut'), a: Math.round(a), b: Math.round(b), seed: randomSeed() };
}

export function boundaryCut(boundary, depth, minA = 0) {
	const a = Math.max(minA, boundary - Math.max(4, Math.round(depth)));
	return makeCut(a, Math.max(a, boundary));
}

export function defaultCuts(layout, depth) {
	if (layout.items.length === 1) {
		const L = layout.length;
		return [makeCut(L * 0.35, L * 0.65)];
	}
	const cuts = [];
	let minA = 0;
	for (const bd of layout.boundaries) {
		const cut = boundaryCut(bd, depth, minA);
		cuts.push(cut);
		minA = cut.b;
	}
	return cuts;
}

// --- Scene -------------------------------------------------------------------

/**
 * Everything needed to draw the result. `offsets[i]` is how far piece i moves
 * along the main axis (piece 0 is before the first cut).
 */
export function buildScene({ images, cuts, settings }) {
	if (!images.length) return null;
	const angle = effectiveAngle(settings);
	const { stack, slope } = axisInfo(angle);
	const layout = computeLayout(images, stack, settings.matchSize, settings.align);
	const cos = Math.cos(Math.atan(slope));
	// Gap is measured perpendicular to the cut line.
	const gv = Math.round(Math.max(0, settings.gap) / cos);

	const sorted = [...cuts].sort((p, q) => p.a - q.a);
	const shape = SHAPES[settings.shape] || SHAPES.zigzag;
	let sharedTpl = null;
	const sceneCuts = sorted.map((c) => {
		let tpl;
		if (shape.periodic) {
			sharedTpl = sharedTpl || edgeTemplate(settings, layout.cross, slope);
			tpl = sharedTpl;
		} else {
			tpl = edgeTemplate(settings, layout.cross, slope, c.seed);
		}
		return { ...c, tpl };
	});

	const offsets = [0];
	for (const c of sorted) offsets.push(offsets[offsets.length - 1] - (c.b - c.a) + gv);
	const outLength = Math.max(1, Math.round(layout.length + offsets[offsets.length - 1]));
	const outCross = layout.cross;
	const [outWidth, outHeight] = toXY(stack, outCross, outLength);

	return {
		stack,
		slope,
		cos,
		angle,
		layout,
		cuts: sceneCuts,
		gv,
		offsets,
		outLength,
		outCross,
		outWidth,
		outHeight,
		settings,
	};
}

/** Point on a cut's straight centre line at cross position u. */
export function baseV(scene, c, u) {
	return c + scene.slope * (u - scene.layout.cross / 2);
}

/** SVG path for a little preview of an edge shape (used on preset buttons). */
export function iconPath(style, w = 64, h = 22) {
	const scaled = {
		shape: style.shape,
		period: Math.max(5, style.period * 0.45),
		depth: Math.min(h * 0.5, Math.max(3, style.depth * 0.55)),
	};
	const tpl = edgeTemplate(scaled, w, 0, 7);
	const base = h * 0.28;
	const pts = tpl.pts.filter(([u]) => u >= -2 && u <= w + 2);
	let d = `M0,0 L${w},0`;
	for (let i = pts.length - 1; i >= 0; i--) {
		const [u, dv] = pts[i];
		d += ` L${u.toFixed(2)},${(base + dv).toFixed(2)}`;
	}
	return `${d} Z`;
}
