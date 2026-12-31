-- ============================================================================
-- NBK Challenge — Supabase schema (v2: per-player PINs, gameweeks, deadlines)
--
-- Paste this whole file into Supabase: SQL Editor -> New query -> Run.
-- It is safe to run more than once. It keeps the World Cup history (old fixtures
-- and the old `predictions` table) but the page only shows the current season.
--
-- Rules enforced here (server-side, so the page can't bypass them):
--   * Each player sets their own PIN once (set_pin). Picks + PIN = confirmed.
--     Picks without a PIN = draft (saved, never counted).
--   * Confirmed picks after a fixture's lock (17:00 UK the day before the
--     gameweek's first match) are stored as "fun" picks (reason 'late').
--   * A player who submitted last in the previous gameweek can't submit on
--     deadline day: those picks are stored as "fun" (reason 'restricted_deadline_day'),
--     unless the deadline is under 48h after the previous gameweek's last kick-off.
--   * Confirmed and fun picks are public immediately. Draft scores are private.
-- "Mustn't be last" is judged after the deadline by the page (logic.js).
--   * The commissioner (Sam) can lift the last-submitter rule for a gameweek (set_count_all).
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Singleton config row. `season` is written by the sync job from
-- data/competition.json; `synced_at` is when results were last pulled.
create table if not exists public.app_config (
  id        int primary key default 1,
  pin_hash  text,
  constraint app_config_singleton check (id = 1)
);
alter table public.app_config alter column pin_hash drop not null;  -- old shared PIN, unused now
alter table public.app_config add column if not exists season    jsonb;
alter table public.app_config add column if not exists synced_at timestamptz;
insert into public.app_config (id) values (1) on conflict (id) do nothing;

create table if not exists public.players (
  name        text primary key,
  pin_hash    text,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now()
);
insert into public.players (name, sort_order) values
  ('Mayowa', 1), ('Harris (NBK)', 2), ('Con', 3), ('Sam', 4)
on conflict (name) do update set sort_order = excluded.sort_order;

-- Gameweeks are mapped by the sync job (scripts/gameweeks.py). Keys look like
-- '2026-27-PL-15' or '2026-27-CUP-2027-01-09'.
create table if not exists public.gameweeks (
  key                       text primary key,
  season                    text not null,
  label                     text not null,
  kind                      text not null default 'PL',
  pl_matchweek              int,
  first_kickoff_utc         timestamptz not null,
  deadline_utc              timestamptz not null,
  last_submitters_override  text[],
  updated_at                timestamptz not null default now()
);

-- The commissioner's "Count all scores": the last-submitter rule is off for that gameweek.
alter table public.gameweeks add column if not exists count_all boolean not null default false;

-- Fixtures (football-data ids, or >= 9000000 for manual cup ties).
create table if not exists public.fixtures (
  id          int primary key,
  home        text not null,
  away        text not null,
  kickoff_utc timestamptz not null,
  home_score  int,
  away_score  int,
  status      text not null default 'SCHEDULED'
);
alter table public.fixtures add column if not exists season       text;
alter table public.fixtures add column if not exists gameweek_key text references public.gameweeks(key);
alter table public.fixtures add column if not exists competition  text;
alter table public.fixtures add column if not exists group_label  text;
alter table public.fixtures add column if not exists matchday     int;
alter table public.fixtures add column if not exists home_tla     text;
alter table public.fixtures add column if not exists away_tla     text;
alter table public.fixtures add column if not exists lock_utc     timestamptz;
create index if not exists fixtures_season_idx   on public.fixtures (season);
create index if not exists fixtures_gameweek_idx on public.fixtures (gameweek_key);

-- One row per player per fixture per kind. A fixture can have a confirmed pick and
-- a later fun pick (e.g. a change made after the lock).
create table if not exists public.picks (
  player      text not null references public.players(name) on update cascade,
  fixture_id  int  not null references public.fixtures(id) on delete cascade,
  kind        text not null check (kind in ('confirmed', 'fun', 'draft')),
  home_pred   int  not null check (home_pred between 0 and 30),
  away_pred   int  not null check (away_pred between 0 and 30),
  reason      text check (reason in ('late', 'restricted_deadline_day')),
  updated_at  timestamptz not null default now(),
  primary key (player, fixture_id, kind)
);
create index if not exists picks_fixture_idx on public.picks (fixture_id);

-- A player's submission time for a gameweek = their last PIN-confirmed save
-- before the deadline. Drives the "last to submit" rule.
create table if not exists public.submissions (
  player        text not null references public.players(name) on update cascade,
  gameweek_key  text not null references public.gameweeks(key),
  submitted_at  timestamptz,
  confirmed     boolean not null default false,
  primary key (player, gameweek_key)
);

-- Retire Web Push and remove the saved device subscriptions.
drop function if exists public.save_push(text, text, text, text, text);
drop function if exists public.remove_push(text);
drop table if exists public.push_subs;
drop table if exists public.push_log;

-- The old shared-PIN functions are replaced by per-player PINs.
drop function if exists public.submit_prediction(text, text, int, int, int);
drop function if exists public.my_predictions(text, text);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.nbk_current_season()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select season->>'season_label' from public.app_config where id = 1), '');
$$;

