"""Builds data/positions.js from the Lichess open database (CC0).

  puzzles  a sample of lichess_db_puzzle.csv.zst
  quiet    positions from real Lichess games in which nothing decisive is available

"Quiet" cannot literally mean that no move matters: any position has blunders. It means:
  * neither side is clearly winning (best score within QUIET_MAX)
  * the opponent's last move did not hand anything over (score moved by at most SWING)
  * at least three different moves are about equally good (within SPREAD of the best)
  * the engine's main line wins no material beyond a pawn
The candidates come from games that Lichess already analysed; Stockfish then checks each one.

So that the two kinds cannot be told apart by looks alone, quiet positions are picked to match
the puzzles on game phase, material balance, whether the opponent just captured, and
whether a check is available.

Usage: python scripts/build_data.py --puzzles 3000 --quiet 3000
"""
import argparse, collections, concurrent.futures as cf, csv, io, json, os, random, shutil, sys, threading, time
import urllib.request
from pathlib import Path

import chess, chess.engine, chess.pgn, zstandard

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
PUZZLE_URL = "https://database.lichess.org/lichess_db_puzzle.csv.zst"
GAMES_URL = "https://database.lichess.org/standard/lichess_db_standard_rated_{}.pgn.zst"

QUIET_MAX = 200   # centipawns
SWING = 60
SPREAD = 50
# Share of puzzles where the solver is behind in material. It is nearly half in the database but
# rare in quiet positions, so left alone it would give puzzles away.
BEHIND = 0.2
VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9}


class Remote(io.RawIOBase):
    """A remote file read in order, reconnecting where it left off if the connection drops."""

    def __init__(self, url):
        self.url, self.pos, self.size, self.response = url, 0, None, None

    def readable(self):
        return True

    def readinto(self, buf):
        for attempt in range(6):
            if self.size is not None and self.pos >= self.size:
                return 0
            try:
                if self.response is None:
                    self.response = urllib.request.urlopen(urllib.request.Request(self.url, headers={
                        "User-Agent": "chess-puzzles-builder", "Range": f"bytes={self.pos}-"}), timeout=60)
                    if self.response.status != 206:
                        raise RuntimeError("server does not support resuming")
                    self.size = int(self.response.headers["Content-Range"].rsplit("/", 1)[1])
                n = self.response.readinto(buf)
                if n:
                    self.pos += n
                    return n
            except OSError as e:
                if getattr(e, "code", None) in (403, 404):
                    raise
            self.response = None
            time.sleep(2 ** attempt)
        raise OSError(f"gave up reading {self.url} at byte {self.pos}")


def lines(url):
    """Streams a .zst text file line by line, without downloading more than is read."""
    # The games files are made of many zstd frames; without this flag reading stops after the first.
    reader = zstandard.ZstdDecompressor().stream_reader(Remote(url), read_across_frames=True)
    yield from io.TextIOWrapper(reader, encoding="utf-8")


def material(board, color):
    return sum(v * (len(board.pieces(p, color)) - len(board.pieces(p, not color))) for p, v in VALUES.items())


def traits(before, move):
    """What a player could use to guess the kind without reading the position."""
    b = before.copy(stack=False)
    capture = b.is_capture(move)
    b.push(move)
    pieces = chess.popcount(b.occupied)
    phase = 0 if pieces >= 26 else 1 if pieces >= 18 else 2 if pieces >= 11 else 3
    diff = material(b, b.turn)
    balance = -1 if diff <= -2 else 1 if diff >= 2 else 0
    return phase, balance, capture, any(b.gives_check(m) for m in b.legal_moves)


