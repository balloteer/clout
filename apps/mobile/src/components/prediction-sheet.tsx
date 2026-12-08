import { useEffect, useMemo, useState } from 'react'
import { Linking, Pressable, StyleSheet, TextInput, View } from 'react-native'
import { api, API_URL, postJson } from '../lib/api'
import { displayAtomic, toAtomic } from '../lib/amounts'
import type { Portfolio } from '../lib/contracts'
import {
  crowdSplit,
  estimatePredictionPayout,
  exactPredictionRule,
  formatPercentBps,
  maximumPredictionStake,
  normalizedPredictionPhase,
  predictionCountdown,
  predictionMetricLabel,
  predictionProgress,
  predictionResult,
  type PredictionSide,
  type PredictionView,
} from '../lib/predictions'
import {
  confirmPending,
  executeIntent,
  getPending,
  type BuiltIntent,
  type PendingTransaction,
  type TransactionResult,
} from '../lib/transactions'
import { colors as c, fonts } from '../lib/theme'
import { useWallet } from '../lib/wallet'
import { Button, Icon, Txt } from './ui'
import { Sheet } from './sheets'

type PredictionSheetProps = {
  prediction: PredictionView
  onClose: () => void
  onConnect: () => void
  onConfirmed?: () => void
}

const MODULE_STARTED_AT = Date.now()
const CONFIRMATION_DELAYS_MS = [500, 800, 1_200, 1_800]

export function PredictionSheet(props: PredictionSheetProps) {
  const wallet = useWallet()
  return <WalletPredictionSheet key={`${wallet.address ?? 'guest'}:${props.prediction.id}`} {...props} />
}

