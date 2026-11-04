import { LitElement, html, css, nothing, repeat, live } from 'lit';
import {
	PRESETS,
	SHAPES,
	axisInfo,
	boundaryCut,
	buildScene,
	computeLayout,
	defaultCuts,
	effectiveAngle,
	iconPath,
	makeCut,
	newId,
	randomSeed,
	DEFAULT_INSET,
	MIN_JAG_SPAN,
} from './geometry.js';
import { exportImage } from './exporter.js';
import { makeSampleFile } from './sample.js';
import './source-view.js';
import './result-view.js';

const STORAGE_KEY = 'jagged:settings:v1';

const DEFAULTS = {
	axisMode: 'horizontal', // 'horizontal' | 'vertical' | 'custom'
	customAngle: 10,
	preset: 'sharp',
	shape: 'zigzag',
	period: 32,
	depth: 16,
	gap: 32,
	gapColor: '#e9ecef',
	gapTransparent: false,
	shadow: true,
	shadowBlur: 12,
	shadowOpacity: 35,
	shadowOffset: 3,
	shadowColor: '#000000',
	matchSize: true,
	align: 'center',
	format: 'png',
	quality: 92,
	exportScale: 1,
	fullBleed: true, // jagged edge runs side to side; off = per-cut insets
	zoom: 'fit', // 'fit' | 'custom'
	customZoom: 100, // percent, used when zoom is 'custom'
};

const MIN_ZOOM = 1;
const MAX_ZOOM = 200;
// The zoom slider is logarithmic so small zooms (where long screenshots live)
// get as much travel as large ones.
const ZOOM_SLIDER_STEPS = 1000;
const zoomToSlider = (pct) =>
	Math.round((ZOOM_SLIDER_STEPS * Math.log(pct / MIN_ZOOM)) / Math.log(MAX_ZOOM / MIN_ZOOM));
const sliderToZoom = (t) =>
	Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(MIN_ZOOM * (MAX_ZOOM / MIN_ZOOM) ** (t / ZOOM_SLIDER_STEPS))));
// Room the result pane keeps for its "drag to resize" handle.
const RESULT_HANDLE = 22;

const SWATCHES = ['#ffffff', '#e9ecef', '#adb5bd', '#343a40', '#000000'];

function loadSettings() {
	try {
		const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
		const out = { ...DEFAULTS };
		for (const key of Object.keys(DEFAULTS)) {
			if (key in saved && typeof saved[key] === typeof DEFAULTS[key]) out[key] = saved[key];
		}
		// Older versions stored 'full' for 100%.
		if (out.zoom === 'full') {
			out.zoom = 'custom';
			out.customZoom = 100;
		}
		if (out.zoom !== 'custom') out.zoom = 'fit';
		out.customZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(out.customZoom) || 100));
		return out;
	} catch {
		return { ...DEFAULTS };
	}
}

