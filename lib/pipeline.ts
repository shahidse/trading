import { getMarketSnapshot, type SnapshotOptions } from '@/lib/data/aggregate'
import { getLastSignal, markEmailed, saveSignal, type StoredSignal } from '@/lib/db/client'
import { getExchangeSettings } from '@/lib/exchange/settings'
import { runAutoTrade, type TradeOutcome } from '@/lib/exchange/trader'
import { getNotifySettings } from '@/lib/notify/settings'
import { isEmailConfigured, sendSignalEmail } from '@/lib/notify/resend'
import { isTelegramConfigured, sendSignalTelegram } from '@/lib/notify/telegram'
import { isBinanceSquareConfigured, publishSignalToSquare } from '@/lib/notify/binance-square'
import { generateSignal } from '@/lib/signal/engine'
import { shouldAlert, shouldNotify, type NotifyState } from '@/lib/signal/plan'
import { notifyImportantEvent } from '@/lib/notify/events'
import { resolveTenantExchangeSettings } from '@/lib/saas/auth'
import {
  dispatchCopyTradesForSignal,
  type CopyTradeDispatchEvaluation,
} from '@/lib/saas/marketplace'
import type { NotifyMode, Signal, SignalDirection, TradeAction } from '@/lib/types'

export type AnalysisResult = {
  signal: Signal
  id: number
  /** Plan action of the previously stored signal, if there was one. */
  previousAction: TradeAction | null
  /** True when the plan action differs from the last stored signal. */
  actionChanged: boolean
  previousDirection: SignalDirection | null
  directionChanged: boolean
  /** Effective trigger mode per channel. */
  emailMode: NotifyMode
  telegramMode: NotifyMode
  squareMode: NotifyMode
  emailSent: boolean
  telegramSent: boolean
  squareSent: boolean
  /** Automatic order placement result, or null when trading is not armed. */
  trade: TradeOutcome | null
  /** Multi-tenant SaaS copy-trade fan-out evaluations triggered by this signal. */
  copyDispatches?: CopyTradeDispatchEvaluation[]
}

/**
 * The full analysis run:
 *
 *   fetch market data → score indicators → persist → alert on the configured trigger
 *
 * Shared by the CLI one-shot script, the scheduler, and the API route.
 *
 * Each channel has its own trigger mode (`action-change`, `direction-change`,
 * `every` — configured on the /settings page), so email and Telegram can be
 * tuned independently. With `action-change`, an alert mirrors what the plan
 * tells you to do: a LONG direction that the trend gate blocks stays STAY_OUT,
 * so it never produces a misleading alert.
 */
const inMemoryLastSignals = new Map<string, Signal>()

export async function runAnalysis(options: SnapshotOptions = {}): Promise<AnalysisResult> {
  const snapshot = await getMarketSnapshot(options)
  // Resolves tenant settings — automatically picks local default config (.env.local + /settings) by default
  const exchangeSettings = resolveTenantExchangeSettings()

  const signal = generateSignal(snapshot.candles, {
    symbol: snapshot.symbol,
    timeframe: snapshot.timeframe,
    macroTimeframe: snapshot.macroTimeframe,
    price: snapshot.price,
    chainlinkPrice: snapshot.chainlink?.price ?? null,
    divergencePct: snapshot.divergencePct,
    timestamp: Date.now(),
    reversalScalpMode: exchangeSettings.reversalScalpMode,
    macroCandles: snapshot.macroCandles,
    btcRegime: snapshot.btcRegime,
  })

  let previous: StoredSignal | Signal | null = null
  try {
    previous = getLastSignal(snapshot.symbol)
  } catch {
    // Stateless deployment without persistent DB
  }
  if (!previous) {
    previous = inMemoryLastSignals.get(snapshot.symbol) ?? null
  }

  const settings = getNotifySettings()

  const previousAction = previous?.plan.action ?? null
  const actionChanged = shouldAlert(previousAction, signal.plan.action)

  const directionChanged = previous
    ? previous.direction !== signal.direction
    : signal.direction !== 'NEUTRAL'

  const previousState: NotifyState | null = previous
    ? { action: previous.plan.action, direction: previous.direction }
    : null
  const nextState: NotifyState = { action: signal.plan.action, direction: signal.direction }

  let id = 0
  try {
    id = saveSignal(signal)
  } catch (err) {
    console.warn('[pipeline] DB saveSignal skipped (stateless mode):', err)
  }
  inMemoryLastSignals.set(snapshot.symbol, signal)

  if (actionChanged && (signal.plan.action === 'BUY' || signal.plan.action === 'SELL')) {
    void notifyImportantEvent({
      type: 'signal',
      level: signal.plan.action === 'BUY' ? 'success' : 'warning',
      title: `${signal.symbol} Action Flip: ${signal.plan.action}`,
      message: `${signal.symbol} flipped from ${previousAction ?? 'NONE'} to ${signal.plan.action} (Score: ${signal.score > 0 ? '+' : ''}${signal.score}) · ${signal.plan.headline}`,
      symbol: signal.symbol,
      data: { score: signal.score, price: signal.price, levels: signal.plan.levels },
    }).catch(() => {})
  }

  // Automatic order placement. A no-op unless trading is armed in /settings,
  // and every guard runs inside `runAutoTrade` before any signed request.
  const trade = await runAutoTrade(
    previousAction,
    signal.plan.action,
    id,
    signal.plan.levels,
    snapshot.symbol,
  )

  // Multi-Tenant SaaS Copy-Trading Fan-Out Evaluation
  let copyDispatches: CopyTradeDispatchEvaluation[] = []
  if (signal.plan.action === 'BUY' && signal.plan.levels) {
    copyDispatches = dispatchCopyTradesForSignal({
      symbol: snapshot.symbol,
      entryPrice: signal.plan.levels.entry,
      stopLossPrice: signal.plan.levels.stopLoss,
    })
  }

  let emailSent = false
  if (shouldNotify(settings.email.mode, previousState, nextState) && isEmailConfigured()) {
    try {
      emailSent = await sendSignalEmail(signal)
      if (emailSent && id > 0) {
        try {
          markEmailed(id)
        } catch {}
      }
    } catch (error) {
      console.error('[notify] failed to send email:', error)
    }
  }

  let telegramSent = false
  if (shouldNotify(settings.telegram.mode, previousState, nextState) && isTelegramConfigured()) {
    try {
      telegramSent = await sendSignalTelegram(signal)
    } catch (error) {
      console.error('[notify] failed to send Telegram message:', error)
    }
  }

  let squareSent = false
  if (shouldNotify(settings.square.mode, previousState, nextState) && isBinanceSquareConfigured()) {
    try {
      squareSent = await publishSignalToSquare(signal)
    } catch (error) {
      console.error('[notify] failed to publish to Binance Square:', error)
    }
  }

  return {
    signal,
    id,
    previousAction,
    actionChanged,
    previousDirection: previous?.direction ?? null,
    directionChanged,
    emailMode: settings.email.mode,
    telegramMode: settings.telegram.mode,
    squareMode: settings.square.mode,
    emailSent,
    telegramSent,
    squareSent,
    trade,
    copyDispatches,
  }
}