function WalletPredictionSheet({ prediction, onClose, onConnect, onConfirmed }: PredictionSheetProps) {
  const wallet = useWallet()
  const [view, setView] = useState(prediction)
  const [side, setSide] = useState<PredictionSide>(prediction.position?.side ?? 'yes')
  const [amount, setAmount] = useState('5')
  const [balance, setBalance] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingTransaction | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!!API_URL)
  const [error, setError] = useState('')
  const [balanceError, setBalanceError] = useState('')
  const [status, setStatus] = useState('')
  const [now, setNow] = useState(MODULE_STARTED_AT)
  const decimals = view.quoteDecimals
  const phase = normalizedPredictionPhase(view.phase)
  const split = crowdSplit(view)
  const result = predictionResult(view)

  async function refresh() {
    if (!API_URL) return
    if (wallet.address) {
      try {
        setPending(await getPending(wallet.address))
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not restore the signed transaction.')
      }
    }
    const [predictionResult, portfolioResult] = await Promise.allSettled([
      api<PredictionView>(`/v1/predictions/${view.id}`),
      wallet.address ? api<Portfolio>('/v1/portfolio') : Promise.resolve(null),
    ])
    if (predictionResult.status === 'rejected') throw predictionResult.reason
    const next = predictionResult.value
    setView(next)
    if (next.position) setSide(next.position.side)
    if (portfolioResult.status === 'fulfilled') {
      const nextBalance = portfolioResult.value?.balance?.amount ?? null
      setBalance(nextBalance)
      setBalanceError(nextBalance === null ? 'Balance unavailable. Reopen this call to retry.' : '')
    } else {
      setBalance(null)
      setBalanceError('Balance unavailable. Reopen this call to retry.')
    }
  }

  async function refreshProgress() {
    if (!API_URL) return
    const next = await api<PredictionView>(`/v1/predictions/${view.id}`)
    setView(next)
    if (next.position) setSide(next.position.side)
  }

  useEffect(() => {
    let active = true
    const timer = setInterval(() => {
      setNow(Date.now())
      void refreshProgress().catch(() => undefined)
    }, 30_000)
    const initialRefresh = setTimeout(() => {
      void refresh()
        .catch((reason) => active && setError(reason instanceof Error ? reason.message : 'Call unavailable.'))
        .finally(() => active && setLoading(false))
    }, 0)
    return () => {
      active = false
      clearTimeout(initialRefresh)
      clearInterval(timer)
    }
    // This sheet is keyed to one call and wallet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const amountAtomic = useMemo(() => {
    try {
      return toAtomic(amount, decimals)
    } catch {
      return null
    }
  }, [amount, decimals])
  const total = BigInt(view.yesStake) + BigInt(view.noStake)
  const estimated = amountAtomic ? estimatePredictionPayout(view, side, amountAtomic) : null
  const balancePending = !!wallet.address && balance === null && loading && !balanceError
  const maxAtomic = maximumPredictionStake(view, balance)
  const minimum = BigInt(view.minStake)
  const validAmount =
    amountAtomic !== null && BigInt(amountAtomic) >= minimum && BigInt(amountAtomic) <= maxAtomic
  const amountProblem = useMemo(() => {
    if (!amount) return 'Enter how much SKR you want to call.'
    if (amountAtomic === null) return `Enter a valid amount with up to ${decimals} decimal places.`
    if (BigInt(amountAtomic) < minimum) return `Minimum call · ${displayAtomic(view.minStake, decimals)} SKR`
    if (BigInt(amountAtomic) > maxAtomic) {
      if (maxAtomic <= 0n) return 'You have reached this call’s limit or need more SKR.'
      return `Available for this call · ${displayAtomic(maxAtomic.toString(), decimals)} SKR`
    }
    return ''
  }, [amount, amountAtomic, decimals, maxAtomic, minimum, view.minStake])
  const lockedSide = view.position?.side
  const countdown = predictionCountdown(view, now)
  const claimable = BigInt(view.position?.claimable ?? '0')

  function chooseSide(next: PredictionSide) {
    if (lockedSide && lockedSide !== next) {
      setError(`You already called ${lockedSide.toUpperCase()} on this post.`)
      return
    }
    setError('')
    setSide(next)
  }

  function preset(value: number | 'max') {
    setError('')
    if (value === 'max') {
      if (maxAtomic <= 0n) return setAmount('0')
      setAmount(displayAtomic(maxAtomic.toString(), decimals, decimals))
      return
    }
    const capped = Math.min(value, 100)
    try {
      const requested = BigInt(toAtomic(`${capped}`, decimals))
      setAmount(displayAtomic((requested < maxAtomic ? requested : maxAtomic).toString(), decimals, decimals))
    } catch {
      setAmount(`${capped}`)
    }
  }

  function enterAmount(value: string) {
    const normalized = value.replace(/,/g, '.')
    const pattern = decimals > 0 ? new RegExp(`^\\d*(?:\\.\\d{0,${decimals}})?$`) : /^\d*$/
    if (!pattern.test(normalized)) return
    setError('')
    setAmount(normalized)
  }

  async function awaitConfirmation(initial: TransactionResult) {
    if (!wallet.address || initial.status !== 'pending') return initial
    let result = initial
    let lastTransientError: unknown
    setStatus('Signed. Confirming on Solana devnet…')
    for (const milliseconds of CONFIRMATION_DELAYS_MS) {
      await delay(milliseconds)
      try {
        result = await confirmPending(wallet.address, wallet)
        lastTransientError = undefined
      } catch (reason) {
        // Keep the signed recovery record and retry. The manual check remains
        // available if devnet or the API stays unavailable after this window.
        if (!isTransientConfirmationError(reason)) throw reason
        lastTransientError = reason
        continue
      }
      if (result.status !== 'pending') return result
    }
    if (lastTransientError) throw lastTransientError
    return result
  }

  async function finishTransaction(result: TransactionResult, confirmedMessage: string) {
    const settled = await awaitConfirmation(result)
    if (settled.status === 'confirmed') {
      setStatus(confirmedMessage)
      await refresh()
      onConfirmed?.()
      return
    }
    if (settled.status === 'pending') {
      setStatus('Signed. Solana is still confirming; this call is safe to check again.')
      if (wallet.address) setPending(await getPending(wallet.address).catch(() => null))
      return
    }
    setStatus('')
    setError(`Transaction ${settled.status}. Your SKR was not committed.`)
    await refresh()
  }

  async function checkPending() {
    if (!wallet.address) return
    setBusy(true)
    setError('')
    try {
      const result = await confirmPending(wallet.address, wallet)
      await finishTransaction(result, 'Confirmed on Solana devnet.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not confirm this transaction.')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (!wallet.address) return onConnect()
    if (!validAmount || !amountAtomic) {
      setError(
        maxAtomic <= 0n
          ? 'You have reached this call’s 100 SKR limit or need more SKR.'
          : `Choose between ${displayAtomic(view.minStake, decimals)} and ${displayAtomic(maxAtomic.toString(), decimals)} SKR.`,
      )
      return
    }
    setBusy(true)
    setError('')
    setStatus('Approve this call in your Seeker wallet.')
    try {
      const built = await postJson<BuiltIntent>(`/v1/predictions/${view.id}/build`, {
        side,
        amount: amountAtomic,
      })
      const result = await executeIntent(built, wallet, `${side.toUpperCase()} call · ${amount} SKR`)
      await finishTransaction(result, 'Your call is live.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your call could not be submitted.')
      if (wallet.address) setPending(await getPending(wallet.address).catch(() => null))
    } finally {
      setBusy(false)
    }
  }

  async function claim() {
    if (!wallet.address) return onConnect()
    setBusy(true)
    setError('')
    setStatus('Approve your claim in your Seeker wallet.')
    try {
      const built = await postJson<BuiltIntent>(`/v1/predictions/${view.id}/claim/build`, {})
      const transaction = await executeIntent(built, wallet, `Claim ${view.title}`)
      await finishTransaction(transaction, 'Winnings claimed.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your claim could not be submitted.')
      if (wallet.address) setPending(await getPending(wallet.address).catch(() => null))
    } finally {
      setBusy(false)
    }
  }

  const footer = pending ? (
    <Button disabled={busy} onPress={() => void checkPending()}>
      {busy ? 'Checking…' : 'Check signed transaction'}
    </Button>
  ) : phase === 'prediction' && !view.position ? (
    <Button
      disabled={busy || loading || (!!wallet.address && balance === null)}
      onPress={() => void submit()}
    >
      {busy
        ? status.includes('Confirming')
          ? 'Confirming on Solana…'
          : 'Opening Seeker wallet…'
        : wallet.address
          ? `Call ${side.toUpperCase()} · ${amount} SKR`
          : 'Connect to call it'}
    </Button>
  ) : claimable > 0n && !view.position?.claimed ? (
    <Button disabled={busy} onPress={() => void claim()}>
      {busy
        ? status.includes('Confirming')
          ? 'Confirming on Solana…'
          : 'Opening Seeker wallet…'
        : `Claim ${displayAtomic(claimable.toString(), decimals)} SKR`}
    </Button>
  ) : undefined

  return (
    <Sheet title="Clout Call" onClose={onClose} footer={footer}>
      <View style={s.hero}>
        <View style={s.eyebrow}>
          <Icon name="flash" color={c.lime} size={15} />
          <Txt style={s.eyebrowText}>
            {countdown.label.toUpperCase()} · {countdown.remaining.toUpperCase()}
          </Txt>
        </View>
        <Txt display style={s.title}>
          {view.title}
        </Txt>
      </View>

      <View style={s.crowd}>
        <View style={s.splitHeader}>
          <Txt style={s.label}>Crowd split</Txt>
          <Txt style={s.small}>
            {view.participantCount} callers · {displayAtomic(total.toString(), decimals)} SKR pool
          </Txt>
        </View>
        <View style={s.splitTrack}>
          <View style={[s.yesSplit, { flex: split.yes || 1 }]} />
          <View style={[s.noSplit, { flex: split.no || 1 }]} />
        </View>
        <View style={s.splitLabels}>
          <View style={s.splitLabelBlock}>
            <Txt style={[s.splitText, { color: c.lime }]}>YES {formatPercentBps(split.yes)}</Txt>
            <Txt style={s.splitCallers}>{view.yesParticipants} callers</Txt>
          </View>
          <View style={[s.splitLabelBlock, { alignItems: 'flex-end' }]}>
            <Txt style={[s.splitText, { color: c.pink }]}>NO {formatPercentBps(split.no)}</Txt>
            <Txt style={s.splitCallers}>{view.noParticipants} callers</Txt>
          </View>
        </View>
      </View>

      {phase === 'prediction' && !view.position && (
        <View style={s.entry}>
          <View style={s.sideRow}>
            {(['yes', 'no'] as const).map((item) => (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityState={{
                  selected: side === item,
                  disabled: !!lockedSide && lockedSide !== item,
                }}
                onPress={() => chooseSide(item)}
                style={[s.side, side === item && (item === 'yes' ? s.yesActive : s.noActive)]}
              >
                <Txt display style={[s.sideText, side === item && { color: c.ink }]}>
                  {item.toUpperCase()}
                </Txt>
              </Pressable>
            ))}
          </View>
          <View style={s.amountHead}>
            <Txt style={s.label}>Your call</Txt>
            <Txt style={s.small}>
              {balancePending
                ? 'Balance loading…'
                : `Balance ${balance === null ? '—' : displayAtomic(balance, decimals)} SKR`}
            </Txt>
          </View>
          <View style={[s.amountCard, !!amountProblem && !balancePending && s.amountCardInvalid]}>
            <TextInput
              accessibilityLabel="Custom SKR amount"
              editable={!busy && (!wallet.address || balance !== null)}
              inputMode="decimal"
              keyboardType="decimal-pad"
              maxLength={18}
              onChangeText={enterAmount}
              placeholder="0"
              placeholderTextColor={c.muted}
              selectTextOnFocus
              style={s.amountInput}
              value={amount}
            />
            <Txt display style={s.amountUnit}>
              SKR
            </Txt>
          </View>
          {!!balanceError && (
            <Txt accessibilityRole="alert" style={s.balanceWarning}>
              {balanceError}
            </Txt>
          )}
          <View style={s.presets}>
            {[5, 25, 50, 100].map((value) => (
              <Pressable
                key={value}
                disabled={!!wallet.address && balance === null}
                onPress={() => preset(value)}
                style={[s.preset, !!wallet.address && balance === null && { opacity: 0.45 }]}
              >
                <Txt style={s.presetText}>{value}</Txt>
              </Pressable>
            ))}
            <Pressable
              disabled={!!wallet.address && balance === null}
              onPress={() => preset('max')}
              style={[s.preset, !!wallet.address && balance === null && { opacity: 0.45 }]}
            >
              <Txt style={s.presetText}>MAX</Txt>
            </Pressable>
          </View>
          {!!amountProblem && !balanceError && !balancePending && (
            <Txt accessibilityRole="alert" style={s.amountWarning}>
              {amountProblem}
            </Txt>
          )}
          <Txt style={s.limit}>Enter any amount · max 100 SKR per caller</Txt>
          <View style={s.payout}>
            <View>
              <Txt style={s.small}>Estimated payout if {side.toUpperCase()} wins</Txt>
              <Txt display style={s.payoutAmount}>
                {estimated === null ? '—' : displayAtomic(estimated.toString(), decimals)} SKR
              </Txt>
            </View>
            <Icon name="trending-up" color={c.lime} />
          </View>
        </View>
      )}

      {phase === 'prediction' && view.position ? (
        <View style={s.resultCard}>
          <Txt style={s.label}>Your call is live</Txt>
          <Txt display style={[s.result, { color: view.position.side === 'yes' ? c.lime : c.pink }]}>
            {view.position.side.toUpperCase()}
          </Txt>
          <Txt style={s.position}>
            {displayAtomic(view.position.stake, decimals)} SKR · entered at{' '}
            {formatPercentBps(view.position.entryYesBps)} YES crowd split
          </Txt>
          <Txt style={s.small}>
            Estimated payout if correct ·{' '}
            {displayAtomic(estimatePredictionPayout(view, view.position.side, '0').toString(), decimals)} SKR
          </Txt>
          <Txt style={s.small}>One call per verified Seeker for this post.</Txt>
          <LiveProgress view={view} countdown={countdown} />
        </View>
      ) : phase !== 'prediction' ? (
        <View style={s.resultCard}>
          <Txt style={s.label}>
            {phase === 'resolved' || phase === 'void'
              ? 'Final result'
              : phase === 'resolving'
                ? 'Resolution review'
                : 'Calls are locked'}
          </Txt>
          <Txt
            display
            style={[
              s.result,
              { color: view.outcome === 'yes' ? c.lime : view.outcome === 'no' ? c.pink : c.yellow },
            ]}
          >
            {phase === 'resolved' || phase === 'void'
              ? (view.outcome ?? 'pending').toUpperCase()
              : phase === 'resolving'
                ? 'REVIEW'
                : 'OBSERVING'}
          </Txt>
          {view.observedValue !== null && (
            <Txt style={s.small}>Observed value · {String(view.observedValue)}</Txt>
          )}
          {view.position && (
            <>
              <Txt style={s.position}>
                You called {view.position.side.toUpperCase()} with{' '}
                {displayAtomic(view.position.stake, decimals)} SKR
                {result ? ` · ${result.toUpperCase()}` : ''}
              </Txt>
              <LiveProgress view={view} countdown={countdown} />
            </>
          )}
          {!!view.evidenceHash && (
            <Pressable
              accessibilityRole={API_URL ? 'link' : undefined}
              accessibilityLabel={`Evidence hash ${view.evidenceHash}`}
              disabled={!API_URL}
              onPress={() =>
                API_URL &&
                void Linking.openURL(
                  `${API_URL.replace(/\/$/, '')}/v1/predictions/${encodeURIComponent(view.id)}/evidence`,
                )
              }
            >
              <Txt style={s.evidence}>
                Evidence · {shortEvidenceHash(view.evidenceHash)}
                {API_URL ? ' ↗' : ''}
              </Txt>
            </Pressable>
          )}
        </View>
      ) : null}

      <View style={s.details}>
        <Txt style={s.rule}>{exactPredictionRule(view)}</Txt>
        <Txt style={s.source}>Source · finalized Clout activity from verified Seeker identities.</Txt>
        {view.targetCalibration && (
          <Txt style={s.window}>
            Calibrated range · {view.targetCalibration.lowerBound}–{view.targetCalibration.upperBound} ·
            expected {view.targetCalibration.expectedValue}
          </Txt>
        )}
        <Txt style={s.window}>
          Calls lock {formatMoment(view.predictionClosesAt)} · Result window ends{' '}
          {formatMoment(view.observationEndsAt)}
        </Txt>
        <Txt style={s.window}>
          Needs {view.minParticipantsPerSide} callers on each side or every stake is refunded.
        </Txt>
        {view.demo && <Txt style={s.demo}>DEMO LIQUIDITY</Txt>}
      </View>

      <View style={s.disclosure}>
        <Icon name="shield-checkmark-outline" color={c.yellow} size={19} />
        <Txt style={s.disclosureText}>
          Your own activity is excluded. This alpha uses a trusted Clout resolver, public hash-bound evidence
          and a review delay.
        </Txt>
      </View>
      {!!status && <Txt style={s.status}>{status}</Txt>}
      {!!error && (
        <Txt accessibilityRole="alert" style={s.error}>
          {error}
        </Txt>
      )}
      <Txt style={s.alpha}>Early alpha · Solana devnet · Mock SKR has no monetary value.</Txt>
    </Sheet>
  )
}

