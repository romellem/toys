import { css } from 'lit';

// Styles shared by the source and result panes.
export const paneStyles = css`
	:host {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		background: var(--pane-bg);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 40px;
		padding: 0 12px;
		flex: none;
		border-bottom: 1px solid var(--line);
		font-size: 13px;
	}
	.title {
		font-weight: 650;
	}
	.meta {
		color: var(--muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		flex: 1;
		min-width: 0;
	}
	select {
		font: inherit;
		font-size: 12px;
		padding: 3px 6px;
		border-radius: 6px;
		border: 1px solid var(--line);
		background: var(--input-bg);
		color: inherit;
	}
	.scroller {
		flex: 1;
		min-height: 0;
		overflow: auto;
		scrollbar-gutter: stable;
		display: flex;
		padding: 16px;
		box-sizing: border-box;
	}
	.stage {
		position: relative;
		margin: auto;
		flex: none;
	}
`;
