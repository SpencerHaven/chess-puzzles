import test from 'node:test';
import assert from 'node:assert/strict';
import { Session, parseUci, pickNext, unpack } from '../src/session.js';

// Scholar's mate, split so there are two moves for the solver.
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const puzzle = () => new Session(unpack('puzzle', ['p1', 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR b KQkq - 0 1', 'a7a6 d1h5 g8f6 h5f7', 900, 'mateIn2 short']));
const quiet = () => new Session(unpack('quiet', ['q1', START, 'e2e4', [['e5', 'e7e5', -20], ['c5', 'c7c5', -25]]]));
const play = (s, uci) => s.tryMove(parseUci(uci));

test('solving a puzzle first time', () => {
  const s = puzzle();
  assert.equal(play(s, 'd1h5'), 'continue');
  assert.equal(s.firstTry, null);
  assert.throws(() => s.claimNotPuzzle());
  s.playNext();
  assert.equal(play(s, 'h5f7'), 'solved');
  assert.equal(s.firstTry, true);
});

test('a wrong move is undone, counted, and can be retried', () => {
  const s = puzzle();
  const fen = s.chess.fen();
  assert.equal(play(s, 'd2d3'), 'wrong');
  assert.equal(s.chess.fen(), fen);
  assert.equal(s.knownPuzzle, false);
  play(s, 'd1h5');
  s.playNext();
  assert.equal(play(s, 'h5f7'), 'solved');
  assert.equal(s.firstTry, false);
});

test('any checkmate is accepted', () => {
  // Two mates: Ra8 and Rb8. The listed one is Ra8.
  const s = new Session(unpack('puzzle', ['p2', '6k1/5ppp/8/8/8/8/1R6/R5K1 b - - 0 1', 'h7h6 a1a8', 600, 'mateIn1']));
  s.chess.load('6k1/5ppp/8/8/8/8/1R6/R5K1 w - - 0 1');
  assert.equal(play(s, 'b2b8'), 'solved');
});

test('"not a puzzle" on a puzzle is wrong, then the puzzle can be solved', () => {
  const s = puzzle();
  assert.equal(s.claimNotPuzzle(), 'wrong');
  assert.equal(s.done, false);
  assert.throws(() => s.claimNotPuzzle());
  assert.equal(play(s, 'd1h5'), 'continue');
});

test('"not a puzzle" on a quiet position is right', () => {
  const s = quiet();
  assert.equal(s.claimNotPuzzle(), 'solved');
  assert.equal(s.firstTry, true);
});

test('any move on a quiet position is wrong, even the best one', () => {
  const s = quiet();
  assert.equal(play(s, 'e7e5'), 'wrong');
  assert.equal(s.claimNotPuzzle(), 'solved');
  assert.equal(s.firstTry, false);
});

test('giving up counts as wrong', () => {
  const s = puzzle();
  s.giveUp();
  while (!s.done) s.playNext();
  assert.equal(s.firstTry, false);
});

test('the line can be stepped through from the starting position', () => {
  const s = puzzle();
  const start = s.chess.fen();
  s.giveUp();
  while (!s.done) s.playNext();
  const line = s.line();
  assert.equal(line[0].fen, start);
  assert.deepEqual(line.slice(1).map((m) => m.label), ['2. Qh5', 'Nf6', '3. Qxf7#']);
  assert.deepEqual(line.map((m) => m.check), [false, false, false, true]);
  assert.equal(line.at(-1).fen, s.chess.fen());
  assert.equal(line.at(-1).turn, 'b');
});

test('a line that starts with Black shows the move number', () => {
  const s = new Session(unpack('puzzle', ['p3', START, 'e2e4 e7e5 g1f3 b8c6', 900, 'short']));
  while (!s.done) s.playNext();
  assert.deepEqual(s.line().slice(1).map((m) => m.label), ['1… e5', '2. Nf3', 'Nc6']);
});

test('about half are puzzles, the rating filter holds, and nothing repeats early', () => {
  const puzzles = Array.from({ length: 2000 }, (_, i) => [`p${i}`, START, 'e2e4 e7e5', 800 + i, '']);
  const quietRows = Array.from({ length: 2000 }, (_, i) => [`q${i}`, START, 'e2e4', []]);
  const seen = new Set();
  let n = 0;
  for (let i = 0; i < 1000; i++) {
    const p = pickNext(puzzles, quietRows, { seen, min: 1200, max: 2400 });
    assert.ok(!seen.has(p.id));
    seen.add(p.id);
    if (p.kind === 'puzzle') {
      n++;
      assert.ok(p.rating >= 1200 && p.rating < 2400);
    }
  }
  assert.ok(n > 420 && n < 580, `${n} puzzles of 1000`);
});
