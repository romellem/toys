// Live preview of the final image. The seams can be dragged to slide where
// the cut happens, and the handle on the far edge resizes the output.
import { LitElement, html, svg, css, nothing, repeat } from 'lit';
import { baseV, toXY } from './geometry.js';
import { renderScene } from './render.js';
import { paneStyles } from './pane-styles.js';

const MAX_PREVIEW_PIXELS = 24e6;

export class JaggedResultView extends LitElement {
	static properties = {
		scene: { attribute: false },
		selectedId: { attribute: false },
		_zoom: { state: true },
		_box: { state: true },
		_dragging: { state: true },
	};

	static styles = [
		paneStyles,
		css`
			.stage {
				background: repeating-conic-gradient(var(--checker) 0 25%, transparent 0 50%) 0 0 / 16px 16px;
				box-shadow: 0 1px 3px rgb(0 0 0 / 0.18), 0 0 0 1px var(--line);
			}
			.frame {
				margin: auto;
				flex: none;
			}
			.frame .stage {
				margin: 0;
			}
			canvas {
				display: block;
			}
			svg.overlay {
				position: absolute;
				inset: 0;
				overflow: visible;
				pointer-events: none;
			}
			.seam-hit {
				fill: none;
				stroke: transparent;
				stroke-width: 18;
				pointer-events: stroke;
				touch-action: none;
			}
			.seam-line {
				fill: none;
				stroke: var(--accent);
				stroke-width: 1.5;
				stroke-dasharray: 6 4;
				opacity: 0;
				transition: opacity 0.12s;
				pointer-events: none;
			}
			.seam:hover .seam-line,
			.seam.sel .seam-line {
				opacity: 0.9;
			}
			.grip {
				pointer-events: all;
				touch-action: none;
			}
			.grip rect {
				fill: var(--accent);
				stroke: #fff;
				stroke-width: 1.5;
				opacity: 0.75;
				transition: opacity 0.12s;
			}
			.grip path {
				fill: none;
				stroke: #fff;
				stroke-width: 1.8;
				stroke-linecap: round;
				stroke-linejoin: round;
			}
			.seam:hover .grip rect,
			.seam.sel .grip rect {
				opacity: 1;
			}
			.end {
				position: absolute;
				display: flex;
				align-items: center;
				justify-content: center;
				touch-action: none;
				user-select: none;
				-webkit-user-select: none;
			}
			.end.vertical {
				left: 0;
				right: 0;
				top: 100%;
				height: 18px;
				cursor: ns-resize;
			}
			.end.horizontal {
				top: 0;
				bottom: 0;
				left: 100%;
				width: 18px;
				cursor: ew-resize;
			}
			.end span {
				background: var(--accent);
				color: #fff;
				font-size: 10px;
				font-weight: 600;
				letter-spacing: 0.02em;
				border-radius: 999px;
				padding: 2px 8px;
				white-space: nowrap;
				opacity: 0.8;
				box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
			}
			.end.horizontal span {
				writing-mode: vertical-rl;
				padding: 8px 2px;
			}
			.end:hover span {
				opacity: 1;
			}
			:host([dragging]) .stage,
			:host([dragging]) .stage * {
				cursor: grabbing !important;
			}
		`,
	];

	constructor() {
		super();
		this.scene = null;
		this.selectedId = null;
		this._zoom = 'fit';
		this._box = { w: 0, h: 0 };
		this._dragging = null;
		this._z = 1;
		this._raf = 0;
	}

	firstUpdated() {
		this._observe();
	}

	connectedCallback() {
		super.connectedCallback();
		if (this.hasUpdated) this._observe();
	}

	disconnectedCallback() {
		super.disconnectedCallback();
		this._ro?.disconnect();
		cancelAnimationFrame(this._raf);
		this._raf = 0;
	}

	_observe() {
		const scroller = this.renderRoot.querySelector('.scroller');
		if (!scroller) return;
		this._ro?.disconnect();
		this._ro = new ResizeObserver(() => {
			this._box = { w: scroller.clientWidth, h: scroller.clientHeight };
		});
		this._ro.observe(scroller);
	}

	_computeZoom(W, H) {
		// Leave room for the resize handle on the far edge.
		const vert = this.scene.stack === 'vertical';
		const bw = Math.max(40, this._box.w - 32 - (vert ? 0 : 22));
		const bh = Math.max(40, this._box.h - 32 - (vert ? 22 : 0));
		if (this._zoom === '100') return 1;
		if (this._zoom === 'fit') return Math.min(bw / W, bh / H, 1);
		return Math.min(vert ? bw / W : bh / H, 1);
	}

	updated(changed) {
		if (changed.has('_dragging')) this.toggleAttribute('dragging', !!this._dragging);
		if (!this._raf) {
			this._raf = requestAnimationFrame(() => {
				this._raf = 0;
				this._draw();
			});
		}
	}

	_draw() {
		const sc = this.scene;
		const canvas = this.renderRoot.querySelector('canvas');
		if (!sc || !canvas) return;
		const dpr = window.devicePixelRatio || 1;
		let k = Math.min(this._z * dpr, 2);
		const area = sc.outWidth * sc.outHeight;
		if (area * k * k > MAX_PREVIEW_PIXELS) k = Math.sqrt(MAX_PREVIEW_PIXELS / area);
		const cw = Math.max(1, Math.round(sc.outWidth * k));
		const ch = Math.max(1, Math.round(sc.outHeight * k));
		if (canvas.width !== cw) canvas.width = cw;
		if (canvas.height !== ch) canvas.height = ch;
		const ctx = canvas.getContext('2d');
		renderScene(ctx, sc, cw / sc.outWidth, { quality: 'medium' });
	}