def load_puzzles(count, rng):
    """Takes an equal number from each 200-point rating band, well-tested puzzles only.

    The file is sorted by puzzle id and ids are random, so its beginning is a fair sample:
    stop reading once every band has several times what it needs."""
    lows = range(600, 2600, 200)
    per_band = -(-count // len(lows))
    want = {True: round(per_band * BEHIND), False: per_band - round(per_band * BEHIND)}
    bands = {(low, behind): [] for low in lows for behind in want}
    full = lambda key: len(bands[key]) >= want[key[1]] * 3
    for r in csv.DictReader(lines(PUZZLE_URL)):
        rating = int(r["Rating"])
        low = rating // 200 * 200
        if low not in lows or (full((low, True)) and full((low, False))):
            continue
        if int(r["Popularity"]) < 85 or int(r["NbPlays"]) < 500 or int(r["RatingDeviation"]) > 100:
            continue
        balance = traits(chess.Board(r["FEN"]), chess.Move.from_uci(r["Moves"].split()[0]))[1]
        key = low, balance < 0
        if full(key):
            continue
        bands[key].append([r["PuzzleId"], r["FEN"], r["Moves"], rating, r["Themes"]])
        if all(map(full, bands)):
            break
    out = [p for (_, behind), band in bands.items() for p in rng.sample(band, min(len(band), want[behind]))]
    rng.shuffle(out)
    return out[:count]


def cp(node):
    s = node.eval()
    return None if s is None or s.is_mate() else s.white().score()


def candidates(month, rng):
    """Yields (id, board before the last move, last move, white score before that move)."""
    block, headers = [], {}
    for line in lines(GAMES_URL.format(month)):
        if line.startswith("["):
            key, _, value = line[1:-2].partition(" ")
            headers[key] = value.strip('"')
            block.append(line)
            continue
        if not line.startswith("1."):
            continue
        text, h = "".join(block) + "\n" + line, headers
        block, headers = [], {}
        if "%eval" not in line or "Bullet" in h.get("Event", "") or "FEN" in h:
            continue
        if min(int(h.get(k, "0")) if h.get(k, "0").isdigit() else 0 for k in ("WhiteElo", "BlackElo")) < 1400:
            continue
        nodes = list(chess.pgn.read_game(io.StringIO(text)).mainline())
        ok = []
        for i in range(12, len(nodes)):
            a, b = cp(nodes[i - 1]), cp(nodes[i])
            if a is not None and b is not None and max(abs(a), abs(b)) <= QUIET_MAX and abs(a - b) <= SWING:
                ok.append(i)
        rng.shuffle(ok)
        # Offer a few per game; the caller uses at most one.
        yield h["Site"].rsplit("/", 1)[-1], [(nodes[i].parent.board(), nodes[i].move, cp(nodes[i - 1])) for i in ok[:12]]


def wins_material(board, pv):
    """True if the main line leaves the side to move more than a pawn up on where it started.
    Counted only after the opponent's replies, so trades in progress do not count."""
    b, me, start, gains = board.copy(stack=False), board.turn, material(board, board.turn), []
    for i, move in enumerate(pv[:10]):
        b.push(move)
        if i % 2:
            gains.append(material(b, me) - start)
    return any(g > 1 for g in gains[-2:])


def check(engine, before, move, score_before, nodes):
    """Returns the top moves as [san, uci, centipawns for the side to move], or None if not quiet."""
    b = before.copy(stack=False)
    b.push(move)
    # A quick look rejects the obvious failures, with loose limits, before the full search.
    quick = engine.analyse(b, chess.engine.Limit(nodes=nodes // 10), multipv=3)
    if len(quick) < 3 or quick[0]["score"].relative.score(mate_score=10000) - quick[2]["score"].relative.score(mate_score=10000) > SPREAD * 2:
        return None
    info = engine.analyse(b, chess.engine.Limit(nodes=nodes), multipv=4)
    if len(info) < 4 or any(i["score"].is_mate() for i in info[:3]):
        return None
    scores = [i["score"].relative.score() for i in info[:3]]
    was = score_before if b.turn == chess.WHITE else -score_before
    if abs(scores[0]) > QUIET_MAX or scores[0] - scores[2] > SPREAD or abs(scores[0] - was) > SWING:
        return None
    if wins_material(b, info[0]["pv"]):
        return None
    return [[b.san(i["pv"][0]), i["pv"][0].uci(), s] for i, s in zip(info, scores)]


def load_quiet(count, puzzles, month, engine_path, nodes, workers, max_minutes, rng, save):
    target = collections.Counter()
    for _, fen, moves, *_ in puzzles:
        target[traits(chess.Board(fen), chess.Move.from_uci(moves.split()[0]))] += 1
    quota = {k: round(v * count / len(puzzles)) for k, v in target.items()}
    have, pending, out = collections.Counter(), collections.Counter(), []
    local, engines, lock = threading.local(), [], threading.Lock()

    def run(job):
        if not hasattr(local, "engine"):
            local.engine = chess.engine.SimpleEngine.popen_uci(engine_path)
            local.engine.configure({"Threads": 1, "Hash": 128})
            with lock:
                engines.append(local.engine)
        return check(local.engine, *job[1:4], nodes)

    games, start, checked, offered = candidates(month, rng), time.time(), 0, 0
    futures = {}
    with cf.ThreadPoolExecutor(workers) as pool:
        while True:
            # The last few rare positions would take longer than all the others, so 98% will do.
            open_ = len(out) < 0.98 * sum(quota.values())
            while open_ and time.time() - start < max_minutes * 60 and len(futures) < workers * 3:
                game = next(games, None)
                if game is None:
                    open_ = False
                    break
                offered += 1
                best = None
                for before, move, score in game[1]:
                    t = traits(before, move)
                    # Allow for rejects, and prefer the trait group that is furthest behind.
                    need = quota.get(t, 0) - have[t] - pending[t] // 2
                    if need > 0 and (best is None or need / quota[t] > best[0]):
                        best = need / quota[t], before, move, score, t
                if best:
                    _, before, move, score, t = best
                    pending[t] += 1
                    futures[pool.submit(run, (game[0], before, move, score))] = game[0], before, move, t
            if not futures:
                break
            done, _ = cf.wait(futures, return_when=cf.FIRST_COMPLETED)
            for f in done:
                gid, before, move, t = futures.pop(f)
                pending[t] -= 1
                checked += 1
                top = f.result()
                if top and have[t] < quota[t]:
                    have[t] += 1
                    out.append([f"g-{gid}", before.fen(), move.uci(), top])
                if checked % 200 == 0:
                    print(f"  {len(out)}/{sum(quota.values())} kept, {checked} checked, {offered} games, {time.time()-start:.0f}s", flush=True)
                    save(out)
    for e in engines:
        e.quit()
    short = {k: (have[k], q) for k, q in quota.items() if have[k] < q}
    if short:
        print("Groups not filled (phase, balance, capture, check) -> (have, wanted):", short)
    return out


def write(puzzles, quiet):
    rows = lambda items: "[\n" + ",\n".join(json.dumps(i, separators=(",", ":")) for i in items) + "\n]"
    tmp = CACHE / "positions.js"
    tmp.write_text(f"window.POSITIONS={{puzzles:{rows(puzzles)},quiet:{rows(quiet)}}};\n")
    tmp.replace(ROOT / "data" / "positions.js")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--puzzles", type=int, default=3000)
    ap.add_argument("--quiet", type=int, default=3000)
    ap.add_argument("--month", default="2020-06", help="Lichess games month to draw quiet positions from")
    ap.add_argument("--stockfish", default=shutil.which("stockfish") or "/usr/games/stockfish")
    ap.add_argument("--nodes", type=int, default=800_000, help="engine nodes per quiet candidate")
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    ap.add_argument("--max-minutes", type=float, default=90)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    if not Path(a.stockfish).exists():
        sys.exit("Stockfish not found. Install it or pass --stockfish PATH.")
    rng = random.Random(a.seed)
    CACHE.mkdir(exist_ok=True)
    cached = CACHE / f"puzzles-{a.puzzles}-{a.seed}.json"
    if cached.exists():
        puzzles = json.loads(cached.read_text())
    else:
        print("Reading the Lichess puzzle database...", flush=True)
        puzzles = load_puzzles(a.puzzles, rng)
        cached.write_text(json.dumps(puzzles))
    print(f"{len(puzzles)} puzzles. Finding quiet positions...", flush=True)
    quiet = load_quiet(a.quiet, puzzles, a.month, a.stockfish, a.nodes, a.workers, a.max_minutes, rng, lambda quiet: write(puzzles, quiet))
    rng.shuffle(quiet)
    write(puzzles, quiet)
    print(f"Wrote {len(puzzles)} puzzles and {len(quiet)} quiet positions")


if __name__ == "__main__":
    main()