function saveSettings(settings) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
	} catch {
		// Storage can be unavailable (private mode etc.); settings just won't persist.
	}
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** True for elements that use the keyboard themselves (text fields, sliders…). */
function isTextEntry(el) {
	if (!el || !el.tagName) return false;
	if (el.isContentEditable) return true;
	const tag = el.tagName;
	if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (tag === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file'].includes(el.type);
	return false;
}

async function loadImage(file) {
	const url = URL.createObjectURL(file);
	const img = new Image();
	img.src = url;
	try {
		await img.decode();
	} catch (err) {
		URL.revokeObjectURL(url);
		throw err;
	}
	return {
		id: newId('img'),
		name: file.name || 'pasted-image.png',
		url,
		img,
		width: img.naturalWidth,
		height: img.naturalHeight,
	};
}

class JaggedApp extends LitElement {
	static properties = {
		images: { state: true },
		cuts: { state: true },
		settings: { state: true },
		selectedCut: { state: true },
		dragOver: { state: true },
		toast: { state: true },
		helpOpen: { state: true },
		busy: { state: true },
		exporting: { state: true }, // null | 'download' | 'copy'
	};

	constructor() {
		super();
		this.images = [];
		this.cuts = [];
		this.settings = loadSettings();
		this.selectedCut = null;
		this.dragOver = false;
		this.toast = '';
		this.helpOpen = false;
		this.busy = false;
		this.exporting = null;
		this._scene = null;
		// Space available in each pane, reported by the panes themselves.
		this._paneBox = { source: null, result: null };
		// Once the user edits cuts we stop replacing them with defaults.
		this._cutsTouched = false;
		this._onPaste = this._onPaste.bind(this);
		this._onDragOver = this._onDragOver.bind(this);
		this._onDrop = this._onDrop.bind(this);
		this._onKeyDown = this._onKeyDown.bind(this);
		this._onPointerDownAnywhere = this._onPointerDownAnywhere.bind(this);
	}

	connectedCallback() {
		super.connectedCallback();
		window.addEventListener('keydown', this._onKeyDown);
		window.addEventListener('pointerdown', this._onPointerDownAnywhere);
		window.addEventListener('paste', this._onPaste);
		window.addEventListener('dragover', this._onDragOver);
		window.addEventListener('drop', this._onDrop);
	}

	disconnectedCallback() {
		super.disconnectedCallback();
		window.removeEventListener('keydown', this._onKeyDown);
		window.removeEventListener('pointerdown', this._onPointerDownAnywhere);
		window.removeEventListener('paste', this._onPaste);
		window.removeEventListener('dragover', this._onDragOver);
		window.removeEventListener('drop', this._onDrop);
	}

	willUpdate(changed) {
		if (!changed.has('images') && !changed.has('cuts') && !changed.has('settings')) return;
		this._scene = this.images.length
			? buildScene({ images: this.images, cuts: this.cuts, settings: this.settings })
			: null;
	}

	// --- State helpers -------------------------------------------------------

	get _stack() {
		return axisInfo(effectiveAngle(this.settings)).stack;
	}

	_layout(settings = this.settings, images = this.images) {
		const { stack } = axisInfo(effectiveAngle(settings));
		return computeLayout(images, stack, settings.matchSize, settings.align);
	}

	_patch(patch) {
		const prev = this.settings;
		const next = { ...prev, ...patch };
		this.settings = next;
		saveSettings(next);
		if (!this.images.length) return;
		const prevStack = axisInfo(effectiveAngle(prev)).stack;
		const nextStack = axisInfo(effectiveAngle(next)).stack;
		if (prevStack !== nextStack || prev.matchSize !== next.matchSize) this._resetCuts(next);
	}

	_resetCuts(settings = this.settings) {
		if (!this.images.length) {
			this.cuts = [];
			this.selectedCut = null;
			return;
		}
		this.cuts = defaultCuts(this._layout(settings), settings.depth);
		this.selectedCut = this.cuts.length ? this.cuts[this.cuts.length - 1].id : null;
		this._cutsTouched = false;
	}

	_flash(msg) {
		this.toast = msg;
		clearTimeout(this._toastTimer);
		this._toastTimer = setTimeout(() => (this.toast = ''), 3000);
	}

	// --- Images --------------------------------------------------------------

	async _addFiles(fileList) {
		const files = [...fileList].filter((f) => f.type.startsWith('image/'));
		if (!files.length) {
			this._flash('No images found in what was dropped/pasted.');
			return;
		}
		this.busy = true;
		try {
			const loaded = [];
			for (const f of files) {
				try {
					loaded.push(await loadImage(f));
				} catch {
					this._flash(`Couldn't read ${f.name || 'that image'}.`);
				}
			}
			if (!loaded.length) return;
			const prevCount = this.images.length;
			this.images = [...this.images, ...loaded];
			if (prevCount === 0 || !this._cutsTouched) {
				this._resetCuts();
			} else {
				// Keep the user's cuts; add a seam where each new image joins.
				const layout = this._layout();
				const sorted = [...this.cuts].sort((p, q) => p.a - q.a);
				let minA = sorted.length ? sorted[sorted.length - 1].b : 0;
				const extra = [];
				for (const bd of layout.boundaries.slice(prevCount - 1)) {
					const cut = boundaryCut(bd, this.settings.depth, minA);
					extra.push(cut);
					minA = cut.b;
				}
				this.cuts = [...this.cuts, ...extra];
			}
		} finally {
			this.busy = false;
		}
	}

	_removeImage(id) {
		const im = this.images.find((i) => i.id === id);
		if (im) URL.revokeObjectURL(im.url);
		this.images = this.images.filter((i) => i.id !== id);
		this._resetCuts();
	}

	_moveImage(index, dir) {
		const j = index + dir;
		if (j < 0 || j >= this.images.length) return;
		const next = [...this.images];
		[next[index], next[j]] = [next[j], next[index]];
		this.images = next;
		this._resetCuts();
	}

	_clearImages() {
		for (const im of this.images) URL.revokeObjectURL(im.url);
		this.images = [];
		this._resetCuts();
	}

	_pick() {
		this.renderRoot.querySelector('#file')?.click();
	}

	async _sample() {
		this._addFiles([await makeSampleFile()]);
	}

	_onPaste(e) {
		const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
		if (!files.length) return;
		e.preventDefault();
		this._addFiles(files);
	}

	_onDragOver(e) {
		if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = 'copy';
		this.dragOver = true;
		clearTimeout(this._dragTimer);
		this._dragTimer = setTimeout(() => (this.dragOver = false), 200);
	}

	_onDrop(e) {
		if (!e.dataTransfer?.files?.length) return;
		e.preventDefault();
		this.dragOver = false;
		this._addFiles(e.dataTransfer.files);
	}

	// --- Cuts ----------------------------------------------------------------

	_sortedCuts() {
		return [...this.cuts].sort((p, q) => p.a - q.a);
	}

	/**
	 * Applies an edit to a cut, keeping it inside the image and off its
	 * neighbours. `vals` can hold a, b (main axis) and inL, inR (insets).
	 * Modes: 'a', 'b', 'l', 'r', or 'move' (keeps the size; with inL it also
	 * slides the jagged part sideways).
	 */
	_updateCut(id, mode, vals = {}) {
		const scene = this._scene || buildScene({ images: this.images, cuts: this.cuts, settings: this.settings });
		if (!scene) return;
		const L = scene.layout.length;
		const cross = scene.layout.cross;
		const sorted = this._sortedCuts();
		const i = sorted.findIndex((c) => c.id === id);
		if (i < 0) return;
		const cur = sorted[i];
		const lo = i > 0 ? sorted[i - 1].b : 0;
		const hi = i < sorted.length - 1 ? sorted[i + 1].a : L;
		// Start from the insets actually in use (the scene clamps them to fit).
		const sceneCut = scene.cuts.find((c) => c.id === id);
		const curL = sceneCut && sceneCut.bleed ? sceneCut.L : (cur.inL ?? DEFAULT_INSET);
		const curR = sceneCut && sceneCut.bleed ? cross - sceneCut.R : (cur.inR ?? DEFAULT_INSET);
		let na = cur.a;
		let nb = cur.b;
		let inL = curL;
		let inR = curR;
		const maxInset = (other) => Math.max(0, cross - MIN_JAG_SPAN - other);
		if (mode === 'move') {
			if (vals.a !== undefined) {
				const w = cur.b - cur.a;
				na = clamp(Math.round(vals.a), lo, hi - w);
				nb = na + w;
			}
			if (vals.inL !== undefined) {
				const total = curL + curR;
				inL = clamp(Math.round(vals.inL), 0, total);
				inR = total - inL;
			}
		} else if (mode === 'a') {
			na = clamp(Math.round(vals.a), lo, cur.b);
		} else if (mode === 'b') {
			nb = clamp(Math.round(vals.b), cur.a, hi);
		} else if (mode === 'l') {
			inL = clamp(Math.round(vals.inL), 0, maxInset(curR));
		} else if (mode === 'r') {
			inR = clamp(Math.round(vals.inR), 0, maxInset(curL));
		}
		if (![na, nb, inL, inR].every(Number.isFinite)) return;
		if (na === cur.a && nb === cur.b && inL === cur.inL && inR === cur.inR) return;
		this.cuts = this.cuts.map((c) => (c.id === id ? { ...c, a: na, b: nb, inL, inR } : c));
		this._cutsTouched = true;
	}

	_onCutChange(e) {
		const { id, mode, ...vals } = e.detail;
		this._updateCut(id, mode, vals);
	}

	_addCut() {
		const scene = this._scene;
		if (!scene) return;
		const L = scene.layout.length;
		const sorted = this._sortedCuts();
		const spans = [];
		let prev = 0;
		for (const c of sorted) {
			spans.push([prev, c.a]);
			prev = c.b;
		}
		spans.push([prev, L]);
		const [s0, s1] = spans.reduce((best, sp) => (sp[1] - sp[0] > best[1] - best[0] ? sp : best));
		const span = s1 - s0;
		if (span < 8) {
			this._flash('No room left for another cut.');
			return;
		}
		const w = Math.max(4, Math.round(span * 0.3));
		const mid = (s0 + s1) / 2;
		// New cuts copy the insets of the selected (or last) cut.
		const like = this.cuts.find((c) => c.id === this.selectedCut) || this.cuts[this.cuts.length - 1];
		const cut = makeCut(mid - w / 2, mid + w / 2, like ? { inL: like.inL ?? DEFAULT_INSET, inR: like.inR ?? DEFAULT_INSET } : {});
		this.cuts = [...this.cuts, cut];
		this.selectedCut = cut.id;
		this._cutsTouched = true;
	}

	/**
	 * Keyboard control of the selected cut: arrows nudge it 1px (10px with
	 * Shift), Backspace/Delete removes it, Escape deselects it. Arrows follow the
	 * screen: along the cut's axis they slide it, across it they shift the
	 * jagged part sideways (only when it has insets).
	 */
	_onKeyDown(e) {
		if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
		if (this.helpOpen && e.key === 'Escape') {
			this.helpOpen = false;
			return;
		}
		const scene = this._scene;
		if (!scene || !this.selectedCut) return;
		// Leave typing and native control keys alone (events are retargeted out
		// of shadow DOM, so look at the real target).
		if (isTextEntry(e.composedPath()[0])) return;
		const cut = scene.cuts.find((c) => c.id === this.selectedCut);
		if (!cut) return;

		if (e.key === 'Backspace' || e.key === 'Delete') {
			e.preventDefault();
			const n = scene.cuts.indexOf(cut) + 1;
			this._removeCut(cut.id);
			this._flash(`Cut ${n} removed.`);
			return;
		}
		if (e.key === 'Escape') {
			this.selectedCut = null;
			return;
		}

		const step = e.shiftKey ? 10 : 1;
		const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
		if (!dir) return;
		const [dx, dy] = [dir[0] * step, dir[1] * step];
		const vert = scene.stack === 'vertical';
		const dMain = vert ? dy : dx;
		const dCross = vert ? dx : dy;
		const vals = {};
		if (dMain) {
			vals.a = cut.a + dMain;
			vals.b = cut.b + dMain;
		}
		if (dCross) {
			// Full-bleed cuts span the whole width; nothing to move sideways.
			if (!cut.bleed) return;
			vals.inL = cut.L + dCross;
		}
		e.preventDefault();
		this._updateCut(cut.id, 'move', vals);
	}

	/** Closes the help panel when clicking anywhere outside it (or its button). */
	_onPointerDownAnywhere(e) {
		if (!this.helpOpen) return;
		const path = e.composedPath();
		const panel = this.renderRoot.querySelector('.help');
		const button = this.renderRoot.querySelector('.help-btn');
		if (path.includes(panel) || path.includes(button)) return;
		this.helpOpen = false;
	}

	_removeCut(id) {
		this.cuts = this.cuts.filter((c) => c.id !== id);
		if (this.selectedCut === id) this.selectedCut = null;
		this._cutsTouched = true;
	}

	/** Sets the output length by changing how much the selected (or last) cut removes. */
	_setOutputLength(n) {
		const scene = this._scene;
		if (!scene || !scene.cuts.length || !Number.isFinite(n)) return;
		const cut = scene.cuts.find((c) => c.id === this.selectedCut) || scene.cuts[scene.cuts.length - 1];
		const delta = Math.round(n) - scene.outLength;
		this._updateCut(cut.id, 'b', { b: cut.b - delta });
		// Re-render even if nothing changed so the input snaps back to the real value.
		this.requestUpdate();
		this.updateComplete.then(() => {
			if (this._scene && this._scene.outLength !== Math.round(n)) {
				this._flash(`That's as far as the selected cut can go (${this._scene.outLength}px).`);
			}
		});
	}

	_reroll() {
		this.cuts = this.cuts.map((c) => ({ ...c, seed: randomSeed() }));
	}

	// --- Edge style ----------------------------------------------------------

	_applyPreset(p) {
		this._patch({ preset: p.id, shape: p.shape, period: p.period, depth: p.depth });
	}

	// --- Export --------------------------------------------------------------

	_baseName() {
		const name = this.images[0]?.name || 'screenshot';
		return name.replace(/\.[a-z0-9]+$/i, '') + '-jagged';
	}

	async _download() {
		const scene = this._scene;
		if (!scene || this.exporting) return;
		const s = this.settings;
		this.exporting = 'download';
		try {
			const blob = await exportImage(scene, { format: s.format, quality: s.quality / 100, scale: s.exportScale });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `${this._baseName()}.${s.format === 'jpeg' ? 'jpg' : 'png'}`;
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 10000);
		} catch (err) {
			this._flash(err.message || 'Export failed.');
		} finally {
			this.exporting = null;
		}
	}

	async _copy() {
		const scene = this._scene;
		if (!scene || this.exporting) return;
		if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
			this._flash('This browser cannot copy images to the clipboard.');
			return;
		}
		this.exporting = 'copy';
		try {
			// Hand the clipboard a promise (created synchronously, inside the click)
			// so Safari keeps the user-gesture context while the export runs.
			const blob = exportImage(scene, { format: 'png', scale: this.settings.exportScale });
			await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
			this._flash('Copied PNG to the clipboard.');
		} catch (err) {
			this._flash(`Copy failed: ${err.message || err}`);
		} finally {
			this.exporting = null;
		}
	}

	// --- Zoom ----------------------------------------------------------------

	_onPaneResize(e) {
		const { pane, w, h } = e.detail;
		const prev = this._paneBox[pane];
		if (prev && prev.w === w && prev.h === h) return;
		this._paneBox = { ...this._paneBox, [pane]: { w, h } };
		this.requestUpdate();
	}

	/**
	 * One zoom factor for both panes so the source and the result are drawn at
	 * the same scale. "Shrink to fit" picks the largest zoom (up to 100%) at
	 * which both fit; "custom" uses the typed percentage.
	 */
	_zoomFor(scene) {
		const s = this.settings;
		if (s.zoom === 'custom') return clamp(s.customZoom, MIN_ZOOM, MAX_ZOOM) / 100;
		const { source, result } = this._paneBox;
		// Panes haven't measured themselves yet: start small rather than huge.
		if (!source || !result) return 0.1;
		const vert = scene.stack === 'vertical';
		const [sw, sh] = vert ? [scene.layout.cross, scene.layout.length] : [scene.layout.length, scene.layout.cross];
		const rw = Math.max(1, result.w - (vert ? 0 : RESULT_HANDLE));
		const rh = Math.max(1, result.h - (vert ? RESULT_HANDLE : 0));
		const z = Math.min(1, source.w / sw, source.h / sh, rw / scene.outWidth, rh / scene.outHeight);
		return Math.max(MIN_ZOOM / 100, z);
	}

	_setZoomPercent(raw) {
		const n = Number(raw);
		if (Number.isFinite(n) && String(raw).trim() !== '') {
			this._patch({ zoom: 'custom', customZoom: clamp(Math.round(n), MIN_ZOOM, MAX_ZOOM) });
		}
		// Always re-render so the field shows the clamped/actual value.
		this.requestUpdate();
	}

	_onZoomKey(e) {
		if (e.key === 'Enter') {
			e.preventDefault();
			e.target.blur();
		} else if (e.key === 'Escape') {
			e.target.value = e.target.defaultValue;
			e.target.blur();
		}
	}

	// --- Render --------------------------------------------------------------

	_range(label, key, min, max, { step = 1, unit = 'px', onSet, title = '' } = {}) {
		const v = this.settings[key];
		const set = (raw) => {
			const n = Number(raw);
			if (Number.isFinite(n)) {
				const val = clamp(n, min, max);
				if (onSet) onSet(val);
				else this._patch({ [key]: val });
			}
			this.requestUpdate();
		};
		return html`
			<div class="row" title=${title}>
				<span class="lbl">${label}</span>
				<input
					type="range"
					min=${min}
					max=${max}
					step=${step}
					.value=${live(String(v))}
					@input=${(e) => set(e.target.value)}
				/>
				<span class="num">
					<input
						type="number"
						min=${min}
						max=${max}
						step=${step}
						.value=${live(String(v))}
						@change=${(e) => set(e.target.value)}
					/><span class="unit">${unit}</span>
				</span>
			</div>
		`;
	}

	_seg(options, value, onPick, cls = '') {
		return html`
			<div class="seg ${cls}">
				${options.map(
					([val, label, title]) =>
						html`<button
							class=${val === value ? 'on' : ''}
							title=${title || label}
							data-label=${label}
							@click=${() => onPick(val)}
						>
							${label}
						</button>`,
				)}
			</div>
		`;
	}

	render() {
		const scene = this._scene;
		return html`
			<div class="app">
				<aside class="sidebar">
					<header class="brand">
						<svg viewBox="0 0 32 32" aria-hidden="true">
							<path d="M3 3h26v10l-4.3 4-4.4-4-4.3 4-4.4-4-4.3 4-4.3-4z" fill="currentColor"></path>
							<path d="M3 29h26v-7l-4.3 4-4.4-4-4.3 4-4.4-4-4.3 4-4.3-4z" fill="currentColor" opacity=".55"></path>
						</svg>
						<h1>jagged</h1>
						<p>Cut the middle out of screenshots</p>
					</header>
					<div class="controls">
						${this._renderImages()} ${this._renderCut()} ${this._renderEdge()} ${this._renderGap()}
						${this._renderShadow()}
					</div>
					${this._renderExport()}
				</aside>
				<main class="workspace">${scene ? this._renderWorkspace(scene) : this._renderEmpty()}</main>
			</div>
			<input
				id="file"
				type="file"
				accept="image/*"
				multiple
				hidden
				@change=${(e) => {
					this._addFiles(e.target.files);
					e.target.value = '';
				}}
			/>
			${this.dragOver ? html`<div class="drop-overlay"><div>Drop images to add them</div></div>` : nothing}
			${this.toast ? html`<div class="toast" role="status">${this.toast}</div>` : nothing}
		`;
	}

	_renderWorkspace(scene) {
		const s = this.settings;
		const vert = scene.stack === 'vertical';
		const onSelect = (e) => (this.selectedCut = e.detail.id);
		const z = this._zoomFor(scene);
		const pct = String(Math.max(MIN_ZOOM, Math.round(z * 100)));
		return html`
			<div class="toolbar">
				${this._seg(
					[
						['fit', 'Shrink to fit', 'Shrink the images so they fit in the window'],
						['custom', 'Custom zoom', 'Use the zoom typed in the box'],
					],
					s.zoom,
					(v) => this._patch({ zoom: v }),
					'zoom',
				)}
				<div class="zoom-box">
				<label class="zoom-field ${s.zoom === 'custom' ? 'on' : ''}" title="Zoom: type a value from ${MIN_ZOOM}% to ${MAX_ZOOM}%">
					<input
						type="number"
						inputmode="numeric"
						min=${MIN_ZOOM}
						max=${MAX_ZOOM}
						step="1"
						aria-label="Zoom percent"
						.value=${live(pct)}
						.defaultValue=${pct}
						@focus=${(e) => e.target.select()}
						@keydown=${this._onZoomKey}
						@change=${(e) => this._setZoomPercent(e.target.value)}
					/><span>%</span>
				</label>
				${s.zoom === 'custom'
					? html`<input
							class="zoom-slider"
							type="range"
							min="0"
							max=${ZOOM_SLIDER_STEPS}
							step="1"
							aria-label="Zoom"
							title="Zoom"
							.value=${String(zoomToSlider(s.customZoom))}
							@input=${(e) => this._patch({ customZoom: sliderToZoom(Number(e.target.value)) })}
						/>`
					: nothing}
				</div>
				<div class="toolbar-end">
					<button
						class="help-btn round ${this.helpOpen ? 'on' : ''}"
						title="How to use"
						aria-label="How to use"
						aria-expanded=${this.helpOpen ? 'true' : 'false'}
						aria-controls="help"
						@click=${() => (this.helpOpen = !this.helpOpen)}
					>
						?
					</button>
					<a
						class="gh-link round"
						href="https://github.com/romellem/toys"
						target="_blank"
						rel="noopener noreferrer"
						title="View the source on GitHub"
						aria-label="View the source on GitHub"
					>
						<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true" focusable="false">
							<path
								d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"
							></path>
						</svg>
					</a>
				</div>
				${this.helpOpen ? this._renderHelp(vert) : nothing}
			</div>
			<div class="panes ${vert ? 'cols' : 'rows'}">
				<jagged-source-view
					.scene=${scene}
					.selectedId=${this.selectedCut}
					.z=${z}
					@cut-change=${this._onCutChange}
					@cut-select=${onSelect}
					@pane-resize=${this._onPaneResize}
				></jagged-source-view>
				<jagged-result-view
					.scene=${scene}
					.selectedId=${this.selectedCut}
					.z=${z}
					@cut-change=${this._onCutChange}
					@cut-select=${onSelect}
					@pane-resize=${this._onPaneResize}
				></jagged-result-view>
			</div>
		`;
	}

	_renderHelp(vert) {
		const s = this.settings;
		return html`
			<div class="help" id="help" role="dialog" aria-label="How to use jagged">
				<div class="help-head">
					<h3>How to use</h3>
					<button class="icon" title="Close" aria-label="Close help" @click=${() => (this.helpOpen = false)}>✕</button>
				</div>
				<ul>
					<li><b>Move a cut:</b> drag the red band in Source, or the seam in Result.</li>
					<li>
						<b>Cut more or less:</b> drag the band's ${vert ? 'top and bottom' : 'left and right'} edges, or the
						Result's ${vert ? 'bottom' : 'right'} edge.
					</li>
					${s.fullBleed
						? html`<li>
								<b>Insets:</b> turn off <i>Full bleed</i> to keep the jagged edge away from the sides, then drag the
								band's ${vert ? 'left and right' : 'top and bottom'} sides.
							</li>`
						: html`<li>
								<b>Insets:</b> drag the band's ${vert ? 'left and right' : 'top and bottom'} sides, or drag the band
								sideways.
							</li>`}
					<li>
						<b>Keyboard</b> (selected cut): <kbd>←</kbd><kbd>↑</kbd><kbd>↓</kbd><kbd>→</kbd> nudge 1px,
						<kbd>⇧</kbd> + arrows 10px, <kbd>⌫</kbd> delete, <kbd>Esc</kbd> deselect.
					</li>
					<li><b>Add images:</b> paste (<kbd>⌘</kbd><kbd>V</kbd>) or drop files anywhere.</li>
				</ul>
			</div>
		`;
	}

	_renderEmpty() {
		return html`
			<div class="empty" @click=${this._pick}>
				<div class="empty-card">
					<svg viewBox="0 0 120 120" aria-hidden="true">
						<rect x="22" y="8" width="76" height="104" rx="6" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="6 5" opacity=".35"></rect>
						<path d="M28 14h64v34l-8 7-8-7-8 7-8-7-8 7-8-7-8 7-8-7z" fill="var(--accent)" opacity=".9"></path>
						<path d="M28 106h64V76l-8 7-8-7-8 7-8-7-8 7-8-7-8 7-8-7z" fill="var(--accent)" opacity=".55"></path>
					</svg>
					<h2>Drop screenshots here</h2>
					<p>Paste with <kbd>⌘</kbd><kbd>V</kbd>, drop files, or click to choose. Add several images to stitch them together.</p>
					<div class="btn-row center">
						<button class="primary" @click=${(e) => (e.stopPropagation(), this._pick())}>Choose images…</button>
						<button @click=${(e) => (e.stopPropagation(), this._sample())}>Try a sample</button>
					</div>
				</div>
			</div>
		`;
	}

	_renderImages() {
		const s = this.settings;
		const n = this.images.length;
		const vert = this._stack === 'vertical';
		return html`
			<section>
				<h2>
					<span>Images</span>
					<span class="h-actions">
						${n
							? html`<button
									class="link"
									title="Add more images (you can also paste or drop them)"
									@click=${this._pick}
									?disabled=${this.busy}
								>
									+ Add
								</button>`
							: nothing}
						${n ? html`<button class="link muted" @click=${this._clearImages}>Clear</button>` : nothing}
					</span>
				</h2>
				${n
					? html`<div class="images">
							${repeat(
								this.images,
								(im) => im.id,
								(im, i) => html`
									<div class="img-row">
										<img src=${im.url} alt="" />
										<div class="img-meta">
											<div class="img-name" title=${im.name}>${im.name}</div>
											<div class="img-dims">${im.width} × ${im.height}</div>
										</div>
										${n > 1
											? html`
													<button class="icon" ?disabled=${i === 0} title="Move earlier" @click=${() => this._moveImage(i, -1)}>
														${vert ? '↑' : '←'}
													</button>
													<button class="icon" ?disabled=${i === n - 1} title="Move later" @click=${() => this._moveImage(i, 1)}>
														${vert ? '↓' : '→'}
													</button>
												`
											: nothing}
										<button class="icon danger" title="Remove" @click=${() => this._removeImage(im.id)}>✕</button>
									</div>
								`,
							)}
						</div>`
					: html`
							<div class="btn-row">
								<button class="primary" @click=${this._pick} ?disabled=${this.busy}>Add images…</button>
								<button @click=${this._sample}>Try a sample</button>
							</div>
						`}
				${n ? nothing : html`<p class="hint">Or paste (⌘V) / drop files anywhere. Several images are joined end to end.</p>`}
				${n > 1
					? html`
							<label class="check">
								<input type="checkbox" .checked=${live(s.matchSize)} @change=${(e) => this._patch({ matchSize: e.target.checked })} />
								Scale to the same ${vert ? 'width' : 'height'}
							</label>
							${s.matchSize
								? nothing
								: html`<div class="row">
										<span class="lbl">Align</span>
										${this._seg(
											[
												['start', vert ? 'Left' : 'Top'],
												['center', 'Center'],
												['end', vert ? 'Right' : 'Bottom'],
											],
											s.align,
											(v) => this._patch({ align: v }),
										)}
									</div>`}
						`
					: nothing}
			</section>
		`;
	}

	_renderCut() {
		const s = this.settings;
		const scene = this._scene;
		const vert = scene ? scene.stack === 'vertical' : this._stack === 'vertical';
		const cuts = scene ? scene.cuts : [];
		return html`
			<section>
				<h2>
					<span>Cut</span>
					${scene ? html`<button class="link" @click=${this._addCut}>+ Add cut</button>` : nothing}
				</h2>
				${this._seg(
					[
						['horizontal', '— Horizontal', 'Cut across the image: removes a vertical slice'],
						['vertical', '| Vertical', 'Cut from top to bottom: removes a horizontal slice'],
						['custom', '⟋ Angle', 'Cut at a custom angle'],
					],
					s.axisMode,
					(v) => this._patch({ axisMode: v }),
				)}
				${s.axisMode === 'custom'
					? html`
							${this._range('Angle', 'customAngle', -90, 90, { unit: '°' })}
							<p class="hint">Steeper than 45° cuts columns instead of rows (and resets the cuts).</p>
						`
					: nothing}
				${cuts.length
					? html`<div class="cuts">
							${repeat(
								cuts,
								(c) => c.id,
								(c, i) => html`
									<div
										class="cut ${c.id === this.selectedCut ? 'sel' : ''}"
										tabindex="0"
										aria-label="Cut ${i + 1}"
										@click=${() => (this.selectedCut = c.id)}
										@focus=${() => (this.selectedCut = c.id)}
									>
										<span class="cut-name">${i + 1}</span>
										<input
											type="number"
											title="Cut starts at (px)"
											.value=${live(String(c.a))}
											@change=${(e) => (this._updateCut(c.id, 'a', { a: Number(e.target.value) }), this.requestUpdate())}
										/>
										<span class="to">→</span>
										<input
											type="number"
											title="Cut ends at (px)"
											.value=${live(String(c.b))}
											@change=${(e) => (this._updateCut(c.id, 'b', { b: Number(e.target.value) }), this.requestUpdate())}
										/>
										<span class="removed" title="Pixels removed">−${(c.b - c.a).toLocaleString()}</span>
										<button
											class="icon danger"
											title="Remove cut"
											@click=${(e) => (e.stopPropagation(), this._removeCut(c.id))}
										>
											✕
										</button>
									</div>
								`,
							)}
						</div>`
					: scene
						? html`<p class="hint">No cuts, so the images are only joined together.</p>`
						: nothing}
				${cuts.length
					? html`
							<div class="row" title="Changing this grows or shrinks the selected cut">
								<span class="lbl">Output</span>
								<span class="num wide">
									<input
										type="number"
										min="1"
										.value=${live(String(scene.outLength))}
										@change=${(e) => this._setOutputLength(Number(e.target.value))}
									/><span class="unit">px</span>
								</span>
								<span class="hint">${vert ? 'tall' : 'wide'}</span>
							</div>
							${this._renderBleed(scene, vert)}
						`
					: nothing}
			</section>
		`;
	}

	_renderBleed(scene, vert) {
		const s = this.settings;
		const cuts = scene.cuts;
		// Insets are per cut; edit the selected one (or the last).
		const selIdx = cuts.findIndex((c) => c.id === this.selectedCut);
		const index = selIdx >= 0 ? selIdx : cuts.length - 1;
		const target = cuts[index] || null;
		const number = index + 1;
		const inset = (mode, label, value) => html`
			<span class="inset">
				<span class="side">${label}</span>
				<span class="num">
					<input
						type="number"
						min="0"
						title="${label} inset for cut ${number}"
						.value=${live(String(Math.round(value)))}
						@change=${(e) => {
							const n = Number(e.target.value);
							this._updateCut(target.id, mode, mode === 'l' ? { inL: n } : { inR: n });
							this.requestUpdate();
						}}
					/><span class="unit">px</span>
				</span>
			</span>
		`;
		return html`
			<label class="check" title="When off, the jagged edge stops short of the sides and the sides are joined with a clean, straight cut">
				<input type="checkbox" .checked=${live(s.fullBleed)} @change=${(e) => this._patch({ fullBleed: e.target.checked })} />
				Full bleed
				<span class="hint">${s.fullBleed ? 'jagged edge runs side to side' : 'jagged edge inset from the sides'}</span>
			</label>
			${!s.fullBleed && target
				? html`
						<div class="row inset-row">
							<span class="lbl" title="Inset of the jagged edge for cut ${number}"
								>Inset <span class="cut-ref">${number}</span></span
							>
							${inset('l', vert ? 'Left' : 'Top', target.L)}
							${inset('r', vert ? 'Right' : 'Bottom', scene.layout.cross - target.R)}
						</div>
					`
				: nothing}
		`;
	}

	_renderEdge() {
		const s = this.settings;
		const custom = (patch) => this._patch({ ...patch, preset: 'custom' });
		const current = PRESETS.find((p) => p.id === s.preset);
		return html`
			<section>
				<h2><span>Edge</span><span class="h-note">${current ? current.label : 'Custom'}</span></h2>
				<div class="presets">
					${PRESETS.map(
						(p) => html`
							<button class="preset ${s.preset === p.id ? 'on' : ''}" title=${p.label} aria-label=${p.label} @click=${() => this._applyPreset(p)}>
								<svg viewBox="0 0 64 22" aria-hidden="true"><path d=${iconPath(p)}></path></svg>
							</button>
						`,
					)}
				</div>
				<div class="row">
					<span class="lbl">Shape</span>
					<select @change=${(e) => custom({ shape: e.target.value })}>
						${Object.entries(SHAPES).map(
							([key, shape]) => html`<option value=${key} ?selected=${key === s.shape}>${shape.label}</option>`,
						)}
					</select>
					${s.shape === 'torn'
						? html`<button class="small" title="New random edge" @click=${this._reroll}>🎲 Re-tear</button>`
						: nothing}
				</div>
				${this._range('Width', 'period', 4, 240, { onSet: (v) => custom({ period: v }), title: 'Width of each tooth' })}
				${this._range('Depth', 'depth', 0, 120, { onSet: (v) => custom({ depth: v }), title: 'How far each tooth reaches' })}
			</section>
		`;
	}

	_renderGap() {
		const s = this.settings;
		return html`
			<section>
				<h2><span>Gap</span></h2>
				${this._range('Size', 'gap', 0, 300)}
				<div class="row">
					<span class="lbl">Fill</span>
					<input
						type="color"
						title="Custom color"
						.value=${live(s.gapColor)}
						@input=${(e) => this._patch({ gapColor: e.target.value, gapTransparent: false })}
					/>
					<div class="swatches">
						${SWATCHES.map(
							(c) => html`<button
								class="swatch ${!s.gapTransparent && s.gapColor.toLowerCase() === c ? 'on' : ''}"
								style="background:${c}"
								title=${c}
								@click=${() => this._patch({ gapColor: c, gapTransparent: false })}
							></button>`,
						)}
						<button
							class="swatch clear ${s.gapTransparent ? 'on' : ''}"
							title="Transparent (PNG only; JPG uses white)"
							@click=${() => this._patch({ gapTransparent: !s.gapTransparent })}
						></button>
					</div>
				</div>
			</section>
		`;
	}

	_renderShadow() {
		const s = this.settings;
		return html`
			<section>
				<h2>
					<label class="check">
						<input type="checkbox" .checked=${live(s.shadow)} @change=${(e) => this._patch({ shadow: e.target.checked })} />
						Drop shadow
					</label>
					${s.shadow
						? html`<input
								type="color"
								class="mini"
								title="Shadow color"
								.value=${live(s.shadowColor)}
								@input=${(e) => this._patch({ shadowColor: e.target.value })}
							/>`
						: nothing}
				</h2>
				${s.shadow
					? html`
							${this._range('Blur', 'shadowBlur', 0, 60)} ${this._range('Opacity', 'shadowOpacity', 0, 100, { unit: '%' })}
							${this._range('Offset', 'shadowOffset', -30, 30)}
							${s.gap === 0 ? html`<p class="hint">The shadow falls into the gap, so it needs a gap to show.</p>` : nothing}
						`
					: nothing}
			</section>
		`;
	}

	_renderExport() {
		const s = this.settings;
		const scene = this._scene;
		const w = scene ? Math.round(scene.outWidth * s.exportScale) : 0;
		const h = scene ? Math.round(scene.outHeight * s.exportScale) : 0;
		return html`
			<footer class="export">
				<div class="row">
					${this._seg(
						[
							['png', 'PNG'],
							['jpeg', 'JPG'],
						],
						s.format,
						(v) => this._patch({ format: v }),
					)}
					${this._seg(
						[
							[0.5, '0.5×', 'Export at half size'],
							[1, '1×', 'Export at original size'],
							[2, '2×', 'Export at double size'],
						],
						s.exportScale,
						(v) => this._patch({ exportScale: v }),
					)}
				</div>
				${s.format === 'jpeg' ? this._range('Quality', 'quality', 40, 100, { unit: '%' }) : nothing}
				<div class="btn-row" aria-live="polite">
					<button
						class="primary download"
						?disabled=${!scene || !!this.exporting}
						aria-busy=${this.exporting === 'download' ? 'true' : 'false'}
						@click=${this._download}
					>
						${this.exporting === 'download'
							? html`<span class="spinner" aria-hidden="true"></span> Exporting…`
							: html`Download ${s.format === 'jpeg' ? 'JPG' : 'PNG'}
									${scene ? html`<span class="dims">${w.toLocaleString()} × ${h.toLocaleString()}</span>` : nothing}`}
					</button>
					<button
						class="copy"
						?disabled=${!scene || !!this.exporting}
						aria-busy=${this.exporting === 'copy' ? 'true' : 'false'}
						@click=${this._copy}
						title="Copy to the clipboard as PNG"
					>
						${this.exporting === 'copy' ? html`<span class="spinner" aria-hidden="true"></span> Copying…` : 'Copy'}
					</button>
				</div>
			</footer>
		`;
	}

	static styles = css`
		:host {
			--accent: #4f46e5;
			--bg: #f6f7f9;
			--panel: #ffffff;
			--pane-bg: #eceef2;
			--line: #dfe2e7;
			--muted: #6b7280;
			--text: #1f2328;
			--input-bg: #ffffff;
			--checker: #dde1e6;
			--hover: #f1f3f6;

			display: block;
			height: 100%;
			color: var(--text);
			font-size: 13px;
		}
		@media (prefers-color-scheme: dark) {
			:host {
				--accent: #818cf8;
				--bg: #16181d;
				--panel: #1d2026;
				--pane-bg: #121418;
				--line: #2e323a;
				--muted: #9aa1ac;
				--text: #e6e8eb;
				--input-bg: #262a31;
				--checker: #1f2228;
				--hover: #262a31;
			}
		}
		* {
			box-sizing: border-box;
		}

		.app {
			display: grid;
			grid-template-columns: 340px minmax(0, 1fr);
			height: 100%;
			overflow: hidden;
			background: var(--bg);
		}

		/* Left column: controls ------------------------------------------------ */
		.sidebar {
			display: flex;
			flex-direction: column;
			min-width: 0;
			min-height: 0;
			background: var(--panel);
			border-right: 1px solid var(--line);
		}
		.brand {
			display: flex;
			align-items: center;
			gap: 8px;
			padding: 12px 14px;
			border-bottom: 1px solid var(--line);
			flex: none;
		}
		.brand svg {
			width: 22px;
			height: 22px;
			color: var(--accent);
			flex: none;
		}
		.brand h1 {
			margin: 0;
			font-size: 18px;
			letter-spacing: -0.01em;
		}
		.brand p {
			margin: 0;
			padding-top: 3px;
			min-width: 0;
			color: var(--muted);
			font-size: 12px;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.controls {
			flex: 1;
			min-height: 0;
			overflow-y: auto;
			overscroll-behavior: contain;
		}
		section {
			padding: 9px 14px 11px;
			border-bottom: 1px solid var(--line);
			display: flex;
			flex-direction: column;
			gap: 7px;
		}
		section:last-child {
			border-bottom: 0;
		}
		section h2 {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 8px;
			min-height: 20px;
			margin: 0;
			font-size: 11px;
			font-weight: 700;
			letter-spacing: 0.06em;
			text-transform: uppercase;
			color: var(--muted);
		}
		.h-actions {
			display: flex;
			gap: 12px;
		}
		.h-note {
			font-weight: 600;
			letter-spacing: 0;
			text-transform: none;
			color: var(--accent);
		}
		.hint {
			margin: 0;
			color: var(--muted);
			font-size: 11.5px;
			line-height: 1.35;
		}

		button {
			font: inherit;
			color: inherit;
			background: var(--input-bg);
			border: 1px solid var(--line);
			border-radius: 7px;
			padding: 5px 11px;
			cursor: pointer;
		}
		button:hover:not(:disabled) {
			background: var(--hover);
		}
		button:disabled {
			opacity: 0.45;
			cursor: default;
		}
		button.primary {
			background: var(--accent);
			border-color: var(--accent);
			color: #fff;
			font-weight: 600;
		}
		button.primary:hover:not(:disabled) {
			background: color-mix(in srgb, var(--accent) 88%, #000);
		}
		button.small {
			padding: 2px 8px;
			font-size: 12px;
			white-space: nowrap;
		}
		button.link {
			border: 0;
			background: none;
			padding: 0;
			color: var(--accent);
			font-size: 12px;
			font-weight: 600;
			letter-spacing: 0;
			text-transform: none;
		}
		button.link.muted {
			color: var(--muted);
		}
		button.link:hover:not(:disabled) {
			background: none;
			text-decoration: underline;
		}
		button.icon {
			width: 22px;
			height: 22px;
			padding: 0;
			display: inline-grid;
			place-items: center;
			font-size: 11px;
			border-radius: 6px;
			flex: none;
		}
		button.danger:hover:not(:disabled) {
			color: #dc2626;
		}
		.btn-row {
			display: flex;
			flex-wrap: wrap;
			gap: 8px;
		}
		.btn-row.center {
			justify-content: center;
		}

		.row {
			display: flex;
			align-items: center;
			gap: 8px;
			min-height: 24px;
		}
		.lbl {
			flex: none;
			width: 76px;
			white-space: nowrap;
		}
		.row input[type='range'] {
			flex: 1;
			min-width: 0;
			margin: 0;
			accent-color: var(--accent);
		}
		.row select {
			flex: 1;
			min-width: 0;
		}
		.num {
			display: inline-flex;
			align-items: center;
			gap: 3px;
			flex: none;
		}
		.unit {
			color: var(--muted);
			font-size: 11px;
			width: 14px;
		}
		input[type='number'],
		select {
			font: inherit;
			color: inherit;
			background: var(--input-bg);
			border: 1px solid var(--line);
			border-radius: 6px;
			padding: 2px 5px;
			height: 24px;
		}
		.num input {
			width: 50px;
			text-align: right;
			font-variant-numeric: tabular-nums;
		}
		.num.wide input {
			width: 76px;
		}
		input[type='color'] {
			width: 32px;
			height: 24px;
			padding: 0 2px;
			border: 1px solid var(--line);
			border-radius: 6px;
			background: var(--input-bg);
			cursor: pointer;
			flex: none;
		}
		input[type='color'].mini {
			width: 26px;
			height: 20px;
		}
		.check {
			display: flex;
			align-items: center;
			gap: 7px;
			cursor: pointer;
		}
		.check input {
			accent-color: var(--accent);
			margin: 0;
		}

		.seg {
			display: flex;
			flex: 1;
			border: 1px solid var(--line);
			border-radius: 8px;
			padding: 2px;
			gap: 2px;
			background: var(--bg);
		}
		.seg button {
			/* Size to the label (never truncate) and share any spare room. */
			flex: 1 1 auto;
			display: inline-grid;
			place-items: center;
			border: 0;
			border-radius: 6px;
			padding: 3px 8px;
			background: transparent;
			white-space: nowrap;
		}
		/* Invisible bold copy of the label so the button is already wide enough
		   for the bold "selected" style and doesn't grow when clicked. */
		.seg button::after {
			content: attr(data-label);
			font-weight: 600;
			height: 0;
			overflow: hidden;
			visibility: hidden;
			pointer-events: none;
		}
		.seg button.on {
			background: var(--panel);
			box-shadow: 0 1px 2px rgb(0 0 0 / 0.15);
			font-weight: 600;
			color: var(--accent);
		}

		/* Images list */
		.images {
			display: flex;
			flex-direction: column;
			gap: 4px;
			max-height: 150px;
			overflow-y: auto;
		}
		.img-row {
			display: flex;
			align-items: center;
			gap: 6px;
			padding: 3px 4px;
			border: 1px solid var(--line);
			border-radius: 8px;
		}
		.img-row img {
			width: 28px;
			height: 28px;
			object-fit: cover;
			object-position: top;
			border-radius: 4px;
			background: var(--checker);
			flex: none;
		}
		.img-meta {
			flex: 1;
			min-width: 0;
			line-height: 1.2;
		}
		.img-name {
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
			font-weight: 500;
		}
		.img-dims {
			color: var(--muted);
			font-size: 11px;
			font-variant-numeric: tabular-nums;
		}

		/* Edge presets */
		.presets {
			display: grid;
			grid-template-columns: repeat(6, 1fr);
			gap: 5px;
		}
		.preset {
			padding: 6px 4px;
			display: grid;
			place-items: center;
		}
		.preset svg {
			width: 100%;
			height: 16px;
			overflow: hidden;
			border-radius: 2px;
		}
		.preset svg path {
			fill: var(--muted);
		}
		.preset.on {
			border-color: var(--accent);
			box-shadow: inset 0 0 0 1px var(--accent);
		}
		.preset.on svg path {
			fill: var(--accent);
		}

		/* Gap swatches */
		.swatches {
			display: flex;
			gap: 5px;
			flex-wrap: wrap;
		}
		.swatch {
			width: 20px;
			height: 20px;
			padding: 0;
			border-radius: 50%;
			border: 1px solid var(--line);
			box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.08);
		}
		.swatch.on {
			outline: 2px solid var(--accent);
			outline-offset: 1px;
		}
		.swatch.clear {
			background: repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0 / 8px 8px;
		}

		/* Cuts list */
		.cuts {
			display: flex;
			flex-direction: column;
			gap: 4px;
		}
		.cut {
			display: flex;
			align-items: center;
			gap: 5px;
			padding: 3px 5px;
			border: 1px solid var(--line);
			border-radius: 8px;
			cursor: pointer;
		}
		.cut.sel {
			border-color: var(--accent);
			box-shadow: inset 0 0 0 1px var(--accent);
		}
		.cut:focus {
			outline: none;
		}
		.cut:focus-visible {
			outline: 2px solid var(--accent);
			outline-offset: 2px;
		}
		.cut-name {
			width: 18px;
			height: 18px;
			border-radius: 50%;
			background: #dc2626;
			color: #fff;
			font-size: 11px;
			font-weight: 700;
			display: grid;
			place-items: center;
			flex: none;
		}
		.cut input {
			flex: 0 1 64px;
			width: 64px;
			min-width: 44px;
			text-align: right;
			font-variant-numeric: tabular-nums;
		}
		.cut .to {
			color: var(--muted);
		}
		.cut .removed {
			flex: 1;
			text-align: right;
			color: var(--muted);
			font-size: 11px;
			font-variant-numeric: tabular-nums;
			white-space: nowrap;
		}

		/* Bleed insets */
		.check .hint {
			margin-left: 2px;
		}
		.inset-row {
			gap: 6px;
		}
		.inset {
			display: inline-flex;
			align-items: center;
			gap: 4px;
			min-width: 0;
		}
		.inset .side {
			color: var(--muted);
			font-size: 11.5px;
		}
		.inset .num input {
			width: 44px;
		}
		.cut-ref {
			display: inline-grid;
			place-items: center;
			width: 16px;
			height: 16px;
			border-radius: 50%;
			background: #dc2626;
			color: #fff;
			font-size: 10px;
			font-weight: 700;
			vertical-align: 1px;
		}

		/* Export, pinned to the bottom of the left column */
		.export {
			flex: none;
			display: flex;
			flex-direction: column;
			gap: 8px;
			padding: 12px 14px;
			border-top: 1px solid var(--line);
			background: var(--panel);
		}
		.export .row {
			gap: 8px;
		}
		.export .seg:first-child {
			flex: 0.8;
		}
		.download {
			flex: 1;
			display: flex;
			align-items: center;
			justify-content: center;
			gap: 8px;
			padding: 7px 12px;
			min-height: 34px;
		}
		.copy {
			display: inline-flex;
			align-items: center;
			gap: 6px;
		}
		/* Keep the busy button readable rather than faded like a disabled one. */
		button[aria-busy='true']:disabled {
			opacity: 1;
			cursor: progress;
		}
		.spinner {
			width: 13px;
			height: 13px;
			flex: none;
			border: 2px solid currentColor;
			border-right-color: transparent;
			border-radius: 50%;
			animation: spin 0.7s linear infinite;
		}
		@keyframes spin {
			to {
				transform: rotate(360deg);
			}
		}
		@media (prefers-reduced-motion: reduce) {
			.spinner {
				animation-duration: 2s;
			}
		}
		.download .dims {
			font-weight: 400;
			font-size: 11px;
			opacity: 0.8;
			font-variant-numeric: tabular-nums;
		}

		/* Right column: workspace --------------------------------------------- */
		.workspace {
			display: flex;
			flex-direction: column;
			min-width: 0;
			min-height: 0;
		}
		.toolbar {
			/* Anchors the help panel, which drops down over the panes. */
			position: relative;
			z-index: 3;
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 14px 10px;
			padding: 8px 12px 14px;
			border-bottom: 1px solid var(--line);
			background: var(--panel);
			flex: none;
		}
		.seg.zoom {
			flex: none;
		}
		.seg.zoom button {
			flex: none;
			padding: 4px 10px;
		}
		/* % field with the custom-zoom slider tucked underneath, same width. The
		   slider sits in the toolbar's bottom padding so showing it doesn't move
		   anything. */
		.zoom-box {
			position: relative;
			flex: none;
			width: 72px;
		}
		.zoom-field {
			display: flex;
			align-items: center;
			width: 100%;
			height: 30px;
			padding: 0 8px 0 2px;
			border: 1px solid var(--line);
			border-radius: 8px;
			background: var(--input-bg);
			color: var(--muted);
			cursor: text;
		}
		.zoom-field.on {
			border-color: var(--accent);
			color: var(--text);
		}
		.zoom-field:focus-within {
			border-color: var(--accent);
			box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 25%, transparent);
		}
		.zoom-slider {
			position: absolute;
			left: 0;
			top: calc(100% + 2px);
			width: 100%;
			height: 10px;
			margin: 0;
			padding: 0;
			background: transparent;
			-webkit-appearance: none;
			appearance: none;
			opacity: 0.8;
			cursor: pointer;
		}
		.zoom-slider:hover,
		.zoom-slider:focus-visible {
			opacity: 1;
		}
		.zoom-slider:focus-visible {
			outline: 2px solid var(--accent);
			outline-offset: 1px;
			border-radius: 4px;
		}
		.zoom-slider::-webkit-slider-runnable-track {
			height: 3px;
			border-radius: 2px;
			background: var(--line);
		}
		.zoom-slider::-webkit-slider-thumb {
			-webkit-appearance: none;
			width: 10px;
			height: 10px;
			margin-top: -3.5px;
			border: 0;
			border-radius: 50%;
			background: var(--accent);
		}
		.zoom-slider::-moz-range-track {
			height: 3px;
			border-radius: 2px;
			background: var(--line);
		}
		.zoom-slider::-moz-range-thumb {
			width: 10px;
			height: 10px;
			border: 0;
			border-radius: 50%;
			background: var(--accent);
		}
		.zoom-field input {
			flex: 1;
			min-width: 0;
			width: auto;
			height: 28px;
			border: 0;
			background: transparent;
			padding: 0 2px;
			text-align: right;
			font-weight: 600;
			color: inherit;
			outline: none;
			-moz-appearance: textfield;
			appearance: textfield;
		}
		.zoom-field input::-webkit-inner-spin-button,
		.zoom-field input::-webkit-outer-spin-button {
			-webkit-appearance: none;
			margin: 0;
		}
		/* Help button and GitHub link, pushed to the right end of the toolbar. */
		.toolbar-end {
			margin-left: auto;
			display: flex;
			align-items: center;
			gap: 6px;
		}
		.round {
			box-sizing: border-box;
			width: 26px;
			height: 26px;
			padding: 0;
			flex: none;
			display: grid;
			place-items: center;
			border: 1px solid var(--line);
			border-radius: 50%;
			background: var(--input-bg);
			color: var(--muted);
			font-weight: 700;
			font-size: 13px;
			text-decoration: none;
		}
		.round.on,
		.round:hover {
			color: var(--accent);
			border-color: var(--accent);
		}
		.round:focus-visible {
			outline: 2px solid var(--accent);
			outline-offset: 2px;
		}
		.help {
			position: absolute;
			top: calc(100% + 6px);
			right: 12px;
			z-index: 5;
			width: min(380px, calc(100% - 24px));
			padding: 10px 14px 12px;
			background: var(--panel);
			border: 1px solid var(--line);
			border-radius: 10px;
			box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
			font-size: 12.5px;
			line-height: 1.45;
		}
		.help-head {
			display: flex;
			align-items: center;
			justify-content: space-between;
			margin-bottom: 4px;
		}
		.help h3 {
			margin: 0;
			font-size: 13px;
		}
		.help ul {
			margin: 0;
			padding-left: 18px;
			display: grid;
			gap: 5px;
		}
		.help b {
			font-weight: 600;
		}
		.help li::marker {
			color: var(--muted);
		}
		.panes {
			flex: 1;
			min-height: 0;
			display: flex;
		}
		.panes.cols {
			flex-direction: row;
		}
		.panes.rows {
			flex-direction: column;
		}
		.panes > * {
			flex: 1 1 0;
		}
		.panes.cols > jagged-source-view {
			border-right: 1px solid var(--line);
		}
		.panes.rows > jagged-source-view {
			border-bottom: 1px solid var(--line);
		}

		.empty {
			flex: 1;
			display: grid;
			place-items: center;
			padding: 24px;
			cursor: pointer;
			background: var(--pane-bg);
		}
		.empty-card {
			max-width: 420px;
			text-align: center;
			padding: 32px;
			border: 2px dashed var(--line);
			border-radius: 18px;
			background: var(--panel);
		}
		.empty-card svg {
			width: 96px;
			height: 96px;
			color: var(--muted);
		}
		.empty-card h2 {
			margin: 8px 0 6px;
			font-size: 20px;
		}
		.empty-card p {
			margin: 0 0 18px;
			color: var(--muted);
			line-height: 1.5;
		}
		kbd {
			font: inherit;
			font-size: 11px;
			border: 1px solid var(--line);
			border-bottom-width: 2px;
			border-radius: 4px;
			padding: 0 4px;
			margin: 0 1px;
			background: var(--input-bg);
		}

		.drop-overlay {
			position: fixed;
			inset: 0;
			display: grid;
			place-items: center;
			background: color-mix(in srgb, var(--accent) 18%, transparent);
			border: 3px dashed var(--accent);
			pointer-events: none;
			z-index: 10;
		}
		.drop-overlay div {
			background: var(--accent);
			color: #fff;
			font-size: 18px;
			font-weight: 600;
			padding: 12px 22px;
			border-radius: 999px;
		}
		.toast {
			position: fixed;
			left: 50%;
			bottom: 20px;
			transform: translateX(-50%);
			background: #111827;
			color: #fff;
			padding: 9px 16px;
			border-radius: 999px;
			box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
			z-index: 11;
			max-width: calc(100vw - 32px);
		}

		/* Phones: stack the columns and let the page scroll. Works down to 320px. */
		@media (max-width: 760px) {
			.app {
				/* minmax(0, ...) so long content (file names etc.) can't widen the page. */
				grid-template-columns: minmax(0, 1fr);
				grid-template-rows: 85vh auto;
				grid-template-rows: 85svh auto;
				height: auto;
				overflow: visible;
			}
			section,
			.export,
			.brand {
				padding-left: 12px;
				padding-right: 12px;
			}
			.toolbar {
				padding: 8px 8px 14px;
			}
			.lbl {
				width: 68px;
			}
			.empty {
				padding: 12px;
			}
			.empty-card {
				padding: 20px 14px;
			}
			.workspace {
				order: 1;
			}
			.sidebar {
				order: 2;
				border-right: 0;
				border-top: 1px solid var(--line);
			}
			.controls {
				overflow: visible;
			}
			.panes {
				flex-direction: column !important;
			}
		}
	`;
}

customElements.define('jagged-app', JaggedApp);
