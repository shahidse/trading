import { config } from '@/lib/config'
import { computeIndicators } from '@/lib/indicators'
import { emaTrend } from '@/lib/indicators/ema-trend'
import { supertrend } from '@/lib/indicators/supertrend'
import { getCoinCategory } from '@/lib/constants/coins'
import type {
  BtcRegimeInfo,
  Candle,
  MacroTrendInfo,
  RegimeInfo,
  Signal,
  SignalDirection,
  SupportResistanceInfo,
} from '@/lib/types'
import { round } from '@/lib/utils'
import { getPriceDecimals } from '@/lib/format'
import { buildTradePlan, trendRead } from './plan'
import { scoreIndicators } from './scoring'

export type SignalContext = {
  symbol?: string
  timeframe?: string
  macroTimeframe?: string
  /** Overrides the last candle close (e.g. a live ticker price). */
  price?: number
  chainlinkPrice?: number | null
  divergencePct?: number | null
  timestamp?: number
  reversalScalpMode?: boolean
  macroCandles?: Candle[]
  btcRegime?: BtcRegimeInfo | null
}

/** Compute higher timeframe macro trend filter (e.g. 15m for 1m scalp, 1h for 15m intraday, 4h/1d for swing). */
export function computeMacroTrend(
  macroCandles: Candle[] | undefined,
  currentDirection: SignalDirection,
  macroTf = '1h',
): MacroTrendInfo | undefined {
  if (!macroCandles || macroCandles.length < 25) return undefined

  const st = supertrend(macroCandles, { period: 10, multiplier: 3 })
  const ema =
    macroCandles.length >= 205
      ? emaTrend(macroCandles, { fast: 20, mid: 50, slow: 200 })
      : macroCandles.length >= 55
        ? emaTrend(macroCandles, { fast: 10, mid: 25, slow: 50 })
        : null

  let up = 0
  let down = 0
  const evidence: string[] = []

  if (st) {
    if (st.direction === 'bullish') {
      up++
      evidence.push(`${macroTf} SuperTrend bullish ($${st.value})`)
    } else {
      down++
      evidence.push(`${macroTf} SuperTrend bearish ($${st.value})`)
    }
  }

  if (ema) {
    if (ema.alignment === 'bullish') {
      up++
      evidence.push(`${macroTf} EMAs stacked bullish`)
    } else if (ema.alignment === 'bearish') {
      down++
      evidence.push(`${macroTf} EMAs stacked bearish`)
    }

    const lastClose = macroCandles[macroCandles.length - 1].close
    if (ema.emaSlow > 0) {
      if (lastClose > ema.emaSlow) {
        up++
        evidence.push(`Price above ${macroTf} slow EMA ($${round(ema.emaSlow, 1)})`)
      } else {
        down++
        evidence.push(`Price below ${macroTf} slow EMA ($${round(ema.emaSlow, 1)})`)
      }
    }
  }

  const verdict: MacroTrendInfo['verdict'] = up > down ? 'bullish' : down > up ? 'bearish' : 'neutral'
  let alignmentWithSignal: MacroTrendInfo['alignmentWithSignal'] = 'neutral'

  if (currentDirection === 'LONG') {
    alignmentWithSignal = verdict === 'bullish' ? 'aligned' : verdict === 'bearish' ? 'counter-trend' : 'neutral'
  } else if (currentDirection === 'SHORT') {
    alignmentWithSignal = verdict === 'bearish' ? 'aligned' : verdict === 'bullish' ? 'counter-trend' : 'neutral'
  }

  const detail = evidence.length > 0 ? evidence.join(' · ') : `${macroTf} macro trend neutral`

  return {
    timeframe: macroTf,
    verdict,
    supertrendDirection: st?.direction ?? null,
    supertrendValue: st?.value ?? null,
    emaAlignment: ema?.alignment ?? null,
    alignmentWithSignal,
    detail,
  }
}

/** Calculate 24h rolling Pivot Points and key Support/Resistance levels. */
export function computeSupportResistance(candles: Candle[], price: number): SupportResistanceInfo {
  const windowBars = Math.min(candles.length, 96) // 96 x 15m = 24h
  const sample = candles.slice(-windowBars)

  let high24h = price
  let low24h = price

  for (const c of sample) {
    if (c.high > high24h) high24h = c.high
    if (c.low < low24h) low24h = c.low
  }

  const lastClose = sample[sample.length - 1]?.close ?? price

  // Floor Trader Standard Pivot Points:
  const pivotP = (high24h + low24h + lastClose) / 3
  const pivotR1 = 2 * pivotP - low24h
  const pivotS1 = 2 * pivotP - high24h
  const pivotR2 = pivotP + (high24h - low24h)
  const pivotS2 = pivotP - (high24h - low24h)

  // Local swing high/low (excluding latest unconfirmed bar):
  const swingBars = candles.slice(-Math.min(candles.length, 25), -1)
  const swingHigh = swingBars.length > 0 ? Math.max(...swingBars.map((b) => b.high)) : null
  const swingLow = swingBars.length > 0 ? Math.min(...swingBars.map((b) => b.low)) : null

  const dec = getPriceDecimals(price)

  return {
    high24h: round(high24h, dec),
    low24h: round(low24h, dec),
    pivotP: round(pivotP, dec),
    pivotR1: round(pivotR1, dec),
    pivotS1: round(pivotS1, dec),
    pivotR2: round(pivotR2, dec),
    pivotS2: round(pivotS2, dec),
    swingHigh: swingHigh != null ? round(swingHigh, dec) : null,
    swingLow: swingLow != null ? round(swingLow, dec) : null,
    detail: `24h High $${round(high24h, dec)} · Low $${round(low24h, dec)} · Pivot $${round(pivotP, dec)} · R1 $${round(pivotR1, dec)} · S1 $${round(pivotS1, dec)}`,
  }
}

