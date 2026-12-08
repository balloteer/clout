begin;

-- Older demo databases recorded the base migration before these recovery
-- indexes were added to its reviewed file. Repair that exact, additive drift.
create index if not exists transaction_intents_prediction_recovery_idx
  on private.transaction_intents (post_id, ((data #>> '{envelope,marketId}')), id)
  where data->>'kind' = 'prediction-stake';
create index if not exists transaction_intents_prediction_trade_wait_idx
  on private.transaction_intents (post_id, created_at)
  where data->>'kind' = 'trade'
    and state in ('prepared', 'pending', 'confirmed');

-- Preserve completed market history while allowing a post to open a successor
-- market. API reads use this index to select the newest market for each post.
alter table private.prediction_markets
  drop constraint prediction_markets_post_id_key;
create index prediction_markets_post_latest_idx
  on private.prediction_markets (post_id, prediction_closes_at desc, created_at desc);

-- One Seeker identity may call each market once. A successor market on the same
-- post is a distinct prediction and must not be blocked by the legacy post key.
drop index private.transaction_intents_one_prediction_per_identity_idx;
create unique index transaction_intents_one_prediction_per_identity_idx
  on private.transaction_intents (
    ((data #>> '{envelope,marketId}')),
    ((data #>> '{envelope,sgtMint}'))
  )
  where data->>'kind' = 'prediction-stake'
    and state in ('prepared', 'pending', 'confirmed')
    and data #>> '{envelope,marketId}' is not null
    and data #>> '{envelope,sgtMint}' is not null;

commit;
