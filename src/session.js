// Rules for one position. No DOM here, so it can be tested with node.
import { Chess } from 'chess.js';

export const parseUci = (uci) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

// Data rows are arrays to keep positions.js small. `fen` is always the position
// BEFORE the opponent's last move, for both kinds, so both are presented alike.
export function unpack(kind, row) {
  if (kind === 'puzzle') {
    const [id, fen, moves, rating, themes] = row;
    const [setup, ...solution] = moves.split(' ');
    return { kind, id, fen, setup, solution, rating, themes: themes.split(' ') };
  }
  const [id, fen, setup, lines] = row;
  return { kind, id, fen, setup, lines };
}

export class Session {
  constructor(position) {
    this.position = position;
    this.chess = new Chess(position.fen);
    this.chess.move(parseUci(position.setup));
    this.color = this.chess.turn();
    this.step = 0; // index into the solution
    this.done = false;
    this.firstTry = null; // set by the first answer; the only thing that is scored
    this.knownPuzzle = false; // true once the player has learned it is a puzzle
  }

  get isPuzzle() {
    return this.position.kind === 'puzzle';
  }

  #score(correct) {
    // A puzzle counts as right only if every move is right the first time.
    if (!correct) this.firstTry = false;
    else if (this.firstTry === null && this.done) this.firstTry = true;
  }

  /** @returns 'solved' | 'continue' | 'wrong' */
  tryMove({ from, to, promotion }) {
    if (this.done) throw new Error('position is finished');
    if (!this.isPuzzle) {
      this.#score(false);
      return 'wrong';
    }
    const expected = parseUci(this.position.solution[this.step]);
    const move = this.chess.move({ from, to, promotion });
    const exact = move.from === expected.from && move.to === expected.to && move.promotion === expected.promotion;
    // Like Lichess, accept any checkmate even if it is not the listed one.
    const mate = this.chess.isCheckmate();
    if (!exact && !mate) {
      this.chess.undo();
      this.#score(false);
      return 'wrong';
    }
    this.knownPuzzle = true;
    this.step++;
    if (mate || this.step >= this.position.solution.length) {
      this.done = true;
      this.#score(true);
      return 'solved';
    }
    return 'continue';
  }

  /** Plays the next move of the solution (the opponent's reply, or a reveal). */
  playNext() {
    const move = this.chess.move(parseUci(this.position.solution[this.step++]));
    if (this.step >= this.position.solution.length) this.done = true;
    return move;
  }

  /**
   * The moves played so far, for stepping back and forth. Entry 0 is the opponent's last move,
   * so it stands for the starting position; the rest are the solution.
   */
  line() {
    return this.chess.history({ verbose: true }).map((m, i) => {
      const number = m.before.split(' ')[5];
      const prefix = m.color === 'w' ? `${number}. ` : i === 1 ? `${number}… ` : '';
      return { from: m.from, to: m.to, fen: m.after, turn: m.color === 'w' ? 'b' : 'w', check: /[+#]$/.test(m.san), label: prefix + m.san };
    });
  }

  /** @returns 'solved' | 'wrong' */
  claimNotPuzzle() {
    if (this.done || this.knownPuzzle) throw new Error('not available');
    if (this.isPuzzle) {
      this.knownPuzzle = true;
      this.#score(false);
      return 'wrong';
    }
    this.done = true;
    this.#score(true);
    return 'solved';
  }

  /** Player asked for the answer: always counts as wrong. */
  giveUp() {
    this.#score(false);
    this.knownPuzzle = this.isPuzzle;
    if (!this.isPuzzle) this.done = true;
  }
}

/** An independent coin flip each time, so the last few positions say nothing about the next. */
export function pickNext(puzzles, quiet, { seen, min = 0, max = Infinity, random = Math.random }) {
  const kind = random() < 0.5 ? 'puzzle' : 'quiet';
  const pool = kind === 'puzzle' ? puzzles.filter((p) => p[3] >= min && p[3] < max) : quiet;
  if (!pool.length) throw new Error(`no ${kind} positions available`);
  let fresh = pool.filter((p) => !seen.has(p[0]));
  if (!fresh.length) {
    pool.forEach((p) => seen.delete(p[0]));
    fresh = pool;
  }
  return unpack(kind, fresh[Math.floor(random() * fresh.length)]);
}
