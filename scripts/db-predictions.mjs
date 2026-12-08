import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  PROJECT_REF,
  MIGRATION,
  SetupError,
  cliConnection,
  connection,
  inspectDatabase,
  migrationConnection,
  runCli,
  validateTarget,
} from './db-setup.mjs'
import { LINKED_MIGRATION } from './db-linked.mjs'
import { FAUCET_MIGRATION } from './db-faucet.mjs'
import { UPLOAD_RECOVERY_MIGRATION } from './db-upload-recovery.mjs'

export const STORAGE_MIGRATION = '20261014034917_supabase_video_storage.sql'
export const PREDICTION_MIGRATION = '20261207000000_prediction_markets.sql'
export const PREDICTION_SUCCESSOR_MIGRATION = '20261208000000_prediction_market_successors.sql'
export const predictionTables = [
  'private.seeker_identity_records',
  'private.seeker_identities',
  'private.seeker_identity_checks',
  'private.social_actions',
  'private.prediction_markets',
  'private.prediction_positions',
  'private.prediction_evidence',
]
const priorMigrations = [
  MIGRATION,
  LINKED_MIGRATION,
  FAUCET_MIGRATION,
  UPLOAD_RECOVERY_MIGRATION,
  STORAGE_MIGRATION,
  PREDICTION_MIGRATION,
]
const migrationFiles = [...priorMigrations, PREDICTION_SUCCESSOR_MIGRATION]
const expectedIndexes = [
  ['indexed_events_prediction_resolution_idx', false, true],
  ['posts_market_base_mint_unique_idx', true, true],
  ['posts_market_dbc_pool_unique_idx', true, true],
  ['prediction_markets_due_idx', false, false],
  ['prediction_markets_post_latest_idx', false, false],
  ['prediction_positions_wallet_idx', false, false],
  ['seeker_identities_wallet_idx', false, false],
  ['seeker_identity_checks_wallet_idx', false, false],
  ['social_actions_comment_source_unique_idx', true, true],
  ['social_actions_resolution_idx', false, false],
  ['social_actions_sgt_idx', false, true],
  ['transaction_intents_one_prediction_per_identity_idx', true, true],
  ['transaction_intents_prediction_recovery_idx', false, true],
  ['transaction_intents_prediction_trade_wait_idx', false, true],
]
const root = fileURLToPath(new URL('../', import.meta.url))

