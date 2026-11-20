import { config } from '@/lib/config'
import type { IndicatorBundle } from '@/lib/indicators'
import type {
  ConfluenceInfo,
  MacroTrendInfo,
  NotifyMode,
  RegimeInfo,
  SignalDirection,
  SupportResistanceInfo,
  TradeAction,
  TradeLevels,
  TradePlan,
} from '@/lib/types'
import { round } from '@/lib/utils'
import { getPriceDecimals } from '@/lib/format'

/** Only BUY and SELL require you to do something right now. */
export function isActionable(action: TradeAction): boolean {
  return action === 'BUY' || action === 'SELL'
}

/**
 * Whether a plan transition deserves an alert.
 *
 * With no previous signal only an actionable plan is worth an email, so a fresh
 * STAY_OUT stays quiet. After that, any change of action alerts — the action is
 * already the consolidated "what do I do" verdict, so comparing actions avoids
 * emailing about a direction flip the plan did not act on.
 */
export function shouldAlert(
  previousAction: TradeAction | null,
  nextAction: TradeAction,
): boolean {
  return previousAction === null ? isActionable(nextAction) : previousAction !== nextAction
}

/** Minimal signal state needed to decide whether an alert is due. */
export type NotifyState = { action: TradeAction; direction: SignalDirection }

/**
 * Mode-aware notification decision, applied per channel.
 *
 *  - `action-change`    — a plan transition worth acting on (see `shouldAlert`)
 *  - `direction-change` — LONG/SHORT/NEUTRAL flipped
 *  - `every`            — every run alerts, no dedupe
 *
 * With no previous signal, `direction-change` alerts only on a non-neutral
 * reading and `action-change` only on an actionable plan, so a fresh
 * STAY_OUT/NEUTRAL stays quiet.
 */
export function shouldNotify(
  mode: NotifyMode,
  previous: NotifyState | null,
  next: NotifyState,
): boolean {
  if (mode === 'every') return true

  if (mode === 'direction-change') {
    return previous ? previous.direction !== next.direction : next.direction !== 'NEUTRAL'
  }

  return shouldAlert(previous?.action ?? null, next.action)
}

export type TrendRead = {
  verdict: 'up' | 'down' | 'neutral'
  /** Human-readable reasons behind the verdict. */
  evidence: string[]
}

/**
 * Direction of the **trend group only** (EMA stack, Ichimoku cloud, MACD zero
 * line) — deliberately ignoring the mean-reversion indicators.
 *
 * This is the gate that fixes the core flaw in the weighted sum: in a downtrend
 * Bollinger/RSI/VWAP/StochRSI all scream "oversold, buy", which is exactly how a
 * long-only spot strategy walks into every falling knife. A majority of the
 * trend group decides whether buying is even allowed.
 */
export function trendRead(bundle: IndicatorBundle): TrendRead {
  const evidence: string[] = []
  let up = 0
  let down = 0

  if (bundle.emaTrend) {
    if (bundle.emaTrend.alignment === 'bullish') {
      up++
      evidence.push('EMAs stacked bullish')
    } else if (bundle.emaTrend.alignment === 'bearish') {
      down++
      evidence.push('EMAs stacked bearish')
    }
  }

  if (bundle.ichimoku) {
    if (bundle.ichimoku.priceVsCloud === 'above') {
      up++
      evidence.push('price above the Ichimoku cloud')
    } else if (bundle.ichimoku.priceVsCloud === 'below') {
      down++
      evidence.push('price below the Ichimoku cloud')
    }
  }

  if (bundle.macd) {
    if (bundle.macd.zeroLine === 'above') {
      up++
      evidence.push('MACD above zero')
    } else {
      down++
      evidence.push('MACD below zero')
    }
  }

  if (bundle.supertrend) {
    if (bundle.supertrend.direction === 'bullish') {
      up++
      evidence.push('SuperTrend bullish')
    } else if (bundle.supertrend.direction === 'bearish') {
      down++
      evidence.push('SuperTrend bearish')
    }
  }

  if (down >= 2 && down > up) return { verdict: 'down', evidence }
  if (up >= 2 && up > down) return { verdict: 'up', evidence }
  return { verdict: 'neutral', evidence }
}

