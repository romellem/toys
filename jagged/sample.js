// Generates a fake "long screenshot" so the app can be tried without a file.

export async function makeSampleFile() {
	const W = 960;
	const H = 3000;
	const canvas = document.createElement('canvas');
	canvas.width = W;
	canvas.height = H;
	const g = canvas.getContext('2d');
	const font = 'system-ui, -apple-system, "Segoe UI", sans-serif';

	g.fillStyle = '#f3f4f6';
	g.fillRect(0, 0, W, H);

	// Header
	g.fillStyle = '#4f46e5';
	g.fillRect(0, 0, W, 96);
	g.fillStyle = '#ffffff';
	g.font = `700 34px ${font}`;
	g.fillText('Activity feed', 36, 60);
	g.font = `500 20px ${font}`;
	g.textAlign = 'right';
	g.fillText('Sample screenshot', W - 36, 58);
	g.textAlign = 'left';

	const colors = ['#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899'];
	let y = 128;
	for (let i = 1; y < H - 300; i++) {
		const lines = 1 + (i % 3);
		const h = 104 + lines * 30;
		g.fillStyle = '#ffffff';
		g.beginPath();
		g.roundRect(32, y, W - 64, h, 16);
		g.fill();

		g.fillStyle = colors[i % colors.length];
		g.beginPath();
		g.arc(88, y + 52, 26, 0, Math.PI * 2);
		g.fill();
		g.fillStyle = '#ffffff';
		g.font = `700 20px ${font}`;
		g.textAlign = 'center';
		g.fillText(String(i), 88, y + 59);
		g.textAlign = 'left';

		g.fillStyle = '#111827';
		g.font = `600 24px ${font}`;
		g.fillText(`Post #${i}`, 132, y + 48);
		g.fillStyle = '#6b7280';
		g.font = `400 18px ${font}`;
		g.fillText(`${((i * 7) % 59) + 1} minutes ago`, 132, y + 76);

		g.fillStyle = '#e5e7eb';
		for (let l = 0; l < lines; l++) {
			const lw = (W - 200) * (l === lines - 1 ? 0.55 + ((i * 13) % 30) / 100 : 1);
			g.beginPath();
			g.roundRect(132, y + 100 + l * 30, lw, 14, 7);
			g.fill();
		}
		y += h + 22;
	}

	// Footer
	g.fillStyle = '#111827';
	g.fillRect(0, H - 140, W, 140);
	g.fillStyle = '#ffffff';
	g.font = `700 28px ${font}`;
	g.fillText('You reached the end 🎉', 36, H - 60);

	const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
	return new File([blob], 'sample-feed.png', { type: 'image/png' });
}