function LiveProgress({
  view,
  countdown,
}: {
  view: PredictionView
  countdown: ReturnType<typeof predictionCountdown>
}) {
  const progress = predictionProgress(view)
  const callSide = view.position?.side
  const leadingSide = progress ? (progress.current >= progress.target ? 'yes' : 'no') : null
  const callAhead = !!callSide && callSide === leadingSide
  const metricLabel = progress?.metricLabel ?? predictionMetricLabel(view.metric)
  const target = progress?.target ?? view.target
  const progressPercent = progress ? Math.round(progress.progressBps / 100) : 0

  return (
    <View style={s.liveProgress}>
      <View style={s.progressHeader}>
        <View style={s.liveLabel}>
          <View style={s.liveDot} />
          <Txt style={s.label}>Live progress</Txt>
        </View>
        <Txt style={s.progressTime}>
          {countdown.label} · {countdown.remaining}
        </Txt>
      </View>
      <View style={s.progressNumbers}>
        <Txt style={s.progressMetric}>{metricLabel}</Txt>
        <Txt display style={s.progressValue}>
          {progress ? progress.current : '—'} / {target}
          {progress ? ` · ${formatPercentBps(progress.progressBps)}` : ''}
        </Txt>
      </View>
      <View
        accessibilityLabel={`${metricLabel} progress`}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: progress ? progressPercent : undefined }}
        style={s.progressTrack}
      >
        <View
          style={[
            s.progressFill,
            { width: `${progressPercent}%`, backgroundColor: leadingSide === 'yes' ? c.lime : c.pink },
          ]}
        />
      </View>
      <Txt
        accessibilityLiveRegion="polite"
        style={[s.progressStatus, { color: progress ? (callAhead ? c.lime : c.orange) : c.muted }]}
      >
        {progress && callSide
          ? `Your ${callSide.toUpperCase()} call is ${callAhead ? 'ahead' : 'behind'} right now`
          : 'Checking the latest verified activity…'}
      </Txt>
    </View>
  )
}

