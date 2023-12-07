import { Chess } from 'chess.js';

if (process.argv.length < 3) {
	console.error("Usage: node cli.js '<FEN_string>'");
	process.exit(1);
}

const fenString = process.argv[2];
