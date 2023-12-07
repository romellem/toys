import { Chess } from 'chess.js';

if (process.argv.length < 3) {
	console.error("Usage: node cli.js '<FEN_string>'");
	process.exit(1);
}

const fenString = process.argv[2];

class Position {
	constructor(fen) {
		this.fen = fen;
	}
}

const positionCache = {};

function makePosition(fen) {
	if (positionCache[fen]) {
		return positionCache[fen];
	}

	const newPosition = new Position(fen);
	positionCache[fen] = newPosition;
	return newPosition;
}

const chess = new Chess();

function dfs(depth, maxDepth) {
	if (depth === maxDepth) {
		// Process the position here, e.g., store it or print it
		// console.log(chess.fen());
		return;
	}

	const moves = chess.moves();
	for (let i = 0; i < moves.length; i++) {
		chess.move(moves[i]);
		dfs(depth + 1, maxDepth);
		chess.undo();
	}
}

// Start the DFS
dfs(0, 8); // Depth 8 since each move consists of a move from each player