-- Who is restricted in a gameweek: the last submitter(s) of the previous gameweek.
-- Mirrors lastSubmittersFor() in logic.js: the override wins; otherwise the latest
-- confirmation time. Anyone who didn't submit is ignored. Nobody is restricted in a
-- gameweek where the commissioner is counting all scores.
create or replace function public.nbk_restricted_players(p_gameweek_key text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cur     public.gameweeks;
  v_prev    public.gameweeks;
  v_latest  timestamptz;
begin
  select * into v_cur from public.gameweeks where key = p_gameweek_key;
  if not found or v_cur.count_all then
    return '{}';
  end if;

  select g.* into v_prev
  from public.gameweeks g
  where g.season = v_cur.season
    and (g.first_kickoff_utc, g.key) < (v_cur.first_kickoff_utc, v_cur.key)
    and exists (select 1 from public.fixtures f where f.gameweek_key = g.key)
  order by g.first_kickoff_utc desc, g.key desc
  limit 1;
  if not found or now() < v_prev.deadline_utc then
    return '{}';
  end if;

  if v_prev.last_submitters_override is not null then
    return v_prev.last_submitters_override;
  end if;

  select max(submitted_at) into v_latest
  from public.submissions
  where gameweek_key = v_prev.key and confirmed;
  if v_latest is null then
    return '{}';
  end if;
  return array(
    select s.player from public.submissions s
    where s.gameweek_key = v_prev.key and s.confirmed and s.submitted_at = v_latest
  );
end;
$$;

-- Quick turnaround: the deadline is under 48h after the previous gameweek's last
-- kick-off, so the deadline-day ban is lifted. Mirrors quickTurnaround in logic.js.
create or replace function public.nbk_quick_turnaround(p_gameweek_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select cur.deadline_utc - (select max(f.kickoff_utc) from public.fixtures f where f.gameweek_key = prev.key) < interval '48 hours'
    from public.gameweeks cur
    join lateral (
      select g.key
      from public.gameweeks g
      where g.season = cur.season
        and (g.first_kickoff_utc, g.key) < (cur.first_kickoff_utc, cur.key)
        and exists (select 1 from public.fixtures f where f.gameweek_key = g.key)
      order by g.first_kickoff_utc desc, g.key desc
      limit 1
    ) prev on true
    where cur.key = p_gameweek_key
  ), false);
$$;

create or replace function public.nbk_check_pin(p_player text, p_pin text)
returns void
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  select pin_hash into v_hash from public.players where name = p_player;
  if not found then
    raise exception 'Unknown player';
  end if;
  if v_hash is null then
    raise exception 'Set your PIN first';
  end if;
  if p_pin is null or crypt(trim(p_pin), v_hash) <> v_hash then
    raise exception 'Wrong PIN';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Public RPCs (called from the page with the publishable key)
-- ---------------------------------------------------------------------------

