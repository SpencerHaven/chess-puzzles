# Is it a puzzle?

Chess tactics training where you are not told whether there is a tactic. About half the positions
are puzzles; in the rest, nothing decisive is available.

## Play

Download or clone this repository and open `index.html` in a browser. There is nothing to install.
Results are saved in that browser.

For each position, either:

- **make a move** if you think it is a puzzle. If it is right, the puzzle continues.
- **press "This is not a puzzle"** (or `n`) if you think nothing is there.

Only your first answer counts, but you can keep trying. A wrong move gets the same message in both
kinds of position, so it does not give away which kind it is. `Enter` goes to the next position.

## What counts as "not a puzzle"

Every position has moves that lose, so "no move matters" cannot be taken literally. Here it means:

- neither side is clearly winning (within 2 pawns)
- the opponent's last move did not hand you anything
- at least three different moves are about equally good (within half a pawn)
- the best line does not win more than a pawn of material

Each one is checked with Stockfish. They come from real games and are chosen to resemble the puzzles
in game phase, material balance, captures and available checks. The match is not perfect: see the
limits below.

Limits: positions where you must make one obvious recapture are in neither group, so a position where
the opponent has just taken something and you are behind is more likely to be a puzzle.

## Rebuild or get more positions

Needs Python 3, [Stockfish](https://stockfishchess.org/download/) and internet access. Finding quiet
positions takes most of the time.

```bash
pip install -r requirements.txt
python scripts/build_data.py --puzzles 2000 --quiet 1500 --max-minutes 25
```

Use another `--month` and `--seed` for different positions.

## Change the app

The code is in `src/`; `index.html` and `app/` are generated from it. Needs Node 20 or later.

```bash
npm install
```

```bash
npm run build
```

```bash
npm test
```

## Credits

Puzzles and games: [Lichess open database](https://database.lichess.org) (CC0).
Board: [Chessground](https://github.com/lichess-org/chessground) (GPL-3.0-or-later).
Rules: [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause).
The bundled app includes Chessground, so distributing it is subject to the GPL.
