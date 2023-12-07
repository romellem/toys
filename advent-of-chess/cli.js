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

// Example usage
const position1 = makePosition('r1bqkb1r/pppppppp/8/8/3Pn3/4P3/PPP2PPP/RNBQKBNR w KQkq - 1 5');
console.log(position1);