	render() {
		const sc = this.scene;
		if (!sc) return nothing;
		const W = sc.outWidth;
		const H = sc.outHeight;
		const z = this._computeZoom(W, H);
		this._z = z;
		const vert = sc.stack === 'vertical';
		const removed = sc.layout.length - sc.outLength;

		return html`
			<div class="bar">
				<span class="title">Result</span>
				<span class="meta"
					>${W} × ${H}px${sc.cuts.length ? ` · ${removed >= 0 ? '−' : '+'}${Math.abs(removed).toLocaleString()}px` : ''} ·
					drag a seam to move it</span
				>
				<select @change=${(e) => (this._zoom = e.target.value)} title="Zoom">
					<option value="fit" ?selected=${this._zoom === 'fit'}>Fit all</option>
					<option value="cross" ?selected=${this._zoom === 'cross'}>Fit ${vert ? 'width' : 'height'}</option>
					<option value="100" ?selected=${this._zoom === '100'}>100%</option>
				</select>
			</div>
			<div class="scroller">
				<div class="frame" style=${vert ? 'padding-bottom:22px' : 'padding-right:22px'}>
				<div class="stage ${sc.stack}" style="width:${W * z}px;height:${H * z}px">
					<canvas style="width:${W * z}px;height:${H * z}px"></canvas>
					<svg class="overlay" width=${W * z} height=${H * z}>
						${repeat(
							sc.cuts,
							(c) => c.id,
							(c, i) => this._renderSeam(c, i, z),
						)}
					</svg>
					${sc.cuts.length
						? html`<div
								class="end ${sc.stack}"
								title="Drag to change how much is cut out"
								@pointerdown=${(e) => this._downEnd(e)}
							>
								<span>drag to resize</span>
							</div>`
						: nothing}
				</div>
				</div>
			</div>
		`;
	}

	_renderSeam(c, i, z) {
		const sc = this.scene;
		const { stack, layout, offsets, gv } = sc;
		const cross = layout.cross;
		// Middle of the gap, including the teeth.
		const depth = Math.max(0, Number(sc.settings.depth) || 0);
		const cv = c.a + offsets[i] + (gv + depth * sc.cos) / 2;
		const toPx = (u, v) => toXY(stack, u, v).map((n) => n * z);
		const [x1, y1] = toPx(0, baseV(sc, cv, 0));
		const [x2, y2] = toPx(cross, baseV(sc, cv, cross));
		const [cx, cy] = toPx(cross / 2, cv);
		const sel = c.id === this.selectedId;
		const vert = stack === 'vertical';
		const cursor = vert ? 'ns-resize' : 'ew-resize';
		// Double-headed arrow along the main axis.
		const arrow = vert ? 'M0,-5 L0,5 M-3,-2.5 L0,-5.5 L3,-2.5 M-3,2.5 L0,5.5 L3,2.5' : 'M-5,0 L5,0 M-2.5,-3 L-5.5,0 L-2.5,3 M2.5,-3 L5.5,0 L2.5,3';
		const [rw, rh] = vert ? [30, 18] : [18, 30];
		return svg`
			<g class="seam ${sel ? 'sel' : ''}" style="cursor:${cursor}">
				<line class="seam-line" x1=${x1} y1=${y1} x2=${x2} y2=${y2}></line>
				<line class="seam-hit" x1=${x1} y1=${y1} x2=${x2} y2=${y2} @pointerdown=${(e) => this._downSeam(e, c)}></line>
				<g class="grip" transform="translate(${cx} ${cy})" @pointerdown=${(e) => this._downSeam(e, c)}>
					<title>Drag to move this cut</title>
					<rect x=${-rw / 2} y=${-rh / 2} width=${rw} height=${rh} rx="9"></rect>
					<path d=${arrow}></path>
				</g>
			</g>
		`;
	}

	_clientMain(e) {
		return this.scene.stack === 'vertical' ? e.clientY : e.clientX;
	}

	_track(e, onDelta) {
		e.preventDefault();
		e.stopPropagation();
		// Use the zoom from the start of the drag: in "fit" mode the zoom changes
		// as the output resizes, which would otherwise feed back into the drag.
		const z0 = this._z;
		const start = this._clientMain(e);
		const move = (ev) => onDelta((this._clientMain(ev) - start) / z0);
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			this._dragging = null;
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
	}

	_emit(name, detail) {
		this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
	}

	_downSeam(e, cut) {
		if (e.button !== 0) return;
		this._dragging = 'move';
		this._emit('cut-select', { id: cut.id });
		const { a, b } = cut;
		this._track(e, (dm) => this._emit('cut-change', { id: cut.id, mode: 'move', a: a + dm, b: b + dm }));
	}

	_downEnd(e) {
		if (e.button !== 0) return;
		const cuts = this.scene.cuts;
		const cut = cuts.find((c) => c.id === this.selectedId) || cuts[cuts.length - 1];
		if (!cut) return;
		this._dragging = 'resize';
		this._emit('cut-select', { id: cut.id });
		const { b } = cut;
		// Pulling the edge outward shows more, i.e. removes less.
		this._track(e, (dm) => this._emit('cut-change', { id: cut.id, mode: 'b', b: b - dm }));
	}
}

customElements.define('jagged-result-view', JaggedResultView);
