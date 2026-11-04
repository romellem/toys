// Shows the original image(s) with the removed bands drawn on top. Drag a
// band to move it, or drag either of its edges to make it bigger/smaller.
import { LitElement, html, svg, css, nothing, repeat } from 'lit';
import { shiftPts, toXY, baseV } from './geometry.js';
import { paneStyles } from './pane-styles.js';

export class JaggedSourceView extends LitElement {
	static properties = {
		scene: { attribute: false },
		selectedId: { attribute: false },
		z: { attribute: false }, // zoom factor, chosen by the app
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
			.cut:not(.sel) .band-tint {
				fill: rgb(239 68 68 / 0.14);
			}
			.cut.sel .edge {
				stroke-width: 2;
			}
			.cut.sel .line {
				stroke-dasharray: none;
				stroke-width: 1.5;
			}
			.cut.sel .knob {
				fill: rgb(220 38 38);
				stroke: #fff;
			}
			/* "✂ N px removed" label. HTML rather than SVG text so it can wrap
			   when the image is narrow (e.g. on phones). */
			.pill {
				position: absolute;
				transform: translate(-50%, -50%);
				box-sizing: border-box;
				width: max-content;
				padding: 2px 8px;
				border: 1.5px solid #fff;
				border-radius: 10px;
				background: rgb(220 38 38 / 0.85);
				color: #fff;
				font: 600 12px/1.25 system-ui, -apple-system, sans-serif;
				text-align: center;
				overflow-wrap: anywhere;
				pointer-events: none;
				user-select: none;
				-webkit-user-select: none;
			}
			.pill.sel {
				background: rgb(220 38 38);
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
		this.z = 0.1;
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
		// Report the space available for the image; the app picks the zoom.
		this._ro = new ResizeObserver(() => {
			const detail = { pane: 'source', w: Math.max(1, scroller.clientWidth - 32), h: Math.max(1, scroller.clientHeight - 32) };
			this.dispatchEvent(new CustomEvent('pane-resize', { detail, bubbles: true, composed: true }));
		});
		this._ro.observe(scroller);
	}

	render() {
		const sc = this.scene;
		if (!sc) return nothing;
		const { stack, layout } = sc;
		const [W, H] = toXY(stack, layout.cross, layout.length);
		const z = this.z;
		this._z = z;

		return html`
			<div class="bar">
				<span class="title">Source</span>
				<span class="meta">${W.toLocaleString()} × ${H.toLocaleString()} px</span>
			</div>
			<div class="scroller">
				<div class="stage" style="width:${W * z}px;height:${H * z}px">
					<svg width=${W * z} height=${H * z} viewBox="0 0 ${W * z} ${H * z}">
						<defs>
							<pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
								<rect width="8" height="8" fill="rgba(0,0,0,0.06)"></rect>
								<line x1="0" y1="0" x2="0" y2="8" stroke="rgba(220,38,38,0.4)" stroke-width="3"></line>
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
					${repeat(
						sc.cuts,
						(c) => c.id,
						(c) => this._renderLabel(c, z, W * z),
					)}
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
		const { stack } = sc;
		const vert = stack === 'vertical';
		// Removed area: between where the piece before ends and the piece after starts.
		const band = this._points(shiftPts(c.endPts, c.a).concat(shiftPts(c.startPts, c.b).reverse()), z);
		const jagA = this._points(shiftPts(c.jag, c.a), z);
		const jagB = this._points(shiftPts(c.jag, c.b), z);
		// Straight edges of the cut "rectangle" (a parallelogram when tilted).
		const { L, R } = c;
		const at = (u, cv) => toXY(stack, u, baseV(sc, cv, u)).map((n) => n * z);
		const seg = (p, q) => `${p[0].toFixed(1)},${p[1].toFixed(1)} ${q[0].toFixed(1)},${q[1].toFixed(1)}`;
		const topLine = seg(at(L, c.a), at(R, c.a));
		const bottomLine = seg(at(L, c.b), at(R, c.b));
		const leftLine = seg(at(L, c.a), at(L, c.b));
		const rightLine = seg(at(R, c.a), at(R, c.b));
		const mid = (L + R) / 2;
		const knobA = at(mid, c.a);
		const knobB = at(mid, c.b);
		const knobL = at(L, (c.a + c.b) / 2);
		const knobR = at(R, (c.a + c.b) / 2);
		const sel = c.id === this.selectedId;
		const mainCursor = vert ? 'ns-resize' : 'ew-resize';
		const sideCursor = vert ? 'ew-resize' : 'ns-resize';
		const knob = (p, cursor, mode) =>
			svg`<circle class="knob" cx=${p[0]} cy=${p[1]} r="6" style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, mode)}></circle>`;
		const hit = (pts, cursor, mode) =>
			svg`<polyline class="hit" points=${pts} style="cursor:${cursor}" @pointerdown=${(e) => this._down(e, c, mode)}></polyline>`;

		return svg`
			<g class="cut ${sel ? 'sel' : ''} ${c.bleed ? 'inset' : ''}">
				<polygon class="band-tint" points=${band}></polygon>
				<polygon
					class="band"
					fill="url(#hatch)"
					points=${band}
					style="cursor:${c.bleed ? 'move' : 'grab'}"
					@pointerdown=${(e) => this._down(e, c, 'move')}
				></polygon>
				<polyline class="edge" points=${jagA}></polyline>
				<polyline class="edge" points=${jagB}></polyline>
				<polyline class="line" points=${topLine}></polyline>
				<polyline class="line" points=${bottomLine}></polyline>
				${c.bleed
					? svg`
						<polyline class="line side" points=${leftLine}></polyline>
						<polyline class="line side" points=${rightLine}></polyline>
						${hit(leftLine, sideCursor, 'l')} ${hit(rightLine, sideCursor, 'r')}
					`
					: ''}
				${hit(topLine, mainCursor, 'a')} ${hit(bottomLine, mainCursor, 'b')}
				${knob(knobA, mainCursor, 'a')} ${knob(knobB, mainCursor, 'b')}
				${c.bleed ? svg`${knob(knobL, sideCursor, 'l')} ${knob(knobR, sideCursor, 'r')}` : ''}
			</g>
		`;
	}

	_renderLabel(c, z, stageW) {
		const { stack } = this.scene;
		const [lx, ly] = toXY(stack, (c.L + c.R) / 2, (c.a + c.b) / 2);
		const cx = lx * z;
		// The label is centred on cx, so cap its width at twice the distance to
		// the nearest side; it wraps instead of spilling out of the image.
		const maxW = Math.max(48, 2 * Math.min(cx, stageW - cx) - 8);
		const sel = c.id === this.selectedId;
		return html`<div class="pill ${sel ? 'sel' : ''}" style="left:${cx}px;top:${ly * z}px;max-width:${maxW}px">
			✂ ${(c.b - c.a).toLocaleString()}&nbsp;px removed
		</div>`;
	}

	/** Pointer position in source pixels, split into main and cross axes. */
	_pointAt(e) {
		const svgEl = this.renderRoot.querySelector('svg');
		const r = svgEl.getBoundingClientRect();
		const x = (e.clientX - r.left) / this._z;
		const y = (e.clientY - r.top) / this._z;
		return this.scene.stack === 'vertical' ? { main: y, cross: x } : { main: x, cross: y };
	}

	/**
	 * Drag modes: 'a' / 'b' move the cut's start / end, 'l' / 'r' move the
	 * insets, 'move' slides the whole cut (sideways too when it has insets).
	 */
	_down(e, cut, mode) {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const cross = this.scene.layout.cross;
		const p0 = this._pointAt(e);
		const start = { a: cut.a, b: cut.b, inL: cut.L, inR: cross - cut.R };
		this._dragging = mode;
		this.dispatchEvent(new CustomEvent('cut-select', { detail: { id: cut.id }, bubbles: true, composed: true }));

		const move = (ev) => {
			const p = this._pointAt(ev);
			const dm = p.main - p0.main;
			const dc = p.cross - p0.cross;
			const detail = { id: cut.id, mode };
			if (mode === 'a') detail.a = start.a + dm;
			else if (mode === 'b') detail.b = start.b + dm;
			else if (mode === 'l') detail.inL = start.inL + dc;
			else if (mode === 'r') detail.inR = start.inR - dc;
			else {
				detail.a = start.a + dm;
				detail.b = start.b + dm;
				if (cut.bleed) detail.inL = start.inL + dc;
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
