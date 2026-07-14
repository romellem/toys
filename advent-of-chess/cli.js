import { Chess } from 'chess.js';

if (process.argv.length < 3) {
	console.error("Usage: node cli.js '<FEN_string>'");
	process.exit(1);
}

const fenString = process.argv[2];

class Position {
	constructor(fen) {
		this.fen = fen;
		this.children = [];
	}
}

const chess = new Chess();
const initialFEN = chess.fen();
const initialPosition = new Position(initialFEN);
const positionCache = new Map();
positionCache.set(initialFEN, initialPosition);

function makePosition(fen) {
	if (positionCache.has(fen)) {
		return positionCache.get(fen);
	}
	const newPosition = new Position(fen);
	positionCache.set(fen, newPosition);
	return newPosition;
}

let q = 0;
function dfs(position, depth, maxDepth) {
	++q;
	if (q % 100003 === 0) console.log(q);

	if (depth === maxDepth) {
		return;
	}

	const moves = chess.moves();
	for (let i = 0; i < moves.length; i++) {
		chess.move(moves[i]);
		const fen = chess.fen();
		const newPosition = makePosition(fen);

		position.children.push(newPosition); // Connect the current position to its child

		dfs(newPosition, depth + 1, maxDepth);
		chess.undo();
	}
}

// Start the DFS from the initial position
dfs(initialPosition, 0, 8);
console.log(q);