export async function inspectPredictionGuards(sql) {
  return sql.begin('read only', async (tx) => {
    const [metadata] = await tx`select
      to_regclass('supabase_migrations.schema_migrations') is not null as history_present,
      (select count(*)::int from (values
        (to_regclass('public.posts')),
        (to_regclass('private.transaction_intents')),
        (to_regclass('private.indexed_events'))
      ) prerequisites(value) where value is not null) as prerequisite_tables`
    const versions = priorMigrations.map((name) => name.split('_')[0])
    const prior = metadata.history_present
      ? await tx`select version from supabase_migrations.schema_migrations
          where version = any(${versions}::text[]) order by version`
      : []
    const indexes = await tx`select c.relname as name, i.indisunique as unique,
        i.indpred is not null as partial, i.indisvalid as valid
      from pg_index i
      join pg_class c on c.oid=i.indexrelid
      join pg_namespace n on n.oid=c.relnamespace
      where c.relname = any(${expectedIndexes.map(([name]) => name)}::text[])
      order by c.relname`
    const [guards] = await tx`select
      exists(select 1 from information_schema.columns where table_schema='private'
        and table_name='indexed_events' and column_name='observed_at'
        and data_type='timestamp with time zone')
      and exists(select 1 from information_schema.columns where table_schema='private'
        and table_name='indexed_events' and column_name='sgt_mint' and data_type='text')
        as indexed_event_columns,
      (select count(*)::int from information_schema.columns where table_schema='private'
        and table_name='prediction_markets'
        and column_name in ('onchain_market_id','onchain_address','post_hash','rules_hash','quote_decimals')) = 5
        as frozen_market_columns,
      exists(select 1 from information_schema.columns where table_schema='private'
        and table_name='social_actions' and column_name='sequence' and is_identity='YES')
      and exists(select 1 from information_schema.columns where table_schema='private'
        and table_name='social_actions' and column_name='verification_status')
        as social_ledger_columns,
      exists(select 1 from information_schema.columns where table_schema='private'
        and table_name='seeker_identity_records' and column_name='moderation_blocked')
        as identity_policy_columns,
      exists(select 1 from pg_constraint where conrelid=to_regclass('private.prediction_markets')
        and conname='prediction_quote_decimals_range' and contype='c' and convalidated)
        as quote_decimals_range,
      exists(select 1 from pg_constraint where conrelid=to_regclass('private.prediction_markets')
        and conname='prediction_markets_post_id_key' and contype='u' and convalidated)
        as post_id_unique_constraint,
      coalesce((select position('marketId' in pg_get_indexdef(i.indexrelid)) > 0
        from pg_index i join pg_class c on c.oid=i.indexrelid
        join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='private'
          and c.relname='transaction_intents_one_prediction_per_identity_idx'),false)
        as intent_market_scoped,
      coalesce((select position('post_id' in pg_get_indexdef(i.indexrelid)) > 0
        and position('prediction_closes_at' in pg_get_indexdef(i.indexrelid)) > 0
        and position('created_at' in pg_get_indexdef(i.indexrelid)) > 0
        from pg_index i join pg_class c on c.oid=i.indexrelid
        join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='private' and c.relname='prediction_markets_post_latest_idx'),false)
        as latest_market_index,
      to_regprocedure('private.reject_social_action_mutation()') is not null as function_present,
      coalesce((select not p.prosecdef
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and not has_function_privilege('authenticated',p.oid,'EXECUTE')
        from pg_proc p where p.oid=to_regprocedure('private.reject_social_action_mutation()')),false)
        as function_restricted,
      exists(select 1 from pg_trigger t
        where t.tgrelid=to_regclass('private.social_actions')
          and t.tgname='social_actions_append_only' and not t.tgisinternal
          and t.tgenabled in ('O','A')
          and t.tgfoid=to_regprocedure('private.reject_social_action_mutation()')
          and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2
          and (t.tgtype::int & 8) = 8 and (t.tgtype::int & 16) = 16
          and (t.tgtype::int & 4) = 0 and (t.tgtype::int & 32) = 0)
        as append_only_trigger`
    return {
      priorMigrations: prior.map((row) => row.version),
      prerequisiteTables: metadata.prerequisite_tables,
      indexes: indexes.map((row) => ({
        name: row.name,
        unique: row.unique,
        partial: row.partial,
        valid: row.valid,
      })),
      indexedEventColumns: guards.indexed_event_columns,
      frozenMarketColumns: guards.frozen_market_columns,
      socialLedgerColumns: guards.social_ledger_columns,
      identityPolicyColumns: guards.identity_policy_columns,
      quoteDecimalsRange: guards.quote_decimals_range,
      postIdUniqueConstraint: guards.post_id_unique_constraint,
      intentMarketScoped: guards.intent_market_scoped,
      latestMarketIndex: guards.latest_market_index,
      functionPresent: guards.function_present,
      functionRestricted: guards.function_restricted,
      appendOnlyTrigger: guards.append_only_trigger,
    }
  })
}

const expectedIndexSnapshot = expectedIndexes.map(([name, unique, partial]) => ({
  name,
  unique,
  partial,
  valid: true,
}))
const baseIndexSnapshot = expectedIndexSnapshot.filter(
  (index) => index.name !== 'prediction_markets_post_latest_idx',
)
const legacyBaseIndexSnapshot = baseIndexSnapshot.filter(
  (index) =>
    index.name !== 'transaction_intents_prediction_recovery_idx' &&
    index.name !== 'transaction_intents_prediction_trade_wait_idx',
)

export function assertPredictionMigrationSafe(snapshot, guards) {
  const expectedVersions = priorMigrations.map((name) => name.split('_')[0]).sort()
  if (JSON.stringify(guards.priorMigrations) !== JSON.stringify(expectedVersions))
    throw new SetupError('Apply and verify every reviewed Clout migration before prediction markets.')
  if (guards.prerequisiteTables !== 3)
    throw new SetupError('Prediction migration prerequisites are missing; no writes performed.')
  if (snapshot.privateClientAccess)
    throw new SetupError('Private schema client access requires review; no writes performed.')
  const protectedTables =
    snapshot.targetTables.length === predictionTables.length &&
    snapshot.targetTables.every(
      (table) =>
        table.rls &&
        !table.anonRead &&
        !table.anonWrite &&
        !table.authenticatedRead &&
        !table.authenticatedWrite,
    )
  const sharedGuards =
    guards.indexedEventColumns &&
    guards.frozenMarketColumns &&
    guards.socialLedgerColumns &&
    guards.identityPolicyColumns &&
    guards.quoteDecimalsRange &&
    guards.functionRestricted &&
    guards.appendOnlyTrigger
  if (snapshot.migrationApplied) {
    if (
      !protectedTables ||
      JSON.stringify(guards.indexes) !== JSON.stringify(expectedIndexSnapshot) ||
      !sharedGuards ||
      guards.postIdUniqueConstraint ||
      !guards.intentMarketScoped ||
      !guards.latestMarketIndex
    )
      throw new SetupError('Prediction schema/security drift; no writes performed.')
    return 'already-applied'
  }
  if (
    protectedTables &&
    sharedGuards &&
    guards.postIdUniqueConstraint &&
    !guards.intentMarketScoped &&
    !guards.latestMarketIndex &&
    [baseIndexSnapshot, legacyBaseIndexSnapshot].some(
      (indexes) => JSON.stringify(guards.indexes) === JSON.stringify(indexes),
    )
  )
    return 'ready'
  if (snapshot.targetTables.length || guards.indexes.length || guards.functionPresent)
    throw new SetupError(
      'Partial successor prediction schema exists without migration history. Inspect it before applying.',
    )
  throw new SetupError('Prediction base schema is missing; no writes performed.')
}

