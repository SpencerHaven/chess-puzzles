import { Chessground } from '@lichess-org/chessground';
import { Session, pickNext } from './session.js';

const { puzzles, quiet } = window.POSITIONS;
const $ = (id) => document.getElementById(id);
const STORE = 'chess-puzzles-v1';
const LEVELS = { all: [0, Infinity], easy: [0, 1200], medium: [1200, 1600], hard: [1600, 2000], expert: [2000, Infinity] };
const colorName = (c) => (c === 'w' ? 'white' : 'black');

const blank = () => ({ seen: [], level: 'all', streak: 0, best: 0, puzzle: [0, 0], quiet: [0, 0] }); // [right, total]
let store = blank();
try {
  store = { ...store, ...JSON.parse(localStorage.getItem(STORE) || '{}') };
} catch {
  // Unreadable or blocked storage: start fresh.
}
const seen = new Set(store.seen);
function save() {
  store.seen = [...seen];
  try {
    localStorage.setItem(STORE, JSON.stringify(store));
  } catch {
    // Progress will not survive a reload, but play still works.
  }
}

let session;
let recorded;
let turnId = 0; // cancels pending timers when a new position is loaded

const ground = Chessground($('board'), {
  movable: { free: false, rookCastle: false, events: { after: onMove } },
  premovable: { enabled: false },
  drawable: { enabled: true },
  animation: { duration: 250 },
});

function sync(playable, shapes = []) {
  const { chess } = session;
  const last = chess.history({ verbose: true }).at(-1);
  const dests = new Map();
  if (playable) {
    for (const m of chess.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
  }
  ground.set({
    fen: chess.fen(),
    turnColor: colorName(chess.turn()),
    check: chess.inCheck(),
    lastMove: last && [last.from, last.to],
    movable: { color: playable ? colorName(session.color) : undefined, dests },
  });
  ground.setAutoShapes(shapes);
}

function later(ms, fn) {
  const id = turnId;
  setTimeout(() => id === turnId && fn(), ms);
}

function status(tone, title, detail = '') {
  $('status').className = tone;
  $('status-title').textContent = title;
  $('status-detail').textContent = detail;
}

function buttons() {
  $('not-puzzle').disabled = session.done || session.knownPuzzle;
  $('show').hidden = session.done || session.firstTry !== false;
  $('next').hidden = !session.done;
}

function record() {
  if (recorded || session.firstTry === null) return;
  recorded = true;
  const tally = store[session.position.kind];
  tally[1]++;
  if (session.firstTry) {
    tally[0]++;
    store.streak++;
    store.best = Math.max(store.best, store.streak);
  } else store.streak = 0;
  seen.add(session.position.id);
  save();
}

function stats() {
  const pct = ([right, total]) => (total ? `${Math.round((100 * right) / total)}%` : '–');
  const all = [store.puzzle[0] + store.quiet[0], store.puzzle[1] + store.quiet[1]];
  $('s-all').textContent = pct(all);
  $('s-count').textContent = all[1];
  $('s-streak').textContent = `${store.streak} (best ${store.best})`;
  $('s-puzzle').textContent = pct(store.puzzle);
  $('s-quiet').textContent = pct(store.quiet);
}

function refresh() {
  // The stats split by type would give the answer away, so only redraw them at the end.
  record();
  if (session.done) stats();
  buttons();
}

function next() {
  turnId++;
  const [min, max] = LEVELS[store.level];
  const position = pickNext(puzzles, quiet, { seen, min, max });
  session = new Session(position);
  recorded = false;
  $('result').hidden = true;
  $('promotion').hidden = true;
  const side = colorName(session.color);
  // Show the position before the opponent's last move, then play that move.
  ground.set({
    fen: position.fen, orientation: side, lastMove: undefined, check: false,
    movable: { color: undefined, dests: new Map() },
  });
  ground.setAutoShapes([]);
  status('', `${side[0].toUpperCase()}${side.slice(1)} to move`, 'Play the best move, or say it is not a puzzle.');
  buttons();
  $('not-puzzle').disabled = true;
  later(500, () => {
    sync(true);
    buttons();
  });
}

async function onMove(from, to) {
  const choices = session.chess.moves({ verbose: true }).filter((m) => m.from === from && m.to === to);
  let promotion;
  if (choices.length > 1) {
    const id = turnId;
    promotion = await askPromotion();
    if (id !== turnId) return;
    if (!promotion) return sync(true);
  }
  const result = session.tryMove({ from, to, promotion });
  if (result === 'wrong') {
    // Same words for both kinds: a wrong move must not reveal whether this is a puzzle.
    status('bad', 'Incorrect', session.knownPuzzle
      ? 'It is a puzzle, but that is not the move. Try again.'
      : 'Try another move, or say it is not a puzzle.');
    later(400, () => sync(true));
  } else if (result === 'continue') {
    sync(false);
    status('good', 'Correct', 'Keep going.');
    later(450, () => {
      session.playNext();
      sync(true);
    });
  } else {
    sync(false);
    finish();
  }
  refresh();
}

function askPromotion() {
  const box = $('promotion');
  box.hidden = false;
  for (const p of box.querySelectorAll('piece')) p.className = `${p.className.split(' ')[0]} ${colorName(session.color)}`;
  return new Promise((resolve) => {
    box.onclick = (e) => {
      box.hidden = true;
      resolve(e.target.closest('button')?.dataset.piece);
    };
  });
}

function finish(revealed = false) {
  const { position } = session;
  if (revealed) status('', session.isPuzzle ? 'Solution shown' : 'This is not a puzzle');
  else if (session.isPuzzle) status('good', 'Puzzle solved', session.firstTry ? 'Right first time.' : 'Solved, but counted as a miss.');
  else status('good', 'Correct, this is not a puzzle', session.firstTry ? 'Right first time.' : 'Counted as a miss.');

  if (session.isPuzzle) {
    const themes = position.themes.map((t) => t.replace(/([A-Z]|\d+)/g, ' $1').toLowerCase()).join(', ');
    $('result-text').textContent = `Rated ${position.rating}. Themes: ${themes}.`;
    $('link').href = `https://lichess.org/training/${position.id}`;
    $('link').textContent = 'Open this puzzle on Lichess';
  } else {
    // Scores are stored from the side to move; show them from White's side as chess sites do.
    const sign = session.color === 'w' ? 1 : -1;
    const lines = position.lines.map(([san, , cp]) => {
      const v = (sign * cp) / 100;
      return `${san} (${v > 0 ? '+' : ''}${v.toFixed(1)})`;
    });
    $('result-text').textContent = `Several moves are about equally good: ${lines.join(', ')}. None of them changes who is winning.`;
    $('link').href = `https://lichess.org/analysis/${session.chess.fen().replaceAll(' ', '_')}?color=${colorName(session.color)}`;
    $('link').textContent = 'Analyse this position on Lichess';
    sync(false, position.lines.map(([, uci]) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'blue' })));
  }
  $('result').hidden = false;
}