-- First launch: a player sets their own PIN. Only works while it's unset; the
-- admin resets a forgotten PIN with:  update public.players set pin_hash = null where name = 'Sam';
create or replace function public.set_pin(p_player text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pin text := trim(coalesce(p_pin, ''));
begin
  if not exists (select 1 from public.players where name = p_player) then
    raise exception 'Unknown player';
  end if;
  if length(v_pin) < 4 or length(v_pin) > 12 then
    raise exception 'PIN must be 4-12 characters';
  end if;
  update public.players
     set pin_hash = crypt(v_pin, gen_salt('bf'))
   where name = p_player and pin_hash is null;
  if not found then
    raise exception 'PIN already set';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Save picks. p_pin null/blank = drafts. With a valid PIN each pick is confirmed,
-- unless it's late or the player is restricted and it's deadline day (then "fun").
-- Confirmed/fun scores are final, and confirming must cover every open game in the week.
-- p_picks: [{ "fixture_id": 123, "home": 2, "away": 1 }, ...]
create or replace function public.submit_picks(p_player text, p_pin text, p_picks jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_now        timestamptz := now();
  v_season     text := public.nbk_current_season();
  v_mode       text;
  v_item       jsonb;
  v_fid        int;
  v_home       int;
  v_away       int;
  v_gw_key     text;
  v_kickoff    timestamptz;
  v_lock       timestamptz;
  v_deadline   timestamptz;
  v_reason     text;
  v_confirmed  int := 0;
  v_drafts     int := 0;
  v_skipped    int := 0;
  v_fun        jsonb := '[]'::jsonb;
  v_gws        text[] := '{}';
  v_touched    text[] := '{}';
  v_sub_at     timestamptz;
begin
  if not exists (select 1 from public.players where name = p_player) then
    raise exception 'Unknown player';
  end if;
  if p_pin is null or trim(p_pin) = '' then
    v_mode := 'draft';
  else
    perform public.nbk_check_pin(p_player, p_pin);
    v_mode := 'confirmed';
  end if;

  if p_picks is null or jsonb_typeof(p_picks) <> 'array' or jsonb_array_length(p_picks) = 0 then
    raise exception 'No picks to save';
  end if;
  if jsonb_array_length(p_picks) > 50 then
    raise exception 'Too many picks in one go';
  end if;

  for v_item in select value from jsonb_array_elements(p_picks) loop
    if coalesce(v_item->>'fixture_id', '') !~ '^\d{1,9}$'
       or coalesce(v_item->>'home', '') !~ '^\d{1,2}$'
       or coalesce(v_item->>'away', '') !~ '^\d{1,2}$' then
      raise exception 'Scores must be whole numbers from 0 to 20';
    end if;
    v_fid  := (v_item->>'fixture_id')::int;
    v_home := (v_item->>'home')::int;
    v_away := (v_item->>'away')::int;
    if v_home > 20 or v_away > 20 then
      raise exception 'Scores must be whole numbers from 0 to 20';
    end if;

    select f.gameweek_key, f.kickoff_utc, g.deadline_utc,
           least(coalesce(f.lock_utc, g.deadline_utc, f.kickoff_utc), f.kickoff_utc)
      into v_gw_key, v_kickoff, v_deadline, v_lock
      from public.fixtures f
      left join public.gameweeks g on g.key = f.gameweek_key
     where f.id = v_fid and f.season = v_season;
    if not found then
      raise exception 'Unknown fixture %', v_fid;
    end if;
    if v_gw_key is null then
      raise exception 'That match has no confirmed date yet';
    end if;

    -- Confirmed (or fun) scores are final: never changed, never doubled up.
    if exists (select 1 from public.picks
                where player = p_player and fixture_id = v_fid and kind in ('confirmed', 'fun')) then
      if v_mode = 'draft' then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      raise exception 'Scores are already in for that week and can''t be changed';
    end if;

    if v_mode = 'draft' then
      if v_now >= v_lock then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      insert into public.picks (player, fixture_id, kind, home_pred, away_pred, reason, updated_at)
      values (p_player, v_fid, 'draft', v_home, v_away, null, v_now)
      on conflict (player, fixture_id, kind) do update
        set home_pred = excluded.home_pred, away_pred = excluded.away_pred, updated_at = v_now;
      v_drafts := v_drafts + 1;
      continue;
    end if;

    v_reason := null;
    if v_now >= v_lock then
      v_reason := 'late';
    elsif p_player = any(public.nbk_restricted_players(v_gw_key))
          and (v_now at time zone 'Europe/London')::date = (v_lock at time zone 'Europe/London')::date
          and not public.nbk_quick_turnaround(v_gw_key) then
      v_reason := 'restricted_deadline_day';
    end if;

    if v_reason is null then
      insert into public.picks (player, fixture_id, kind, home_pred, away_pred, reason, updated_at)
      values (p_player, v_fid, 'confirmed', v_home, v_away, null, v_now)
      on conflict (player, fixture_id, kind) do update
        set home_pred = excluded.home_pred, away_pred = excluded.away_pred, updated_at = v_now;
      delete from public.picks where player = p_player and fixture_id = v_fid and kind = 'draft';
      v_confirmed := v_confirmed + 1;
      if v_now < v_deadline and not (v_gw_key = any(v_gws)) then
        v_gws := array_append(v_gws, v_gw_key);
      end if;
    else
      insert into public.picks (player, fixture_id, kind, home_pred, away_pred, reason, updated_at)
      values (p_player, v_fid, 'fun', v_home, v_away, v_reason, v_now)
      on conflict (player, fixture_id, kind) do update
        set home_pred = excluded.home_pred, away_pred = excluded.away_pred,
            reason = excluded.reason, updated_at = v_now;
      v_fun := v_fun || jsonb_build_object('fixture_id', v_fid, 'reason', v_reason);
    end if;
    if not (v_gw_key = any(v_touched)) then
      v_touched := array_append(v_touched, v_gw_key);
    end if;
  end loop;

  -- Confirming is all-or-nothing: every open game in the week must be in after this call.
  if v_mode = 'confirmed' and exists (
    select 1
      from public.fixtures f
      left join public.gameweeks g on g.key = f.gameweek_key
     where f.season = v_season
       and f.gameweek_key = any(v_touched)
       and v_now < least(coalesce(f.lock_utc, g.deadline_utc, f.kickoff_utc), f.kickoff_utc)
       and not exists (select 1 from public.picks p
                        where p.player = p_player and p.fixture_id = f.id and p.kind in ('confirmed', 'fun'))
  ) then
    raise exception 'Enter a score for every game to confirm';
  end if;

  if cardinality(v_gws) > 0 then
    insert into public.submissions (player, gameweek_key, submitted_at, confirmed)
    select p_player, k, v_now, true from unnest(v_gws) as k
    on conflict (player, gameweek_key) do update
      set confirmed = true,
          submitted_at = case when public.submissions.confirmed
                              then public.submissions.submitted_at else excluded.submitted_at end;
    v_sub_at := v_now;
  end if;

  return jsonb_build_object(
    'mode', v_mode,
    'confirmed', v_confirmed,
    'drafts', v_drafts,
    'skipped', v_skipped,
    'fun', v_fun,
    'submitted_at', v_sub_at
  );
end;
$$;

-- A player's own picks (confirmed, draft and fun), PIN-checked.
create or replace function public.my_picks(p_player text, p_pin text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  perform public.nbk_check_pin(p_player, p_pin);
  return jsonb_build_object('picks', coalesce((
    select jsonb_agg(jsonb_build_object(
      'fixture_id', p.fixture_id, 'home_pred', p.home_pred, 'away_pred', p.away_pred,
      'kind', p.kind, 'reason', p.reason, 'updated_at', p.updated_at
    ) order by p.fixture_id, p.kind)
    from public.picks p
    join public.fixtures f on f.id = p.fixture_id
    where p.player = p_player and f.season = public.nbk_current_season()
  ), '[]'::jsonb));
end;
$$;

-- "Count all scores", commissioner only: turns the last-submitter rule off (or back on) for
-- one gameweek. On also counts picks that were stored as "fun" for being submitted on deadline
-- day; they keep their reason, so turning it off puts them back. Late picks never count.
create or replace function public.set_count_all(p_player text, p_pin text, p_gameweek_key text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_on      boolean := coalesce(p_on, false);
  v_players text[];
begin
  if p_player is distinct from 'Sam' then
    raise exception 'Only the commissioner can do that';
  end if;
  perform public.nbk_check_pin(p_player, p_pin);

  update public.gameweeks set count_all = v_on
   where key = p_gameweek_key and season = public.nbk_current_season();
  if not found then
    raise exception 'Unknown gameweek';
  end if;

  if v_on then
    with counted as (
      update public.picks p set kind = 'confirmed'
        from public.fixtures f
       where f.id = p.fixture_id and f.gameweek_key = p_gameweek_key
         and p.kind = 'fun' and p.reason = 'restricted_deadline_day'
         and not exists (select 1 from public.picks c
                          where c.player = p.player and c.fixture_id = p.fixture_id and c.kind = 'confirmed')
      returning p.player, p.updated_at
    )
    insert into public.submissions (player, gameweek_key, submitted_at, confirmed)
    select player, p_gameweek_key, max(updated_at), true from counted group by player
    on conflict (player, gameweek_key) do update
      set submitted_at = excluded.submitted_at, confirmed = true
      where not public.submissions.confirmed;
  else
    with undone as (
      update public.picks p set kind = 'fun'
        from public.fixtures f
       where f.id = p.fixture_id and f.gameweek_key = p_gameweek_key
         and p.kind = 'confirmed' and p.reason = 'restricted_deadline_day'
      returning p.player
    )
    select array_agg(distinct player) into v_players from undone;
    delete from public.submissions s
     where s.gameweek_key = p_gameweek_key and s.player = any(v_players)
       and not exists (select 1 from public.picks p join public.fixtures f on f.id = p.fixture_id
                        where p.player = s.player and f.gameweek_key = p_gameweek_key and p.kind = 'confirmed');
  end if;

  return jsonb_build_object('ok', true, 'count_all', v_on);
end;
$$;

-- Everything the page needs in one call. Draft scores are only returned by my_picks.
create or replace function public.get_board()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with cfg as (
    select season, synced_at from public.app_config where id = 1
  ),
  fx as (
    select f.* from public.fixtures f where f.season = public.nbk_current_season()
  ),
  gw as (
    select g.* from public.gameweeks g where g.season = public.nbk_current_season()
  ),
  draft_gw as (
    select distinct p.player, f.gameweek_key
    from public.picks p
    join fx f on f.id = p.fixture_id
    where p.kind = 'draft' and f.gameweek_key is not null
  ),
  subs as (
    select coalesce(s.player, d.player) as player,
           coalesce(s.gameweek_key, d.gameweek_key) as gameweek_key,
           s.submitted_at,
           coalesce(s.confirmed, false) as confirmed,
           d.player is not null as has_draft
    from (select s.* from public.submissions s join gw on gw.key = s.gameweek_key) s
    full outer join draft_gw d on d.player = s.player and d.gameweek_key = s.gameweek_key
  )
  select jsonb_build_object(
    'server_time', now(),
    'synced_at', (select synced_at from cfg),
    'season', coalesce((select season from cfg), '{}'::jsonb),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', name, 'has_pin', pin_hash is not null, 'sort_order', sort_order
      ) order by sort_order, name)
      from public.players
    ), '[]'::jsonb),
    'gameweeks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', key, 'label', label, 'kind', kind, 'pl_matchweek', pl_matchweek,
        'first_kickoff_utc', first_kickoff_utc, 'deadline_utc', deadline_utc,
        'last_submitters_override', last_submitters_override, 'count_all', count_all
      ) order by first_kickoff_utc, key)
      from gw
    ), '[]'::jsonb),
    'fixtures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'gameweek_key', gameweek_key, 'competition', competition,
        'group_label', group_label, 'home', home, 'away', away,
        'home_tla', home_tla, 'away_tla', away_tla, 'kickoff_utc', kickoff_utc,
        'lock_utc', lock_utc, 'status', status,
        'home_score', home_score, 'away_score', away_score
      ) order by kickoff_utc, id)
      from fx
    ), '[]'::jsonb),
    'submissions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'player', player, 'gameweek_key', gameweek_key, 'submitted_at', submitted_at,
        'confirmed', confirmed, 'has_draft', has_draft
      ))
      from subs
    ), '[]'::jsonb),
    'picks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'player', p.player, 'fixture_id', p.fixture_id, 'home_pred', p.home_pred,
        'away_pred', p.away_pred, 'kind', p.kind, 'reason', p.reason, 'updated_at', p.updated_at
      ))
      from public.picks p
      join fx f on f.id = p.fixture_id
      where p.kind in ('confirmed', 'fun')
    ), '[]'::jsonb)
  );