export async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(
      'Read-only prediction schema check: node --env-file=apps/api/.env.local scripts/db-predictions.mjs\nAppend --apply to apply only the reviewed successor-market migration after all prior migrations. Target: qsboauxywnuhitlpmojw.',
    )
    return
  }
  if (args.some((arg) => arg !== '--apply') || args.length > 1)
    throw new SetupError('Use no arguments for a read-only check, or --apply.')
  const apply = args.includes('--apply')
  const supplied = validateTarget(process.env.DATABASE_URL)
  const target = apply ? migrationConnection(supplied) : supplied
  const files = await Promise.all(
    migrationFiles.map(async (name) => ({
      name,
      content: await readFile(join(root, 'supabase/migrations', name), 'utf8'),
    })),
  )
  const prediction = files.find((file) => file.name === PREDICTION_MIGRATION).content
  const successor = files.at(-1).content
  const parsedTables = [...prediction.matchAll(/^create table (private\.[a-z_]+)\s*\(/gim)]
    .map((match) => match[1])
    .sort()
  if (JSON.stringify(parsedTables) !== JSON.stringify([...predictionTables].sort()))
    throw new SetupError('Prediction migration table list changed; review before applying.')
  const sql = connection(target.url)
  const inspect = async () => ({
    snapshot: await inspectDatabase(sql, predictionTables, PREDICTION_SUCCESSOR_MIGRATION),
    guards: await inspectPredictionGuards(sql),
  })
  const readiness = (state) => assertPredictionMigrationSafe(state.snapshot, state.guards)
  try {
    const before = await inspect()
    let status = 'review-required'
    try {
      status = readiness(before)
    } catch {
      /* The read-only report remains safe and useful when review is required. */
    }
    console.log(
      JSON.stringify(
        {
          projectRef: PROJECT_REF,
          readOnly: true,
          migration: PREDICTION_SUCCESSOR_MIGRATION,
          migrationSha256: createHash('sha256').update(successor).digest('hex'),
          readiness: status,
          tables: before.snapshot.targetTables,
          guards: before.guards,
        },
        null,
        2,
      ),
    )
    if (!apply) return
    if (readiness(before) === 'already-applied') {
      console.log('Prediction migration already verified; no writes performed.')
      return
    }
    const workspace = await mkdtemp(join(tmpdir(), 'clout-db-predictions-'))
    try {
      await runCli(['init'], null, workspace)
      const directory = join(workspace, 'supabase/migrations')
      await mkdir(directory, { recursive: true })
      for (const file of files) await writeFile(join(directory, file.name), file.content, { mode: 0o600 })
      const push = ['db', 'push', '--db-url', cliConnection(target).url, '--skip-vault', '--yes']
      await runCli([...push, '--dry-run'], target, workspace)
      if (readiness(await inspect()) === 'already-applied') {
        console.log('Migration applied by another operator; no writes performed.')
        return
      }
      await runCli(push, target, workspace)
      if (readiness(await inspect()) !== 'already-applied')
        throw new SetupError('Post-migration verification failed. Keep prediction markets disabled.')
      console.log(
        JSON.stringify({
          projectRef: PROJECT_REF,
          applied: PREDICTION_SUCCESSOR_MIGRATION,
          verified: true,
        }),
      )
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(
      error instanceof SetupError
        ? error.message
        : 'Prediction migration failed. Credentials and raw connection errors were not printed.',
    )
    process.exitCode = 1
  })