$('not-puzzle').onclick = () => {
  turnId++; // drop any pending board reset or promotion choice
  $('promotion').hidden = true;
  const result = session.claimNotPuzzle();
  sync(!session.done);
  if (result === 'solved') finish();
  else status('bad', 'Incorrect, this is a puzzle', 'Now find the best move.');
  refresh();
};

$('show').onclick = () => {
  turnId++; // drop any pending board reset
  $('promotion').hidden = true;
  session.giveUp();
  $('show').hidden = true;
  $('not-puzzle').disabled = true;
  if (!session.isPuzzle) {
    finish(true);
    return refresh();
  }
  sync(false);
  const step = () => {
    session.playNext();
    sync(false);
    if (session.done) {
      finish(true);
      refresh();
    } else later(900, step);
  };
  later(400, step);
};

$('next').onclick = next;
$('level').value = store.level;
$('level').onchange = (e) => {
  store.level = e.target.value;
  save();
  // Swapping an unanswered position would be a free skip, so apply it from the next one.
  if (session.done) next();
};
$('reset').onclick = () => {
  if (!confirm('Clear all your results?')) return;
  store = { ...blank(), level: store.level };
  seen.clear();
  save();
  stats();
};
document.addEventListener('keydown', (e) => {
  if (e.target.closest('button, select, a')) return;
  if (e.key === 'n' && !$('not-puzzle').disabled) $('not-puzzle').click();
  if ((e.key === 'Enter' || e.key === ' ') && session.done) {
    e.preventDefault();
    next();
  }
});

stats();
next();
