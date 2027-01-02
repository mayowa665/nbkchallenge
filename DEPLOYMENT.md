# Deployment and admin

This uses the existing services: **Supabase** (the data), **GitHub** (the page, the sync job and the
morning cup job), **football-data.org** (Premier League fixtures and live scores) and **BBC Sport's
scores feed** (cup ties and live cup scores, no key needed).

## Switching over from the World Cup game (one-off)
1. **Supabase → SQL Editor → New query**: paste all of `supabase/schema.sql` and press **Run**.
   If the project shows as paused, press **Resume project** first and wait for it to come back.
   This adds the new tables and functions, seeds the four players, removes the old
   `submit_prediction` and `my_predictions` functions, and leaves the World Cup `predictions`
   table untouched. It's safe to run again.
2. Check the three repository secrets still exist (**Settings → Secrets and variables → Actions**):
   `FOOTBALL_DATA_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (the secret/service_role key,
   never the publishable one).
3. Push to `main`. **Deploy page** runs the tests and publishes the site. **Settings → Pages →
   Source** must be **GitHub Actions**.
4. **Actions → Sync fixtures and results → Run workflow**:
   - Tick *dry run* first to see the gameweeks and deadlines it plans.
   - Then run it for real. After that it runs every 15 minutes by itself (every 5 while a game is on).
5. Everyone opens the page, picks their name and sets a PIN.

## What happens automatically
- Every 15 minutes (every 5 while a game is on) the sync fetches the Premier League season, adds `data/manual_fixtures.json`,
  works out the gameweeks and deadlines, and writes fixtures, live scores and results to Supabase.
- Every morning (about 06:12 UTC) **Find cup ties** looks for FA Cup and Carabao Cup games involving
  the four clubs and commits any new ties, changed kick-offs and final 90-minute scores to
  `data/manual_fixtures.json`.
- While a cup game is on, the sync fetches its score too. If BBC's feed is down, the sync
  carries on without it and keeps the last score.
- While a game is on, each sync run stays up for up to 20 minutes, so on GitHub it shows as running, often
  with the next one waiting behind it. That's normal, and a run you start yourself waits its turn too.
- football-data.org's free plan delays its live scores a little.
- The page reloads the data every minute, so the table moves after every finished game.
- If the repository has had no commits for 45 days, the sync makes an empty commit. Without it,
  GitHub would stop running the schedule after 60 days.

## Public predictions and notification removal (one-off update)
1. Re-run `supabase/schema.sql` in the SQL Editor. It makes confirmed and fun scores
   public immediately, keeps draft scores private, and deletes the old notification
   subscriptions and send log. It does not delete picks or PINs.
2. Delete the unused `VAPID_PRIVATE_KEY` repository secret under
   **Settings → Secrets and variables → Actions**. If the private key is still saved
   locally, delete that copy too.

## Last-submitter rule change and "Count all scores" (one-off update)
Re-run `supabase/schema.sql` in the SQL Editor. Missing a gameweek stops counting as going last, and
Sam gets **Count all scores** at the bottom of Predict (it stays hidden until this has been run). It
does not change any picks or PINs.

## Cup ties (FA Cup / Carabao Cup)
These are automatic. To check for new ties straight away, use **Actions → Find cup ties → Run
workflow** (tick *dry run* to see the changes without saving them).

The job **fails on purpose** when a tie needs a person, so GitHub emails you. Everything else it
found is still saved. The warning on the run's page says which tie and why, for example a finished
game the feed still shows in play. It never changes a tie that's already `FINISHED`, so a score
you correct stays corrected. To stop it touching a tie at all, add `"_by_hand": true` to that entry.

To add a tie yourself, edit `data/manual_fixtures.json`. Only add ties involving the four clubs, and
only once the kickoff is confirmed.
1. **Before the tie:** add it with the UTC kickoff, `"status": "SCHEDULED"` and `null` scores. Use
   an unused `id` of 9000000 or more. Put the club codes in `home_tla`/`away_tla` (ARS, MUN, TOT,
   BRE), or `null` for clubs you don't know. The morning job recognises it and won't add it twice.
2. **After the tie:** set `"status": "FINISHED"` and enter the **90-minute score**. Extra time and
   penalties are ignored.
3. Commit and push. The next sync picks it up (within 15 minutes, or about 20 while a game is on).

To **correct a Premier League score** the feed got wrong, add an entry with that game's
football-data `id` and just the fields you want to change.

## Admin tasks (SQL Editor)
```sql
-- Someone forgot their PIN: clear it and they set a new one on their next visit
update public.players set pin_hash = null where name = 'Sam';

-- Who has set a PIN
select name, pin_hash is not null as has_pin from public.players order by sort_order;

-- Overrule who counts as "last" in a gameweek (e.g. after a dispute).
-- An empty array means nobody is restricted next week.
update public.gameweeks set last_submitters_override = array['Mayowa'] where key = '2026-27-PL-17';
update public.gameweeks set last_submitters_override = null where key = '2026-27-PL-17';  -- undo
```
Gameweek keys look like `2026-27-PL-15` (Premier League matchweek 15) or `2026-27-CUP-2027-01-09`
(a cup weekend, named by its Saturday).

The sync re-applies the Week 1–2 results in `data/legacy_picks.json` every run, so edit that file
rather than the database if those weeks need changing.

## Troubleshooting
- **Sync fails on "Test gameweek sync"**: a code change broke the mapping. The log names the
  failing test.
- **Sync fails on "Sync to Supabase"**: check the secrets are spelled exactly as above and that
  `schema.sql` has been run.
- **"Find cup ties" fails**: if the log ends with "need checking by hand", see *Cup ties* above. Any
  other error means BBC's feed was down or has changed. Nothing is lost: ties can still be
  entered by hand, and the job tries again the next morning.
- **"No fixtures found … refusing to touch Supabase"**: football-data returned nothing for the
  tracked clubs. Check `data/competition.json` and the API key.
- **A gameweek looks wrong**: run the sync with *dry run* ticked and read the plan it prints.
- **The page says it can't reach the database**: check `config.js` and that `schema.sql` has been run.
- **"Failed to fetch" / the Supabase address doesn't resolve**: the free project has been paused
  after a quiet week. **Supabase Dashboard → the project → Resume project** (possible for up to a
  year). The 15-minute sync keeps it awake once it's running again.
