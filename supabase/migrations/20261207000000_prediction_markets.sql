begin;

-- A post token or DBC pool can identify only one Clout post.  Expression indexes
-- preserve the existing JSON document shape while closing cross-post aliasing.
create unique index posts_market_base_mint_unique_idx
  on public.posts ((data #>> '{market,baseMint}'))
  where data #>> '{market,baseMint}' is not null;
create unique index posts_market_dbc_pool_unique_idx
  on public.posts ((data #>> '{market,dbcPool}'))
  where data #>> '{market,dbcPool}' is not null;

-- The SGT mint is the durable identity.  A transfer moves the current wallet
-- binding but does not rewrite any historical action or prediction snapshot.
-- Policy lives in a separate mint-keyed record so clearing or replacing the
-- current wallet binding can never clear a moderation decision.
create table private.seeker_identity_records (
  sgt_mint text primary key,
  first_verified_at timestamptz not null,
  moderation_blocked boolean not null default false,
  data jsonb not null,
  constraint seeker_identity_record_matches check (data->>'sgtMint' = sgt_mint)
);

create table private.seeker_identities (
  sgt_mint text primary key,
  wallet text not null unique,
  verified_at timestamptz not null,
  last_checked_at timestamptz not null,
  data jsonb not null,
  constraint seeker_identity_matches check (
    data->>'sgtMint' = sgt_mint and data->>'wallet' = wallet
  )
);
create index seeker_identities_wallet_idx on private.seeker_identities (wallet);

create table private.seeker_identity_checks (
  id bigint generated always as identity primary key,
  wallet text not null,
  sgt_mint text,
  verified boolean not null,
  checked_at timestamptz not null,
  data jsonb not null
);
create index seeker_identity_checks_wallet_idx
  on private.seeker_identity_checks (wallet, checked_at desc);

-- This audit ledger is append-only.  Its SGT value is the verification snapshot
-- at action time; NULL actions can remain visible socially but never resolve a market.
create table private.social_actions (
  sequence bigint generated always as identity primary key,
  id uuid not null unique,
  post_id text not null references public.posts(id),
  wallet text not null,
  sgt_mint text,
  kind text not null check (kind in ('like', 'unlike', 'comment')),
  source_id text,
  body_length integer,
  policy_version integer not null check (policy_version > 0),
  verification_status text not null check (verification_status in ('verified', 'ineligible', 'unavailable')),
  created_at timestamptz not null,
  data jsonb not null,
  constraint social_action_matches check (
    data->>'id' = id::text and data->>'postId' = post_id and data->>'wallet' = wallet
    and data->>'kind' = kind and data->>'verification' = verification_status
  ),
  constraint social_comment_shape check (
    (kind = 'comment' and source_id is not null and body_length is not null)
    or (kind <> 'comment' and body_length is null)
  )
);
create unique index social_actions_comment_source_unique_idx
  on private.social_actions (source_id) where kind = 'comment';
create index social_actions_resolution_idx
  on private.social_actions (post_id, created_at, sequence);
create index social_actions_sgt_idx
  on private.social_actions (sgt_mint, created_at) where sgt_mint is not null;

create function private.reject_social_action_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'social_actions is append-only';
end;
$$;
create trigger social_actions_append_only
  before update or delete on private.social_actions
  for each row execute function private.reject_social_action_mutation();

create table private.prediction_markets (
  id text primary key,
  post_id text not null unique references public.posts(id),
  onchain_market_id text not null unique check (onchain_market_id ~ '^[0-9]+$'),
  onchain_address text not null unique check (onchain_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  post_hash text not null check (post_hash ~ '^[0-9a-f]{64}$'),
  rules_hash text not null check (rules_hash ~ '^[0-9a-f]{64}$'),
  quote_decimals smallint not null
    constraint prediction_quote_decimals_range check (quote_decimals between 0 and 9),
  creator_sgt_mint text,
  creator_identity_hash text check (creator_identity_hash is null or creator_identity_hash ~ '^[0-9a-f]{64}$'),
  phase text not null check (phase in ('open', 'observing', 'proposed', 'finalized', 'void')),
  prediction_closes_at timestamptz not null,
  observation_ends_at timestamptz not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint prediction_market_identity_matches check (
    data->>'id' = id and data->>'postId' = post_id and data->>'phase' = phase
    and data->>'onchainMarketId' = onchain_market_id
    and data->>'onchainAddress' = onchain_address
    and data->>'postHash' = post_hash and data->>'rulesHash' = rules_hash
    and (data->>'quoteDecimals')::smallint = quote_decimals
    and data->>'creatorSgtMint' is not distinct from creator_sgt_mint
    and data->>'creatorIdentityHash' is not distinct from creator_identity_hash
  ),
  constraint prediction_market_windows check (prediction_closes_at < observation_ends_at)
);
create index prediction_markets_due_idx
  on private.prediction_markets (phase, observation_ends_at);

create table private.prediction_positions (
  market_id text not null references private.prediction_markets(id),
  sgt_mint text not null,
  wallet text not null,
  side text not null check (side in ('yes', 'no')),
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (market_id, sgt_mint),
  constraint prediction_position_matches check (
    data->>'marketId' = market_id and data->>'sgtMint' = sgt_mint
    and data->>'wallet' = wallet and data->>'side' = side
  )
);
create index prediction_positions_wallet_idx
  on private.prediction_positions (wallet, updated_at desc);

create table private.prediction_evidence (
  market_id text primary key references private.prediction_markets(id),
  evidence_hash text not null unique check (evidence_hash ~ '^[0-9a-f]{64}$'),
  canonical_json text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  constraint prediction_evidence_hash_matches check (data->>'evidenceHash' = evidence_hash)
);

create unique index transaction_intents_one_prediction_per_identity_idx
  on private.transaction_intents (post_id, ((data #>> '{envelope,sgtMint}')))
  where data->>'kind' = 'prediction-stake'
    and state in ('prepared', 'pending', 'confirmed')
    and data #>> '{envelope,sgtMint}' is not null;
create index transaction_intents_prediction_recovery_idx
  on private.transaction_intents (
    post_id,
    ((data #>> '{envelope,marketId}')),
    id
  )
  where data->>'kind' = 'prediction-stake';
create index transaction_intents_prediction_trade_wait_idx
  on private.transaction_intents (post_id, created_at)
  where data->>'kind' = 'trade'
    and state in ('prepared', 'pending', 'confirmed');

-- Finalized backing resolution needs an uncapped, time-indexed event source.
alter table private.indexed_events add column observed_at timestamptz;
alter table private.indexed_events add column sgt_mint text;
create index indexed_events_prediction_resolution_idx
  on private.indexed_events (post_id, observed_at, finality, slot)
  where observed_at is not null or finality = 'confirmed';

alter table private.seeker_identity_records enable row level security;
alter table private.seeker_identities enable row level security;
alter table private.seeker_identity_checks enable row level security;
alter table private.social_actions enable row level security;
alter table private.prediction_markets enable row level security;
alter table private.prediction_positions enable row level security;
alter table private.prediction_evidence enable row level security;
revoke all on private.seeker_identity_records, private.seeker_identities, private.seeker_identity_checks,
  private.social_actions, private.prediction_markets, private.prediction_positions,
  private.prediction_evidence from public, anon, authenticated;
revoke all on function private.reject_social_action_mutation() from public, anon, authenticated;

commit;
