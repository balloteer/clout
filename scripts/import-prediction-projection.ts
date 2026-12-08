import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { FetchFn } from '@solana/web3.js'
import { PredictionClient } from '@clout/predictions'
import { PostgresRepository } from '../apps/api/src/postgres.js'
import {
  importPredictionProjection,
  parsePredictionProjection,
  verifyPredictionProjectionOnchain,
} from '../apps/api/src/prediction-projection.js'

function required(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required.`)
  return value
}

const secrets = new Set<string>()
const rpcPaceMs = Number(process.env.PREDICTION_BOOTSTRAP_RPC_PACE_MS ?? 1_250)
if (!Number.isInteger(rpcPaceMs) || rpcPaceMs < 0 || rpcPaceMs > 10_000)
  throw new Error('PREDICTION_BOOTSTRAP_RPC_PACE_MS must be 0-10000.')
const directFetch = globalThis.fetch
let fetchQueue = Promise.resolve()
let previousRequestAt = 0
const pacedFetch: FetchFn = async (input, init) => {
  const ready = fetchQueue.then(async () => {
    const wait = Math.max(0, previousRequestAt + rpcPaceMs - Date.now())
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    previousRequestAt = Date.now()
  })
  fetchQueue = ready.catch(() => undefined)
  await ready
  return directFetch(input, init)
}
function safeMessage(error: unknown) {
  let message = error instanceof Error ? error.message : 'Prediction projection import failed.'
  for (const secret of secrets) message = message.replaceAll(secret, '[redacted]')
  return message
}

async function main() {
  const flags = process.argv.slice(2)
  if (flags.length !== 1 || !['--dry-run', '--verify', '--apply'].includes(flags[0]))
    throw new Error('Use exactly one of --dry-run, --verify or --apply.')
  const mode = flags[0].slice(2) as 'dry-run' | 'verify' | 'apply'
  const rpcUrl = required('SOLANA_DEVNET_RPC_URL')
  const databaseUrl = required('DATABASE_URL')
  secrets.add(rpcUrl)
  secrets.add(databaseUrl)
  const projectionPath = resolve('.tooling/devnet/predictions-successor/db-projection.json')
  const client = new PredictionClient({
    cluster: 'devnet',
    rpcUrl,
    skrMint: required('SKR_DEVNET_MINT'),
    programId: required('PREDICTION_PROGRAM_ID'),
    rpcTimeoutMs: 60_000,
    fetch: pacedFetch,
  })
  const repository = new PostgresRepository(databaseUrl)
  try {
    const projection = parsePredictionProjection(JSON.parse(await readFile(projectionPath, 'utf8')))
    await verifyPredictionProjectionOnchain(projection, client)
    const result = await importPredictionProjection(projection, repository, mode)
    console.log(JSON.stringify({ ok: true, readOnly: mode !== 'apply', ...result, projectionPath }))
  } finally {
    await repository.close()
  }
}

main().catch((error: unknown) => {
  console.error(safeMessage(error))
  process.exitCode = 1
})
