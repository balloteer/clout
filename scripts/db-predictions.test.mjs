import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { MIGRATION, inspectDatabase } from './db-setup.mjs'
import { LINKED_MIGRATION } from './db-linked.mjs'
import { FAUCET_MIGRATION } from './db-faucet.mjs'
import { UPLOAD_RECOVERY_MIGRATION } from './db-upload-recovery.mjs'
import {
  PREDICTION_MIGRATION,
  PREDICTION_SUCCESSOR_MIGRATION,
  STORAGE_MIGRATION,
  assertPredictionMigrationSafe,
  inspectPredictionGuards,
  main,
  predictionTables,
} from './db-predictions.mjs'

function tagged(db) {
  const tag = (client) =>
    Object.assign(
      async (parts, ...values) =>
        (
          await client.query(
            parts.reduce((query, part, index) => query + (index ? `$${index}` : '') + part, ''),
            values,
          )
        ).rows,
      {
        begin: async (mode, fn) => {
          assert.equal(mode, 'read only')
          return db.transaction(async (tx) => {
            await tx.exec('set transaction read only')
            return fn(tag(tx))
          })
        },
      },
    )
  return tag(db)
}

test('prediction helper detects partial and drifted schema and verifies protected append-only state', async () => {
  const db = new PGlite()
  const sql = tagged(db)
  const names = [
    MIGRATION,
    LINKED_MIGRATION,
    FAUCET_MIGRATION,
    UPLOAD_RECOVERY_MIGRATION,
    PREDICTION_MIGRATION,
    PREDICTION_SUCCESSOR_MIGRATION,
  ]
  try {
    await db.exec('create role anon; create role authenticated;')
    const files = await Promise.all(
      names.map((name) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8')),
    )
    for (const migration of files.slice(0, -1)) await db.exec(migration)
    await db.exec(
      'create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key)',
    )
    for (const name of [
      MIGRATION,
      LINKED_MIGRATION,
      FAUCET_MIGRATION,
      UPLOAD_RECOVERY_MIGRATION,
      STORAGE_MIGRATION,
      PREDICTION_MIGRATION,
    ])
      await db.query('insert into supabase_migrations.schema_migrations values($1)', [name.split('_')[0]])
    const inspect = async () => ({
      snapshot: await inspectDatabase(sql, predictionTables, PREDICTION_SUCCESSOR_MIGRATION),
      guards: await inspectPredictionGuards(sql),
    })
    const status = (state) => assertPredictionMigrationSafe(state.snapshot, state.guards)
    await db.exec(
      'drop index private.transaction_intents_prediction_recovery_idx; drop index private.transaction_intents_prediction_trade_wait_idx',
    )
    assert.equal(status(await inspect()), 'ready')
    await db.exec(files.at(-1))
    const partial = await inspect()
    assert.throws(() => status(partial), /Partial/)
    await db.query('insert into supabase_migrations.schema_migrations values($1)', [
      PREDICTION_SUCCESSOR_MIGRATION.split('_')[0],
    ])
    const complete = await inspect()
    assert.equal(status(complete), 'already-applied')
    await db.exec('grant select on private.prediction_markets to authenticated')
    const exposed = await inspect()
    assert.throws(() => status(exposed), /drift/)
    await db.exec(
      'revoke select on private.prediction_markets from authenticated; drop trigger social_actions_append_only on private.social_actions',
    )
    const missingTrigger = await inspect()
    assert.throws(() => status(missingTrigger), /drift/)
  } finally {
    await db.close()
  }
})

test('prediction helper rejects unknown flags before reading credentials or connecting', async () => {
  await assert.rejects(main(['--apply', '--dry-run']), /Use no arguments/)
})