/** ATR-based entry / stop / target with staged multi-tier take-profits and structural resistance clamping. */
function buildLevels(
  price: number,
  atrValue: number | null,
  timeframe = '15m',
  supportResistance?: SupportResistanceInfo,
  category: string = 'Major',
): TradeLevels | null {
  if (!atrValue || atrValue <= 0 || price <= 0) return null

  // For swing timeframes (1h, 4h), widen targets for multi-day expansion
  const isSwing = timeframe === '1h' || timeframe === '4h' || timeframe === '1d'
  const isMicroScalp = timeframe === '1m' || timeframe === '3m' || timeframe === '5m'

  // Category-calibrated target & stop parameters:
  // Memes/Fan Tokens have wide wicks, requiring wider ATR stop buffer and rewarding higher R:R
  // Layer 1 / AI / DeFi have medium-high beta
  // Majors (ETH, BTC) use calibrated 2.0x / 1.8R
  let stopMultiplier = isSwing ? 3.0 : isMicroScalp ? 1.8 : config.trade.stopAtrMultiple
  let rewardMultiple = isSwing ? 2.8 : isMicroScalp ? 1.6 : config.trade.rewardMultiple
  let tp1Multiplier = isSwing ? 1.8 : config.trade.tp1RewardMultiple ?? 1.0

  if (category === 'Meme' || category === 'Fan Token') {
    stopMultiplier = isSwing ? 3.5 : isMicroScalp ? 2.0 : 2.2
    rewardMultiple = isSwing ? 3.5 : isMicroScalp ? 2.2 : 2.6
    tp1Multiplier = isSwing ? 2.0 : 1.4
  } else if (category === 'AI / Data' || category === 'Layer 1' || category === 'Layer 2' || category === 'DeFi') {
    stopMultiplier = isSwing ? 3.2 : isMicroScalp ? 1.9 : 2.0
    rewardMultiple = isSwing ? 3.0 : isMicroScalp ? 1.8 : 2.2
    tp1Multiplier = isSwing ? 1.8 : 1.2
  }

  const stopDistance = atrValue * stopMultiplier
  const stopLoss = price - stopDistance
  if (stopLoss <= 0) return null

  const dec = getPriceDecimals(price)

  // TP1: Staged quick target where stop ratchets to breakeven
  const tp1Distance = stopDistance * tp1Multiplier
  const tp1Price = round(price + tp1Distance, dec)

  // TP2: Primary target
  let tp2Multiplier = rewardMultiple
  let tp2Distance = stopDistance * tp2Multiplier
  let tp2Price = round(price + tp2Distance, dec)

  // Structural S/R clamping: If Pivot R1 or 24h High is overhead, clamp TP2 to sit right before it (0.2% buffer)
  if (supportResistance) {
    const res = supportResistance.pivotR1 > price ? supportResistance.pivotR1 : supportResistance.high24h
    if (res > price) {
      const distToRes = res - price
      if (distToRes >= stopDistance * 1.0 && tp2Price > res) {
        tp2Price = round(res * 0.998, dec)
        tp2Distance = tp2Price - price
        tp2Multiplier = round(tp2Distance / stopDistance, 2)
      }
    }
  }

  const takeProfit = tp2Price
  const rewardDistance = tp2Distance

  const tp3Multiplier =
    category === 'Meme' || category === 'Fan Token'
      ? (isSwing ? 5.5 : 4.0)
      : (isSwing ? 4.5 : 2.5)
  const runnerDistance = stopDistance * tp3Multiplier
  const runnerPrice = round(price + runnerDistance, dec)

  const stagedTargets = [
    {
      tier: 1,
      price: tp1Price,
      distancePct: round((tp1Distance / price) * 100, 2),
      sizePct: 50,
      riskReward: round(tp1Multiplier, 2),
      action: 'breakeven-stop' as const,
    },
    {
      tier: 2,
      price: tp2Price,
      distancePct: round((tp2Distance / price) * 100, 2),
      sizePct: 30,
      riskReward: round(tp2Multiplier, 2),
      action: 'trail-stop' as const,
    },
    {
      tier: 3,
      price: runnerPrice,
      distancePct: round((runnerDistance / price) * 100, 2),
      sizePct: 20,
      riskReward: round(tp3Multiplier, 2),
      action: 'close-runner' as const,
    },
  ]

  return {
    entry: round(price, dec),
    stopLoss: round(stopLoss, dec),
    takeProfit: round(takeProfit, dec),
    riskReward: round(rewardMultiple, 2),
    stopDistancePct: round((stopDistance / price) * 100, 2),
    targetDistancePct: round((rewardDistance / price) * 100, 2),
    stagedTargets,
    breakevenPrice: tp1Price,
  }
}

