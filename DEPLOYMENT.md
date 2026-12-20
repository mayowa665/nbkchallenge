# Deployment and admin

This uses the existing services: **Supabase** (the data), **GitHub** (the page and the sync job) and
**football-data.org** (Premier League fixtures and live scores).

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
   - Then run it for real. After that it runs every 15 minutes by itself.
5. Everyone opens the page, picks their name and sets a PIN.

## What happens automatically
- Every 15 minutes the sync fetches the Premier League season, adds `data/manual_fixtures.json`,
  works out the gameweeks and deadlines, and writes fixtures, live scores and results to Supabase.
- The page reloads the data every minute, so the table moves after every finished game.
- If the repository has had no commits for 45 days, the sync makes an empty commit. Without it,
  GitHub would stop running the schedule after 60 days.

## Phone notifications (one-off setup)
The site sends its own notifications, with no WhatsApp access. Each phone opts in on **Predict**:
enter the PIN, then **Turn on notifications**. On iPhone the site must first be added to the
Home Screen (Share → Add to Home Screen) and opened from there (iOS 16.4 or later).

What gets sent (each once, from the 15-minute sync):
- **Deadline reminders** 24 hours and 2 hours before, only to players who haven't confirmed.
- **Restricted warning** at noon the day before deadline day, to the restricted player.
- **Picks are in** to everyone when a gameweek locks, naming who was last.
- **NBK has changed** to everyone after a full-time result moves the NBK spot.

Where the keys live:
- **Public key**: `VAPID_PUBLIC_KEY` in `config.js`. Public by design.
- **Private key**: the `VAPID_PRIVATE_KEY` repository secret. Only the sync job can read it. If it
  ever leaks, the worst case is spam notifications to the registered phones. To fix that, make a
  new pair (`npx web-push generate-vapid-keys`), replace both keys, and everyone turns
  notifications on again.
- **Devices**: the `push_subs` table in Supabase. The page can't read it.

Setup, in this order:
1. Run all of `supabase/schema.sql` again in the SQL Editor (adds `push_subs`, `push_log`,
   `save_push` and `remove_push`).
2. Add the repository secret `VAPID_PRIVATE_KEY` (Settings → Secrets and variables → Actions).
   Until it exists, the sync skips notifications.

```sql
-- Who has notifications on
select player, count(*) as devices from public.push_subs group by player;
```

## Cup ties (FA Cup / Carabao Cup)
Edit `data/manual_fixtures.json`. Only add ties involving the four clubs, and only once the
kickoff is confirmed.
1. **Before the tie:** add it with the UTC kickoff, `"status": "SCHEDULED"` and `null` scores. Use
   an unused `id` of 9000000 or more. Put the club codes in `home_tla`/`away_tla` (ARS, MUN, TOT,
   BRE), or `null` for clubs you don't know.
2. **After the tie:** set `"status": "FINISHED"` and enter the **90-minute score**. Extra time and
   penalties are ignored.
3. Commit and push. The next sync (within 15 minutes) picks it up.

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
- **"No fixtures found … refusing to touch Supabase"**: football-data returned nothing for the
  tracked clubs. Check `data/competition.json` and the API key.
- **A gameweek looks wrong**: run the sync with *dry run* ticked and read the plan it prints.
- **Sync fails on "Send notifications"**: run the latest `schema.sql` (the `push_subs` table is
  missing), or check `VAPID_PRIVATE_KEY` matches the public key in `config.js`.
- **The page says it can't reach the database**: check `config.js` and that `schema.sql` has been run.
- **"Failed to fetch" / the Supabase address doesn't resolve**: the free project has been paused
  after a quiet week. **Supabase Dashboard → the project → Resume project** (possible for up to a
  year). The 15-minute sync keeps it awake once it's running again.
