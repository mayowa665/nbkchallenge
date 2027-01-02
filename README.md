# NBK Challenge: Football Score Predictor

Four players predict the score of every **Premier League, FA Cup and Carabao Cup** game involving
**Man Utd, Arsenal, Brentford and Spurs**. Everyone on the lowest total
is **NBK (Negative Ball Knowledge)**. Everyone above that total gets the same crown. League
positions update after each result. Equal totals share a position.
If everyone is level, including at zero, everyone is NBK.

Form shows the last three completed gameweek totals, oldest first. Arrows compare league
positions before and after the latest finished match.

On Table, **Wacky** switches the podium to an animated race. Season progress sets
how far along the track the cars are, and live points set their relative positions.
**Replay** restarts the animation. **Podium** switches back without changing the standings.

While games are on, and for about an hour after full time, a vidiprinter at the top of Table types out
scores, points won or lost, and who's gone top or bottom. The table beside it is what you'd get if every
game ended as it stands; the league table only counts finished games. Everyone's picks move up underneath it.

The box at the top of every page has the next deadline and a small face per player, ticked once they've
confirmed their picks. If the player remembered on this device hasn't, it reminds them.

Gameweeks starts at the week being played, or the next one. Finished weeks are under **Earlier weeks**.

On Stats, **Versus** replays two players' weeks as a fight. Winning a week by n points lands n hits, so
whoever has more points always wins.

On Predict, **Show predictions** displays confirmed and fun picks as soon as they're submitted,
with a "3 back Ipswich · 1 draw" summary per game. After confirming, the entry form disappears;
your scores are in **Show predictions**. Draft scores stay private. Once a deadline passes,
**Reveal** animates everyone's faces into home / draw / away lanes. It takes over the Table page
at that point, then gives way to live scores, and Predict comes back the day after the last game.

The **2026/27 NBK Challenge** covers kickoffs from **10 December 2026 to 2 May 2027** (UK dates).

## Rules
- **Scoring:** 3 points for the exact score, 1 for the right result (win/draw/loss), 0 otherwise.
  Cup ties are scored on the **90-minute score**, so extra time and penalties don't count.
- **Gameweeks:** these follow the Premier League matchweeks. A weekend with cup ties but no
  Premier League games (e.g. FA Cup 3rd round) is its own gameweek. A midweek cup tie joins the
  gameweek before it. A rearranged PL game counts in the gameweek it's actually played in.
- **Deadline:** **17:00 UK time the day before the gameweek's first game**. Picks saved after that
  don't count, but they're kept as "fun" picks in a separate just-for-fun table. Once a deadline
  has passed it doesn't move. If a game is later moved into that gameweek, its own deadline is
  17:00 the day before it kicks off.
- **The last-submitter rule:** whoever submitted last in a gameweek can't submit **last** or
  **on deadline day** the following gameweek. Anyone who didn't submit is ignored: it's the
  last of those who did. Breaking this rule means that player scores 0 for the week. Look for **Can't go last** on the page. If the deadline is
  under 48 hours after the previous gameweek's last kick-off, the deadline-day ban is dropped
  (they still can't go last). The commissioner (Sam) can switch the rule off for a week with
  **Count all scores** at the bottom of Predict. Late picks still don't count.
- **PIN:** the first time you use the page you set a PIN. Your picks only count once you confirm
  them with your PIN. Without a PIN they're saved as a draft, which never counts. Confirming
  covers every open game in one go, and confirmed (or fun) scores can't be changed.

## How it works
```
BBC Sport scores (FA Cup, Carabao Cup)
        │  GitHub Action every morning: scripts/find_cups.py
        ▼
data/manual_fixtures.json (cups) + football-data.org (PL)
        │  GitHub Action every 15 min (5 during games): scripts/sync.py
        ▼
Supabase: gameweeks, fixtures (live scores), picks, submissions, players (PIN hashes)
        │  get_board / submit_picks / set_pin / my_picks RPCs
        ▼
GitHub Pages (index.html + app.js + logic.js + retro.js): the table, rules, Predict, Gameweeks, Stats
```
- `scripts/gameweeks.py` turns the season's fixtures into gameweeks, deadlines and per-game locks.
- `logic.js` is the rules engine (scoring, table, NBK, the last-submitter rule, stats). The page
  runs it on live data, so the table updates as soon as a result syncs.
- `retro.js` draws the 90s views: the wacky race and the vidiprinter (Table), teletext (Gameweeks), pinball (Reveal),
  the vehicles on the trump cards and the versus fight (Stats). Each player's vehicle is set in `PLAYER_LOOK` in `app.js`.
- The database enforces the deadline: anything saved after it becomes a fun pick. It also turns a
  restricted player's deadline-day picks into fun picks (except on a quick turnaround).
- While a gameweek is in play, the Table tab shows each game's live score against everyone's picks.

Cup ties are found automatically. Every morning a GitHub job looks for FA Cup and Carabao Cup games
involving the four clubs and updates `data/manual_fixtures.json` with new ties, changed kick-offs and
final 90-minute scores. The next sync puts each tie in its gameweek. While a cup game is on, the
sync also fetches its score, so cup scores move live like league ones. You can still add or
correct a tie by hand (see DEPLOYMENT.md).

## Local development
```powershell
pip install -r requirements.txt
python -m unittest discover -s test -p "test_*.py"   # gameweek mapping, sync and cup finder
node --test test/logic.test.js                       # rules engine
python -m http.server 8139
```
- `http://localhost:8139/` runs the page against the live database in `config.js`.
- `python scripts/sync.py --dry-run` fetches the season and prints the gameweek plan without
  writing anything. It needs `FOOTBALL_DATA_API_KEY`.
- `python scripts/find_cups.py --dry-run` prints the cup ties it would add or change. It needs no key.

## Files
- `data/competition.json`: season label, date window, tracked club codes (MUN/ARS/BRE/TOT), scoring.
- `data/manual_fixtures.json`: cup ties (kept up to date by the morning job) and corrections to
  Premier League scores.
- `data/legacy_picks.json`: Week 1–2 picks made before the site went live. They're applied on
  every sync.
- `data/display_names.json`: short team names (Spurs, Man Utd, …).
- `config.js`: the public Supabase URL and publishable key. It's safe to commit because the
  database is locked down.
- `supabase/schema.sql`: tables, security and RPCs. It can be re-run safely.

Setup, admin tasks and troubleshooting are in **DEPLOYMENT.md**.