function money(value: number): string {
  const d = getPriceDecimals(value)
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`
}

export type TradePlanInput = {
  direction: SignalDirection
  price: number
  score: number
  regime: RegimeInfo
  confluence: ConfluenceInfo
  trend: TrendRead
  patternScore?: number
  patternNames?: string[]
  rsiValue?: number | null
  bollingerPercentB?: number | null
  bollingerSqueeze?: boolean | null
  rvol?: number | null
  btcRegime?: import('@/lib/types').BtcRegimeInfo | null
  category?: string
  symbol?: string
  emaDeviationPct?: number | null
  supertrend?: IndicatorBundle['supertrend']
  macroTrend?: MacroTrendInfo
  reversalScalpMode?: boolean
  timeframe?: string
  supportResistance?: SupportResistanceInfo
}

/** Tight scalp levels with dynamic target based on timeframe and macro trend alignment. */
function buildScalpLevels(
  price: number,
  macroVerdict: 'bullish' | 'bearish' | 'neutral' = 'neutral',
  timeframe = '15m',
): TradeLevels | null {
  if (price <= 0) return null

  // Timeframe adaptive scalping parameters:
  // 1m: ultra-tight 0.4% stop, 0.6% - 0.8% target (high-frequency micro-flips)
  // 15m: standard 0.8% stop, 1.0% - 1.4% target (intraday momentum scalp)
  // 1h+: swing bounce 1.4% stop, 2.0% - 2.8% target
  const baseStopPct =
    timeframe === '1m'
      ? 0.4
      : timeframe === '3m' || timeframe === '5m'
      ? 0.6
      : timeframe === '1h' || timeframe === '4h' || timeframe === '1d'
      ? 1.4
      : config.scalp.stopDistancePct

  const baseTargetPct =
    timeframe === '1m'
      ? 0.7
      : timeframe === '3m' || timeframe === '5m'
      ? 1.0
      : timeframe === '1h' || timeframe === '4h' || timeframe === '1d'
      ? 2.2
      : config.scalp.targetDistancePct

  const targetDistancePct =
    macroVerdict === 'bullish'
      ? Math.max(baseTargetPct, round(baseTargetPct * 1.25, 2))
      : macroVerdict === 'bearish'
      ? Math.min(baseTargetPct, round(baseTargetPct * 0.85, 2))
      : baseTargetPct

  const dec = getPriceDecimals(price)
  const stopLoss = round(price * (1 - baseStopPct / 100), dec)
  const takeProfit = round(price * (1 + targetDistancePct / 100), dec)
  const riskReward = round(targetDistancePct / baseStopPct, 2)

  // Staged Scalp targets:
  // Tier 1: 70% at 75% of target -> ratchet to breakeven
  // Tier 2: 30% runner at 100% of target
  const tp1Price = round(price * (1 + (targetDistancePct * 0.75) / 100), dec)
  const stagedTargets = [
    {
      tier: 1,
      price: tp1Price,
      distancePct: round(targetDistancePct * 0.75, 2),
      sizePct: 70,
      riskReward: round((targetDistancePct * 0.75) / baseStopPct, 2),
      action: 'breakeven-stop' as const,
    },
    {
      tier: 2,
      price: takeProfit,
      distancePct: targetDistancePct,
      sizePct: 30,
      riskReward,
      action: 'trail-stop' as const,
    },
  ]

  return {
    entry: round(price, dec),
    stopLoss,
    takeProfit,
    riskReward,
    stopDistancePct: baseStopPct,
    targetDistancePct,
    stagedTargets,
    breakevenPrice: tp1Price,
  }
}

/**
 * Turn a directional signal into something you can actually act on:
 * enter / hold / sell, plus the price levels that define the risk.
 */
export function buildTradePlan(input: TradePlanInput): TradePlan {
  const {
    direction,
    price,
    score,
    regime,
    confluence,
    trend,
    patternScore = 0,
    patternNames = [],
    rsiValue = null,
    bollingerPercentB = null,
    bollingerSqueeze = null,
    rvol = null,
    btcRegime = null,
    category = 'Major',
    symbol,
    emaDeviationPct = null,
    supertrend = null,
    macroTrend,
    reversalScalpMode = false,
    timeframe = '15m',
    supportResistance,
  } = input
  const atrValue = regime.atrValue

  const dec = getPriceDecimals(price)
  const baseProtectiveStop =
    atrValue && atrValue > 0 && price > 0
      ? round(price - atrValue * config.trade.stopAtrMultiple, dec)
      : null

  // If SuperTrend is bullish and sits beneath the current price, use it as dynamic trailing stop
  const supertrendStop =
    supertrend && supertrend.direction === 'bullish' && supertrend.value < price
      ? round(supertrend.value, dec)
      : null

  const protectiveStop =
    supertrendStop != null && baseProtectiveStop != null
      ? Math.max(baseProtectiveStop, supertrendStop)
      : (supertrendStop ?? baseProtectiveStop)

  const macroVerdict = macroTrend?.verdict ?? 'neutral'
  const macroTfLabel = macroTrend?.timeframe ?? '1h'
  const context: string[] = [
    regime.detail,
    confluence.detail,
    ...(macroTrend ? [`Macro (${macroTfLabel}): ${macroTrend.detail} (${macroTrend.verdict})`] : []),
  ]

  // Check if there is an active bullish candle pattern, SuperTrend flip, or oversold bounce setup
  const supertrendFlip =
    supertrend && (supertrend.flipped || supertrend.barsSinceFlip <= 1) && supertrend.direction === 'bullish'
  const supertrendSupport =
    supertrend && supertrend.direction === 'bullish' && supertrend.distancePct <= 1.5 && supertrend.distancePct >= 0

  const hasBullishPattern =
    patternScore >= config.scalp.minBullishPatternStrength ||
    patternNames.some(
      (p) =>
        p.toLowerCase().includes('bullish') ||
        p.toLowerCase().includes('hammer') ||
        p.toLowerCase().includes('morning') ||
        p.toLowerCase().includes('piercing') ||
        p.toLowerCase().includes('soldiers'),
    )
  const isOversold = rsiValue !== null && rsiValue <= config.scalp.oversoldRsiThreshold
  const scalpTriggered =
    reversalScalpMode &&
    (hasBullishPattern || supertrendFlip || supertrendSupport || (isOversold && score > -15))

  const scalpTriggerReason = supertrendFlip
    ? 'SuperTrend bullish flip (fresh momentum)'
    : supertrendSupport
      ? `SuperTrend support bounce (${money(supertrend?.value ?? 0)})`
      : hasBullishPattern
        ? `Bullish pattern (${patternNames.join(', ') || 'reversal candle'})`
        : (isOversold ? `RSI oversold bounce (${rsiValue})` : 'Bullish candle momentum')

  // ---------- LONG ----------
  if (direction === 'LONG') {
    // 1. Anti-chasing filter: Do not buy into impulse exhaustion,
    //    unless this is a fresh Volatility Squeeze or High-RVOL breakout ignition.
    const rsi = rsiValue ?? 50
    const percentB = bollingerPercentB ?? 0.5
    const emaDev = emaDeviationPct ?? 0

    const isConfirmedVolumeBreakout =
      Boolean(bollingerSqueeze) || (rvol != null && rvol >= 1.8) || Boolean(supertrendFlip)
    const effectiveMaxRsi = isConfirmedVolumeBreakout
      ? Math.max(config.chase.maxRsi, 76)
      : config.chase.maxRsi
    const effectiveMaxEmaDevPct = isConfirmedVolumeBreakout
      ? Math.max(config.chase.maxEmaFastDeviationPct, 3.5)
      : config.chase.maxEmaFastDeviationPct

    const isOverbought = rsi > effectiveMaxRsi
    const isBollingerStretched = percentB > config.chase.maxBollingerB
    const isEmaOverextended = emaDev > effectiveMaxEmaDevPct / 100

    const isChasingImpulse = isOverbought && (isBollingerStretched || isEmaOverextended)

    if (isChasingImpulse && !reversalScalpMode) {
      return {
        action: 'STAY_OUT',
        gate: 'overextended-chasing',
        headline: `Do not buy — price is overextended near local top (RSI ${round(rsi, 1)}, %B ${round(percentB, 2)}). Wait for a pullback to EMA 20 / VWAP.`,
        forFlat: 'Wait for a pullback to support. Entering at impulse peaks risks immediate mean reversion.',
        forHolder: 'Consider taking partial profits at resistance and trailing your stop.',
        levels: null,
        protectiveStop,
        rationale: [
          ...context,
          `Anti-chasing filter: RSI (${round(rsi, 1)}) > ${effectiveMaxRsi} with Bollinger %B (${round(percentB, 2)}) > ${config.chase.maxBollingerB}.`,
          'Setup is bullish but buying here lacks precision. Wait for retest of value support (EMA 20 / VWAP).',
        ],
      }
    }

    // 2. Bitcoin Market Health Gate (for altcoins):
    const isAltcoin = symbol != null && symbol !== 'BTC/USDT' && !symbol.startsWith('BTC')
    if (isAltcoin && btcRegime?.verdict === 'bearish' && !reversalScalpMode) {
      return {
        action: 'STAY_OUT',
        gate: 'btc-regime-blocked',
        headline: `Hold off buying ${symbol} · BTC is in an acute dump regime (${btcRegime.detail})`,
        forFlat: 'Do not enter altcoins while BTC is in an acute dump regime; wait for BTC stabilization.',
        forHolder: 'Protect capital or tighten trailing stop; high risk of market-wide altcoin drag.',
        levels: null,
        protectiveStop,
        rationale: [
          ...context,
          `BTC Market Regime is Bearish: ${btcRegime.detail}.`,
          'Altcoins exhibit high positive beta to Bitcoin; buying into an acute BTC drop has a >85% failure rate.',
        ],
      }
    }

    // 3. Relative Volume (RVOL) Filter for Hot Altcoins:
    if (isAltcoin && category !== 'Major' && rvol !== null && rvol !== undefined && rvol < 0.70 && !reversalScalpMode) {
      return {
        action: 'STAY_OUT',
        gate: 'low-volume-trap',
        headline: `Low volume trap on ${symbol} · RVOL ${round(rvol, 2)}x is below 0.70x breakout threshold`,
        forFlat: 'Wait for volume expansion (RVOL ≥ 1.5x) before trading altcoin breakout.',
        forHolder: 'Hold existing position with protective stop, but do not add on low volume.',
        levels: null,
        protectiveStop,
        rationale: [
          ...context,
          `Relative Volume is deficient (${round(rvol, 2)}x vs 20-period average).`,
          'Low volume breakouts on high-beta altcoins frequently fail as bull traps without institutional backing.',
        ],
      }
    }

    const macroCounter = macroVerdict === 'bearish'
    const counterTrend =
      config.trade.blockCounterTrend &&
      regime.regime !== 'ranging' &&
      (trend.verdict === 'down' ||
        macroCounter ||
        (regime.regime === 'trending' && regime.direction === 'bearish'))

    if (counterTrend) {
      // Counter-trend scalp allowed under reversalScalpMode if:
      // a) 15m micro-trend is pointing UP against 1h macro (counter-macro scalp), OR
      // b) 1m/3m/5m micro-scalping timeframe is active, OR
      // c) a confirmed reversal trigger exists (bullish pattern, SuperTrend flip, or oversold bounce)
      const isMicroScalp = timeframe === '1m' || timeframe === '3m' || timeframe === '5m'
      const hasReversalConfirmation = hasBullishPattern || supertrendFlip || isOversold
      const isCounterMacroBounce = trend.verdict === 'up' && macroCounter

      if (reversalScalpMode && (hasReversalConfirmation || isCounterMacroBounce || isMicroScalp)) {
        const scalpLevels = buildScalpLevels(price, macroVerdict, timeframe)
        const macroTag =
          macroVerdict === 'bullish'
            ? ` (${macroTfLabel} Aligned)`
            : macroVerdict === 'bearish'
            ? ' (Counter-Macro Scalp)'
            : ''
        const modeLabel = timeframe === '1m' ? 'High-Freq Scalp' : timeframe === '1h' || timeframe === '4h' ? 'Swing Bounce' : 'Reversal Scalp'
        return {
          action: 'BUY',
          gate: 'scalp-open',
          headline: scalpLevels
            ? `${modeLabel} Long${macroTag} ~${money(scalpLevels.entry)} · tight stop ${money(
                scalpLevels.stopLoss,
              )} · target ${money(scalpLevels.takeProfit)} (+${scalpLevels.targetDistancePct}%)`
            : `${modeLabel} Long at market`,
          forFlat: scalpLevels
            ? `Scalp bullish bounce. Buy near ${money(scalpLevels.entry)} with tight stop ${money(
                scalpLevels.stopLoss,
              )} (−${scalpLevels.stopDistancePct}%) and target ${money(scalpLevels.takeProfit)} (+${
                scalpLevels.targetDistancePct
              }%).`
            : 'Scalp bullish candle at market.',
          forHolder:
            macroVerdict === 'bullish'
              ? 'Macro trend is bullish — trail stop and target full expansion.'
              : 'Take quick profit at target — counter-trend scalp.',
          levels: scalpLevels,
          protectiveStop,
          rationale: [
            ...context,
            `Reversal Scalping Mode active: ${scalpTriggerReason} during ${macroCounter ? `${macroTfLabel} macro downtrend` : 'downtrend'}.`,
            macroVerdict === 'bullish'
              ? `${macroTfLabel} Macro Trend is bullish — scalp operates with higher timeframe support.`
              : 'Executing quick-profit scalp order with tight risk controls.',
          ],
        }
      }

      return {
        action: 'STAY_OUT',
        gate: 'blocked-by-trend',
        headline:
          macroCounter && trend.verdict !== 'down'
            ? `Do not buy — ${timeframe} bullish setup blocked by 1h bearish macro trend`
            : 'Do not buy — bullish score blocked by a bearish trend',
        forFlat:
          `Stay out. Wait for the macro trend (${macroTfLabel} EMAs / SuperTrend) to align, or enable Reversal Scalp Mode.`,
        forHolder: 'Consider trimming. Do not add to this position.',
        levels: null,
        protectiveStop,
        rationale: [
          ...context,
          macroCounter && trend.verdict !== 'down'
            ? `Composite is bullish (${score}) but ${macroTfLabel} macro trend is bearish (${macroTrend?.detail ?? 'macro downtrend'}).`
            : `Composite is bullish (${score}) but the trend gate is closed: ${trend.evidence.join(', ')}.`,
          'Trend filter active — to trade intraday bounces, enable Reversal Scalping Mode in Settings.',
        ],
      }
    }

    const levels = buildLevels(price, atrValue, timeframe, supportResistance, category)
    const isPullback = rsi <= 60 && percentB <= 0.82
    const pullbackTag = isPullback ? ' (Pullback to Value)' : ''
    const coinBase = symbol ? symbol.split('/')[0] : 'ETH'
    const modeLabel = isPullback ? 'Enter Long on Pullback' : 'Enter Long'

    return {
      action: 'BUY',
      gate: 'open',
      headline: levels
        ? `${modeLabel}${pullbackTag} ~${money(levels.entry)} · stop ${money(levels.stopLoss)} · target ${money(
            levels.takeProfit,
          )} · R:R ${levels.riskReward}`
        : 'Enter long at market (ATR unavailable — no stop/target derived)',
      forFlat: levels
        ? `Buy ${coinBase} spot near ${money(levels.entry)}. Stop ${money(levels.stopLoss)} (−${
            levels.stopDistancePct
          }%), take profit ${money(levels.takeProfit)} (+${levels.targetDistancePct}%).`
        : `Buy ${coinBase} spot at market. Set a stop manually — ATR was unavailable.`,
      forHolder:
        'Hold. Trail your stop upward as price advances, and take profit at the target.',
      levels,
      protectiveStop,
      rationale: [
        ...context,
        `Composite ${score} clears the LONG threshold; trend group agrees (${trend.evidence.join(', ') || 'neutral'}).`,
        ...(isPullback
          ? [`💎 Pullback setup confirmed: Price is in value territory (RSI ${round(rsi, 1)}, %B ${round(percentB, 2)}) with trend alignment.`]
          : []),
        ...(bollingerSqueeze
          ? ['🌀 Volatility Squeeze active: Bollinger Bandwidth is tightly compressed — coiling for expansion breakout.']
          : []),
        ...(rvol != null && rvol >= 1.8
          ? [`🔥 High Relative Volume (${round(rvol, 1)}x RVOL) confirms strong institutional momentum.`]
          : []),
        ...(macroVerdict === 'bullish'
          ? [`🎯 ${macroTfLabel} Macro Trend is aligned (bullish momentum) — trade operates with higher-timeframe expansion edge.`]
          : []),
        levels
          ? `Risk is defined by the stop ${levels.stopDistancePct}% away, targeting ${levels.targetDistancePct}% (${levels.riskReward}R).`
          : 'Levels could not be derived because ATR was unavailable.',
      ],
    }
  }

  // ---------- SHORT ----------
  if (direction === 'SHORT') {
    // Even during SHORT reading, if user enabled Reversal Scalp Mode and strong bullish reversal triggers
    if (scalpTriggered && (hasBullishPattern || supertrendFlip)) {
      const scalpLevels = buildScalpLevels(price, macroVerdict, timeframe)
      const macroTag =
        macroVerdict === 'bullish'
          ? ` (${macroTfLabel} Macro Aligned)`
          : macroVerdict === 'bearish'
          ? ' (Counter-Macro)'
          : ''
      return {
        action: 'BUY',
        gate: 'scalp-open',
        headline: scalpLevels
          ? `Intraday Scalp Bounce${macroTag} ~${money(scalpLevels.entry)} · tight stop ${money(
              scalpLevels.stopLoss,
            )} · target ${money(scalpLevels.takeProfit)} (+${scalpLevels.targetDistancePct}%)`
          : 'Intraday Scalp Long at market',
        forFlat: scalpLevels
          ? `Quick scalp: ${scalpTriggerReason} detected. Buy near ${money(scalpLevels.entry)}, target ${money(
              scalpLevels.takeProfit,
            )} (+${scalpLevels.targetDistancePct}%).`
          : 'Quick scalp on bullish reversal pattern.',
        forHolder:
          macroVerdict === 'bullish'
            ? `Macro ${macroTfLabel} is bullish — scalp with trailing stop.`
            : 'Take fast profit at target; overall macro trend is still downward.',
        levels: scalpLevels,
        protectiveStop,
        rationale: [
          ...context,
          `Reversal Scalping Mode: ${scalpTriggerReason} detected despite negative composite ${score}.`,
          `Targeting quick +${scalpLevels?.targetDistancePct ?? config.scalp.targetDistancePct}% profit with tight stop −${scalpLevels?.stopDistancePct ?? config.scalp.stopDistancePct}%.`,
        ],
      }
    }

    return {
      action: 'SELL',
      gate: 'open',
      headline: 'Sell / exit long — bearish signal',
      forFlat: 'Stay out. Spot cannot short — wait for a fresh bullish setup.',
      forHolder: `Exit the position now. ${
        protectiveStop != null ? `If you are not exiting, a stop near ${money(protectiveStop)} limits damage.` : ''
      }`.trim(),
      levels: null,
      protectiveStop,
      rationale: [
        ...context,
        `Composite ${score} is below the SHORT threshold.`,
        ...(macroVerdict === 'bullish'
          ? [`⚠️ ${macroTfLabel} Macro trend is bullish — caution: this pullback may find support soon.`]
          : macroVerdict === 'bearish'
            ? [`🎯 ${macroTfLabel} Macro trend is bearish — full macro alignment on downside exit.`]
            : []),
        trend.verdict === 'down'
          ? `Trend group confirms the downside: ${trend.evidence.join(', ')}.`
          : 'Trend group is not confirming, so treat this as a defensive exit rather than a short entry.',
      ],
    }
  }

  // ---------- NEUTRAL ----------
  if (scalpTriggered) {
    const scalpLevels = buildScalpLevels(price, macroVerdict, timeframe)
    const macroTag =
      macroVerdict === 'bullish'
        ? ` (${macroTfLabel} Macro Aligned)`
        : macroVerdict === 'bearish'
        ? ' (Counter-Macro)'
        : ''
    return {
      action: 'BUY',
      gate: 'scalp-open',
      headline: scalpLevels
        ? `Intraday Scalp Long${macroTag} ~${money(scalpLevels.entry)} · stop ${money(
            scalpLevels.stopLoss,
          )} · target ${money(scalpLevels.takeProfit)} (+${scalpLevels.targetDistancePct}%)`
        : 'Intraday Scalp Long at market',
      forFlat: scalpLevels
        ? `Scalp bounce: ${scalpTriggerReason} in neutral range. Enter near ${money(scalpLevels.entry)}, stop ${money(
            scalpLevels.stopLoss,
          )}, target ${money(scalpLevels.takeProfit)} (+${scalpLevels.targetDistancePct}%).`
        : 'Enter scalp long on bullish candle bounce.',
      forHolder:
        macroVerdict === 'bullish'
          ? `${macroTfLabel} Macro is bullish — hold and trail stop for expansion.`
          : 'Hold and take profit at scalp target.',
      levels: scalpLevels,
      protectiveStop,
      rationale: [
        ...context,
        `Reversal Scalp triggered in neutral market: ${scalpTriggerReason}.`,
        macroVerdict === 'bullish'
          ? `${macroTfLabel} Macro trend is bullish — aligned with higher timeframe flow. Aiming for +${scalpLevels?.targetDistancePct}%.`
          : `Aiming for intraday gain of +${scalpLevels?.targetDistancePct ?? config.scalp.targetDistancePct}%.`,
      ],
    }
  }

  const waiting = trend.verdict === 'up' ? 'Trend is still constructive' : 'No directional edge'

  return {
    action: 'STAY_OUT',
    gate: 'no-edge',
    headline: 'No trade — wait for a clear signal',
    forFlat: 'Stay flat and wait. Do not open a position in the neutral band.',
    forHolder:
      protectiveStop != null
        ? `Hold, but keep a stop near ${money(protectiveStop)}. Do not add.`
        : 'Hold, but do not add. No clear edge either way.',
    levels: null,
    protectiveStop,
    rationale: [
      ...context,
      `${waiting} — composite ${score} is inside the neutral band.`,
    ],
  }
}
