// Shows the original image(s) with the removed bands drawn on top. Drag a
// band to move it, or drag either of its edges to make it bigger/smaller.
import { LitElement, html, svg, css, nothing, repeat } from 'lit';
import { shiftPts, toXY, baseV } from './geometry.js';
import { paneStyles } from './pane-styles.js';

export class JaggedSourceView extends LitElement {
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
			svg {
				display: block;
				overflow: hidden;
				box-shadow: 0 1px 3px rgb(0 0 0 / 0.18), 0 0 0 1px var(--line);
				background: repeating-conic-gradient(var(--checker) 0 25%, transparent 0 50%) 0 0 / 16px 16px;
			}
			.band {
				stroke: none;
				cursor: grab;
				touch-action: none;
			}
			.band-tint {
				fill: rgb(239 68 68 / 0.22);
				pointer-events: none;
			}
			.edge {
				fill: none;
				stroke: rgb(220 38 38 / 0.9);
				stroke-width: 1.5;
				pointer-events: none;
			}
			.line {
				fill: none;
				stroke: rgb(220 38 38);
				stroke-width: 1;
				stroke-dasharray: 5 4;
				pointer-events: none;
			}
			.hit {
				fill: none;
				stroke: transparent;
				stroke-width: 14;
				touch-action: none;
			}
			.hit:hover + .knob,
			.knob:hover {
				r: 8;
			}
			.knob {
				fill: #fff;
				stroke: rgb(220 38 38);
				stroke-width: 2;
				touch-action: none;
				transition: r 0.1s;
			}
			.cut.sel .edge,
			.cut.sel .line {
				stroke: var(--accent);
			}
			.cut.sel .knob {
				stroke: var(--accent);
			}
			.cut.sel .band-tint {
				fill: color-mix(in srgb, var(--accent) 22%, transparent);
			}
			.label {
				font: 600 12px system-ui, sans-serif;
				fill: #fff;
				paint-order: stroke;
				stroke: rgb(0 0 0 / 0.65);
				stroke-width: 3px;
				stroke-linejoin: round;
				text-anchor: middle;
				dominant-baseline: middle;
				pointer-events: none;
			}
			.boundary {
				stroke: var(--accent);
				stroke-width: 1;
				stroke-dasharray: 2 3;
				opacity: 0.8;
				pointer-events: none;
			}
			:host([dragging]) svg,
			:host([dragging]) svg * {
				cursor: grabbing !important;
			}
		`,
	];

	constructor() {
		super();
		this.scene = null;
		this.selectedId = null;
		this._zoom = 'cross';
		this._box = { w: 0, h: 0 };
		this._dragging = null;
		this._z = 1;
	}

	firstUpdated() {
		this._observe();
	}

	updated(changed) {
		if (changed.has('_dragging')) this.toggleAttribute('dragging', !!this._dragging);
	}

	connectedCallback() {
		super.connectedCallback();
		if (this.hasUpdated) this._observe();
	}

	disconnectedCallback() {
		super.disconnectedCallback();
		this._ro?.disconnect();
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
		const bw = Math.max(40, this._box.w - 32);
		const bh = Math.max(40, this._box.h - 32);
		if (this._zoom === '100') return 1;
		if (this._zoom === 'fit') return Math.min(bw / W, bh / H, 1);
		return Math.min(this.scene.stack === 'vertical' ? bw / W : bh / H, 1);
	}

	render() {
		const sc = this.scene;
		if (!sc) return nothing;
		const { stack, layout } = sc;
		const [W, H] = toXY(stack, layout.cross, layout.length);
		const z = this._computeZoom(W, H);
		this._z = z;

		return html`
			<div class="bar">
				<span class="title">Source</span>
				<span class="meta">${W} × ${H}px · drag a band to move it, drag its edges to resize</span>
				<select @change=${(e) => (this._zoom = e.target.value)} title="Zoom">
					<option value="cross" ?selected=${this._zoom === 'cross'}>Fit ${stack === 'vertical' ? 'width' : 'height'}</option>
					<option value="fit" ?selected=${this._zoom === 'fit'}>Fit all</option>
					<option value="100" ?selected=${this._zoom === '100'}>100%</option>
				</select>
			</div>
			<div class="scroller">
				<div class="stage" style="width:${W * z}px;height:${H * z}px">
					<svg width=${W * z} height=${H * z} viewBox="0 0 ${W * z} ${H * z}">
						<defs>
							<pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
								<rect width="8" height="8" fill="rgb(0 0 0 / 0.08)"></rect>
								<line x1="0" y1="0" x2="0" y2="8" stroke="rgb(220 38 38 / 0.45)" stroke-width="3"></line>
							</pattern>
						</defs>
						${layout.items.map((it) => {
							const [x, y] = toXY(stack, it.crossPos, it.main);
							const [w, h] = toXY(stack, it.crossSize, it.mainSize);
							return svg`<image href=${it.image.url} x=${x * z} y=${y * z} width=${w * z} height=${h * z} preserveAspectRatio="none"></image>`;
						})}
						${layout.boundaries.map((bd) => {
							const [x1, y1] = toXY(stack, 0, bd);
							const [x2, y2] = toXY(stack, layout.cross, bd);
							return svg`<line class="boundary" x1=${x1 * z} y1=${y1 * z} x2=${x2 * z} y2=${y2 * z}></line>`;
						})}
						${repeat(
							sc.cuts,
							(c) => c.id,
							(c) => this._renderCut(c, z),
						)}
					</svg>
				</div>
			</div>
		`;
	}

	_points(pts, z) {
		const { stack } = this.scene;
		let out = '';
		for (const [u, v] of pts) {
			const [x, y] = toXY(stack, u, v);
			out += `${(x * z).toFixed(1)},${(y * z).toFixed(1)} `;
		}
		return out;
	}

	_renderCut(c, z) {
		const sc = this.scene;
		const { stack, layout } = sc;
		const cross = layout.cross;
		const uc = cross / 2;
		const edgeA = shiftPts(c.tpl.pts, c.a);
		const edgeB = shiftPts(c.tpl.pts, c.b);
		const band = this._points(edgeA.concat(edgeB.slice().reverse()), z);
		const line = (cv) => this._points([[0, baseV(sc, cv, 0)], [cross, baseV(sc, cv, cross)]], z);
		const sel = c.id === this.selectedId;
		const cursor = stack === 'vertical' ? 'ns-resize' : 'ew-resize';
		const [ax, ay] = toXY(stack, uc, c.a);
		const [bx, by] = toXY(stack, uc, c.b);
		const [lx, ly] = toXY(stack, uc, (c.a + c.b) / 2);
		const removed = c.b - c.a;

		return svg`
			<g class="cut ${sel ? 'sel' : ''}">
				<polygon class="band-tint" points=${band}></polygon>
				<polygon class="band" fill="url(#hatch)" points=${band} @pointerdown=${(e) => this._down(e, c, 'move')}></polygon>
				<polyline class="edge" points=${this._points(edgeA, z)}></polyline>
				<polyline class="edge" points=${this._points(edgeB, z)}></polyline>
				<polyline class="line" points=${line(c.a)}></polyline>
				<polyline class="line" points=${line(c.b)}></polyline>
				<polyline class="hit" points=${line(c.a)} style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, 'a')}></polyline>
				<circle class="knob" cx=${ax * z} cy=${ay * z} r="6" style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, 'a')}></circle>
				<polyline class="hit" points=${line(c.b)} style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, 'b')}></polyline>
				<circle class="knob" cx=${bx * z} cy=${by * z} r="6" style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, 'b')}></circle>
				<text class="label" x=${lx * z} y=${ly * z}>✂ ${removed.toLocaleString()} px</text>
			</g>
		`;
	}

	_mainAt(e) {
		const svgEl = this.renderRoot.querySelector('svg');
		const r = svgEl.getBoundingClientRect();
		return this.scene.stack === 'vertical' ? (e.clientY - r.top) / this._z : (e.clientX - r.left) / this._z;
	}

	_down(e, cut, mode) {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const start = { id: cut.id, mode, a: cut.a, b: cut.b, main: this._mainAt(e) };
		this._dragging = mode;
		this.dispatchEvent(new CustomEvent('cut-select', { detail: { id: cut.id }, bubbles: true, composed: true }));

		const move = (ev) => {
			const dm = this._mainAt(ev) - start.main;
			const detail = { id: start.id, mode };
			if (mode === 'a') detail.a = start.a + dm;
			else if (mode === 'b') detail.b = start.b + dm;
			else {
				detail.a = start.a + dm;
				detail.b = start.b + dm;
			}
			this.dispatchEvent(new CustomEvent('cut-change', { detail, bubbles: true, composed: true }));
		};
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
}

customElements.define('jagged-source-view', JaggedSourceView);