function formatMoment(value: string) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return 'at the published time'
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function shortEvidenceHash(value: string) {
  return value.length > 27 ? `${value.slice(0, 14)}…${value.slice(-12)}` : value
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
}

function isTransientConfirmationError(reason: unknown) {
  return (
    reason instanceof Error &&
    /fetch|network|timeout|timed out|aborted|connection|unexpected end of stream|could not be completed|try again/i.test(
      reason.message,
    )
  )
}

const s = StyleSheet.create({
  hero: { gap: 12, marginBottom: 16 },
  eyebrow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  eyebrowText: { color: c.lime, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  title: { fontSize: 28, lineHeight: 34 },
  rule: { color: c.cream, fontSize: 14, lineHeight: 22 },
  source: { color: c.muted, fontSize: 11, lineHeight: 17 },
  window: { color: c.muted, fontSize: 11, lineHeight: 17 },
  demo: { color: c.yellow, fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  label: { fontWeight: '800', fontSize: 13 },
  small: { color: c.muted, fontSize: 11, lineHeight: 17 },
  entry: { marginBottom: 18 },
  crowd: {
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surface,
    marginBottom: 12,
  },
  details: {
    gap: 8,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surface,
    marginTop: 20,
  },
  splitHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  splitTrack: { height: 8, flexDirection: 'row', overflow: 'hidden', borderRadius: 5, marginTop: 10 },
  yesSplit: { backgroundColor: c.lime },
  noSplit: { backgroundColor: c.pink },
  splitLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 7 },
  splitLabelBlock: { flex: 1, gap: 2 },
  splitText: { fontSize: 12, fontWeight: '800' },
  splitCallers: { color: c.muted, fontSize: 10 },
  sideRow: { flexDirection: 'row', gap: 10 },
  side: {
    flex: 1,
    minHeight: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.surface,
  },
  yesActive: { backgroundColor: c.lime, borderColor: c.lime },
  noActive: { backgroundColor: c.pink, borderColor: c.pink },
  sideText: { fontSize: 20 },
  amountHead: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 16, gap: 10 },
  presets: { flexDirection: 'row', gap: 7, marginTop: 10 },
  preset: {
    flex: 1,
    minHeight: 42,
    borderRadius: 12,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetText: { fontSize: 12, fontWeight: '800' },
  amountCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    minHeight: 60,
    marginTop: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 14,
    backgroundColor: c.surface,
  },
  amountCardInvalid: { borderColor: c.orange },
  amountInput: {
    flex: 1,
    paddingVertical: 10,
    color: c.cream,
    fontFamily: fonts.display,
    fontSize: 27,
    lineHeight: 34,
  },
  amountUnit: { color: c.muted, fontSize: 17 },
  amountWarning: { color: c.orange, fontSize: 11, lineHeight: 17, marginTop: 7 },
  limit: { color: c.muted, fontSize: 10, marginTop: 7 },
  payout: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderRadius: 16,
    backgroundColor: c.surface,
    marginTop: 14,
  },
  payoutAmount: { fontSize: 21, color: c.lime, marginTop: 4 },
  resultCard: {
    padding: 18,
    gap: 8,
    borderRadius: 18,
    backgroundColor: c.surface,
    marginTop: 4,
    borderWidth: 1,
    borderColor: c.line,
  },
  result: { fontSize: 31, lineHeight: 38 },
  position: { fontSize: 13, fontWeight: '700' },
  liveProgress: {
    gap: 8,
    padding: 12,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.ink,
    marginTop: 4,
  },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  liveLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.lime },
  progressTime: { color: c.muted, fontSize: 9, flexShrink: 1, textAlign: 'right' },
  progressNumbers: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  progressMetric: { color: c.muted, fontSize: 11 },
  progressValue: { color: c.cream, fontSize: 18 },
  progressTrack: { height: 7, borderRadius: 4, overflow: 'hidden', backgroundColor: c.line },
  progressFill: { height: '100%', borderRadius: 4 },
  progressStatus: { fontSize: 11, fontWeight: '800' },
  evidence: { fontSize: 10, lineHeight: 16, color: c.muted, flexShrink: 1, maxWidth: '100%' },
  disclosure: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: 'rgba(255,205,61,.10)',
    borderRadius: 14,
    padding: 14,
    marginTop: 20,
  },
  disclosureText: { flex: 1, fontSize: 12, lineHeight: 19, color: c.yellow },
  status: { marginTop: 14, color: c.lime, fontSize: 12 },
  error: { marginTop: 14, color: c.orange, fontSize: 12 },
  balanceWarning: { marginTop: 7, color: c.yellow, fontSize: 11, lineHeight: 17 },
  alpha: { color: c.muted, fontSize: 10, marginTop: 18, marginBottom: 10 },
})