/** Thresholds scaled by the ATR volatility multiplier. */
export function effectiveThresholds(regime: RegimeInfo): { long: number; short: number } {
  return {
    long: round(config.thresholds.long * regime.thresholdMultiplier, 1),
    short: round(config.thresholds.short * regime.thresholdMultiplier, 1),
  }
}

/** Map a composite score onto a direction using the given thresholds. */
export function decideDirection(
  score: number,
  thresholds: { long: number; short: number } = config.thresholds,
): SignalDirection {
  if (score >= thresholds.long) return 'LONG'
  if (score <= thresholds.short) return 'SHORT'
  return 'NEUTRAL'
}

/**
 * Run the full pipeline over a candle series and produce one `Signal`.
 *
 * Pure function — no I/O — which is what lets the backtester reuse the exact
 * same logic that runs live.
 */
export function generateSignal(candles: Candle[], ctx: SignalContext = {}): Signal {
  const bundle = computeIndicators(candles)
  const { composite, indicators, regime, confluence, reasons } = scoreIndicators(bundle)

  const last = candles[candles.length - 1]
  const price = ctx.price ?? last?.close ?? 0
  const timeframe = ctx.timeframe ?? config.timeframe

  // ATR makes the bar for a signal higher when volatility is elevated.
  const thresholdsUsed = effectiveThresholds(regime)
  const direction = decideDirection(composite, thresholdsUsed)

  // Determine appropriate higher timeframe filter (15m for 1m scalp, 1h for 15m, 4h/1d for swing)
  const defaultMacroTf =
    timeframe === '1m' || timeframe === '3m' || timeframe === '5m'
      ? '15m'
      : timeframe === '1h' || timeframe === '2h'
      ? '4h'
      : timeframe === '4h'
      ? '1d'
      : '1h'
  const macroTf = ctx.macroTimeframe ?? defaultMacroTf

  // Macro Trend Filter
  const macroTrend = computeMacroTrend(ctx.macroCandles, direction, macroTf)

  // Compute Support / Resistance and Pivot Levels
  const supportResistance = candles.length >= 10 ? computeSupportResistance(candles, price) : undefined
  const bollingerPercentB = bundle.bollinger?.percentB ?? null
  const bollingerSqueeze = bundle.bollinger?.squeeze ?? null
  const emaFast = bundle.emaTrend?.emaFast ?? null
  const emaDeviationPct = emaFast && emaFast > 0 ? (price - emaFast) / emaFast : null
  const rvol = bundle.volume?.rvol ?? bundle.volume?.volumeRatio ?? null
  const activeSymbol = ctx.symbol ?? config.symbol
  const category = getCoinCategory(activeSymbol)

  // Concrete, actionable levels — including the trend gate that refuses to buy
  // into a confirmed downtrend, anti-chasing, BTC regime gate, and category targets.
  const plan = buildTradePlan({
    direction,
    price,
    score: composite,
    regime,
    confluence,
    trend: trendRead(bundle),
    patternScore: bundle.patterns?.score,
    patternNames: bundle.patterns?.patterns.map((p) => p.label) ?? [],
    rsiValue: bundle.rsi?.value ?? null,
    bollingerPercentB,
    bollingerSqueeze,
    rvol,
    btcRegime: ctx.btcRegime,
    category,
    symbol: activeSymbol,
    emaDeviationPct,
    supertrend: bundle.supertrend,
    macroTrend,
    reversalScalpMode: ctx.reversalScalpMode ?? config.exchange.reversalScalpMode,
    timeframe,
    supportResistance,
  })

  const summary: string[] = []
  if (direction === 'LONG') {
    summary.push(`Bullish setup — composite ${composite} ≥ ${thresholdsUsed.long}`)
  } else if (direction === 'SHORT') {
    summary.push(`Bearish setup — composite ${composite} ≤ ${thresholdsUsed.short}`)
  } else {
    summary.push(
      `No edge — composite ${composite} inside ${thresholdsUsed.short}…${thresholdsUsed.long}`,
    )
  }
  if (rvol != null) {
    summary.push(`RVOL: ${rvol.toFixed(2)}x (${rvol >= 1.8 ? 'High Volume' : rvol < 0.8 ? 'Low Volume' : 'Normal'})`)
  }
  if (bollingerSqueeze) {
    summary.push('Volatility Squeeze: Coiling (Bandwidth compressed)')
  }
  if (ctx.btcRegime) {
    summary.push(`BTC Regime: ${ctx.btcRegime.detail}`)
  }
  if (macroTrend) {
    summary.push(`Macro (1h): ${macroTrend.detail} (${macroTrend.alignmentWithSignal})`)
  }
  if (supportResistance) {
    summary.push(`S/R: ${supportResistance.detail}`)
  }
  summary.push(...reasons)

  const dec = getPriceDecimals(price)

  return {
    symbol: activeSymbol,
    timeframe: ctx.timeframe ?? config.timeframe,
    direction,
    score: composite,
    confidence: round(Math.abs(composite), 1),
    price: round(price, dec),
    chainlinkPrice: ctx.chainlinkPrice ?? null,
    divergencePct: ctx.divergencePct ?? null,
    timestamp: ctx.timestamp ?? Date.now(),
    regime,
    confluence,
    thresholdsUsed,
    plan,
    indicators,
    macroTrend,
    supportResistance,
    rvol: rvol != null ? round(rvol, 2) : undefined,
    squeeze: bollingerSqueeze ?? false,
    btcRegime: ctx.btcRegime ?? undefined,
    category,
    reasons: summary,
  }
}

