-- Username moderation (reserved + inappropriate + leetspeak evasion protection)
-- and single-call availability/moderation RPC for live check/X UI.

alter table public.profiles
  drop constraint if exists profiles_handle_check;

alter table public.profiles
  add constraint profiles_handle_check
  check (
    handle ~ '^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$'
    and position('__' in handle) = 0
  );

create or replace function public.normalize_handle_leet(raw text)
returns text
language sql
immutable
set search_path = public
as $$
  select translate(
    lower(coalesce(raw, '')),
    '01345789@$',
    'oieastbgas'
  );
$$;

create or replace function public.is_handle_blocked(candidate text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  h          text := lower(trim(coalesce(candidate, '')));
  no_sep     text;
  leet_raw   text;
  leet_plain text;
  leet_sq2   text;
  leet_sq1   text;
  tok        text;
  tok_leet   text;
  tok_sq1    text;
  stem       text;
  stem_sq1   text;

  -- Reserved platform, route, and impersonation names
  reserved_exact constant text[] := array[
    'admin','administrator','admins','mod','moderator','moderators',
    'staff','support','help','helpdesk','official','system','root','sysadmin',
    'owner','founder','team','security','abuse','trust','safety','verify','verified',
    'temp','amplify','aws','amazon','google','github','twitter','openai','anthropic',
    'studio','profile','profiles','user','users','account','accounts','settings',
    'follows','follower','followers','following','game','games','play','analytics',
    'explore','discover','trending','search','home','feed','notifications','messages',
    'login','logout','signin','signout','signup','register','auth','oauth','callback',
    'api','rest','rpc','health','status','docs','blog','about','terms','privacy',
    'legal','dmca','copyright','report','null','undefined','none','anonymous','guest',
    'deleted','banned','suspended','everyone','here','all','me','you','self','bot'
  ];

  -- Whole-token blocked words (checked per underscore-separated segment & full handle
  -- to avoid false positives like classic, cockpit, grape, document, analytics, titan, fukuoka)
  blocked_tokens constant text[] := array[
    'ass','asses','arse','arses','anal','cock','cocks','cum','cums','dick','dicks',
    'fag','fags','fuk','fck','fack','hoe','hoes','horny','jerk','kkk','kys','milf',
    'nude','nudes','pedo','pedos','piss','porn','prick','pricks','pube','pubes',
    'rape','rapes','scum','sex','sexy','slut','sluts','slvt','spic','spics',
    'tits','tit','titty','titties','turd','twat','twats','wank','wanks','whore',
    'whores','xxx','nsfw','bdsm','cracker','chink','coon','gook','kike','dyke',
    'tranny','faggot','retard','nazi','hitler','isis','jihad','loli','shota',
    'csam','cp','dildo','penis','vagina','boob','boobs','boobie','boobies',
    'ballsack','testicle','scrotum','clit','clitoris','boner','jizz','spunk',
    'skank','douche','bastard','bitch','bitches','fuck','fucks','phuck','fvck',
    'shit','shits','shyt','cunt','cunts','cvnt','pussy','pussies','hooker',
    'escort','stripper','cocaine','heroin','fentanyl'
  ];

  -- Unambiguous severe stems (checked against stripped & leetspeak-normalized forms)
  blocked_stems constant text[] := array[
    'fuck','phuck','fvck','motherf','mofo',
    'shit','shyt','bullsh','dipsh','horsesh',
    'bitch','biatch','btch',
    'cunt','kunt','cvnt',
    'pussy','pussies',
    'asshole','arsehole','dumbass','jackass','fatass','smartass','badass',
    'cocksuck','bigcock','mycock','dickhead','bigdick','suckdick','mydick',
    'whore','slut','slvt','skank','twat','wanker','bollocks','bellend','bastard',
    'nigger','nigga','niglet','sandnigg',
    'faggot','fagget','fagot',
    'retard','spastic','tranny','shemale',
    'chink','gook','kike','wetback','beaner','raghead','towelhead','cameljockey','zipperhead','redskin','darkie',
    'nazi','hitler','swastika','kuklux','holocaust','genocide','terrorist','alqaeda','schoolshoot','massshoot',
    'killurself','killyourself','hangyourself','slityourwrist','suicide',
    'porn','hentai','onlyfans','prostitut','blowjob','handjob','rimjob','footjob',
    'deepthroat','bukkake','orgasm','masturbat','jackoff','jerkoff','cumshot','cumming',
    'ejaculat','erection','fellatio','cunnilingus','sodomy','incest','bestiality',
    'zoophil','pedophil','paedophil','childporn','kiddieporn','childrape','rapist',
    'dildo','vibrator','penis','vagina','clitoris','ballsack','scrotum','titties','titty',
    'cocaine','heroin','methamphet','fentanyl','cybersex','analsex','oralsex','sexting'
  ];
begin
  if h = '' then
    return true;
  end if;

  if h = any(reserved_exact) then
    return true;
  end if;

  no_sep     := replace(h, '_', '');
  leet_raw   := public.normalize_handle_leet(h);
  leet_plain := replace(leet_raw, '_', '');
  -- Collapse 3+ repeated letters to 2 (preserves double letters like gg, ss, tt)
  leet_sq2   := regexp_replace(leet_plain, '([a-z])\1{2,}', '\1\1', 'g');
  -- Collapse 2+ repeated letters to 1 (catches ffuucckk, sshhiitt, etc.)
  leet_sq1   := regexp_replace(leet_plain, '([a-z])\1+', '\1', 'g');

  if no_sep = any(reserved_exact) or leet_plain = any(reserved_exact) then
    return true;
  end if;

  -- Check each underscore-delimited token (and its leetspeak/squeezed forms)
  foreach tok in array string_to_array(h, '_') loop
    if tok = '' then continue; end if;
    tok_leet := public.normalize_handle_leet(tok);
    tok_sq1  := regexp_replace(tok_leet, '([a-z])\1+', '\1', 'g');

    if tok = any(blocked_tokens)
       or tok_leet = any(blocked_tokens)
       or tok_sq1 = any(blocked_tokens)
       or tok = any(array['admin','moderator','official','staff','support','sysadmin']) then
      return true;
    end if;
  end loop;

  -- Check unambiguous severe stems (with targeted Scunthorpe protections)
  foreach stem in array blocked_stems loop
    stem_sq1 := regexp_replace(stem, '([a-z])\1+', '\1', 'g');

    if position(stem in no_sep) > 0
       or position(stem in leet_plain) > 0
       or position(stem in leet_sq2) > 0
       or (
         stem not in ('nigger', 'nigga', 'sandnigg')
         and length(stem_sq1) >= 4
         and position(stem_sq1 in leet_sq1) > 0
       ) then
      if stem = 'rapist' and (position('therapist' in no_sep) > 0 or position('therapist' in leet_plain) > 0) then
        continue;
      end if;
      if stem = 'cunt' and position('scunthorpe' in no_sep) > 0 then
        continue;
      end if;
      if stem = 'shit' and (position('shiitake' in no_sep) > 0 or position('shitake' in no_sep) > 0) then
        continue;
      end if;
      return true;
    end if;
  end loop;

  return false;
end;
$$;

create or replace function public.enforce_profile_handle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.handle := lower(trim(coalesce(new.handle, '')));

  if new.handle !~ '^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$' or position('__' in new.handle) > 0 then
    raise exception 'HANDLE_INVALID' using errcode = '22023';
  end if;

  if public.is_handle_blocked(new.handle) then
    raise exception 'HANDLE_NOT_ALLOWED' using errcode = '22023';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_profiles_enforce_handle on public.profiles;
create trigger trg_profiles_enforce_handle
  before insert or update of handle on public.profiles
  for each row
  execute function public.enforce_profile_handle();

-- Single-round-trip RPC for live check / X indicator in the UI.
-- Returns: 'invalid' | 'blocked' | 'taken' | 'available'
create or replace function public.check_handle(candidate text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  h text := lower(trim(coalesce(candidate, '')));
begin
  if h !~ '^[a-z0-9][a-z0-9_]{1,22}[a-z0-9]$' or position('__' in h) > 0 then
    return 'invalid';
  end if;

  if public.is_handle_blocked(h) then
    return 'blocked';
  end if;

  if exists (select 1 from public.profiles where lower(handle) = h) then
    return 'taken';
  end if;

  return 'available';
end;
$$;

revoke all on function public.normalize_handle_leet(text) from public;
revoke all on function public.is_handle_blocked(text) from public;
revoke all on function public.enforce_profile_handle() from public;
revoke all on function public.check_handle(text) from public;
grant execute on function public.check_handle(text) to anon, authenticated;