$$;

-- ---------------------------------------------------------------------------
-- Security. The page (anon/publishable key) can only call the RPCs above; it can't
-- read players (PIN hashes), picks or submissions directly. The sync job uses the
-- service role, which bypasses RLS but still needs table grants.
-- ---------------------------------------------------------------------------
alter table public.app_config  enable row level security;
alter table public.players     enable row level security;
alter table public.gameweeks   enable row level security;
alter table public.fixtures    enable row level security;
alter table public.picks       enable row level security;
alter table public.submissions enable row level security;
alter table public.predictions enable row level security;

revoke all on public.app_config, public.players, public.gameweeks, public.picks, public.submissions
  from anon, authenticated;

drop policy if exists "read fixtures" on public.fixtures;
create policy "read fixtures" on public.fixtures for select using (true);
grant select on public.fixtures to anon;

revoke execute on function public.nbk_check_pin(text, text) from public, anon, authenticated;
grant execute on function public.get_board() to anon, authenticated;
grant execute on function public.set_pin(text, text) to anon, authenticated;
grant execute on function public.submit_picks(text, text, jsonb) to anon, authenticated;
grant execute on function public.my_picks(text, text) to anon, authenticated;
grant execute on function public.set_count_all(text, text, text, boolean) to anon, authenticated;

grant select, insert, update, delete on
  public.app_config, public.players, public.gameweeks, public.fixtures,
  public.picks, public.submissions, public.predictions
  to service_role;

-- ---------------------------------------------------------------------------
-- Admin snippets (run in the SQL editor when needed):
--   Reset a forgotten PIN:   update public.players set pin_hash = null where name = 'Sam';
--   See who's set a PIN:     select name, pin_hash is not null as has_pin from public.players order by sort_order;
-- ---------------------------------------------------------------------------
