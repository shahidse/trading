import { config } from '@/lib/config'
import type { Candle, BtcRegimeInfo } from '@/lib/types'
import { round } from '@/lib/utils'
import { fetchCandles, fetchLastPrice } from './binance'
import { fetchChainlinkEthUsd, type ChainlinkPrice } from './chainlink'
import { EMA } from 'technicalindicators'

export type MarketSnapshot = {
  symbol: string
  timeframe: string
  macroTimeframe: string
  candles: Candle[]
  macroCandles?: Candle[]
  /** Exchange last price (Binance). */
  price: number
  /** Chainlink oracle reading, or null when unavailable. */
  chainlink: ChainlinkPrice | null
  /** Percentage gap between exchange and oracle price. */
  divergencePct: number | null
  /** Bitcoin market health context (for altcoins). */
  btcRegime?: BtcRegimeInfo | null
}

export type SnapshotOptions = {
  symbol?: string
  timeframe?: string
  limit?: number
  fetchMacro?: boolean
  fetchBtcRegime?: boolean
}

/** Pure evaluation of Bitcoin market health to protect altcoins from market-wide dumps. */
export function evaluateBtcRegime(
  btcCandles?: Candle[],
  btcPrice?: number | null,
  btcChange24h?: number | null,
): BtcRegimeInfo | null {
  if (!btcCandles || btcCandles.length < 20) {
    if (btcChange24h != null) {
      const verdict = btcChange24h <= -3.0 ? 'bearish' : btcChange24h >= 2.0 ? 'bullish' : 'neutral'
      return {
        verdict,
        change24h: round(btcChange24h, 2),
        price: btcPrice ?? null,
        detail: `BTC 24h change ${btcChange24h >= 0 ? '+' : ''}${btcChange24h.toFixed(2)}% (${verdict})`,
      }
    }
    return null
  }

  const closes = btcCandles.map((c) => c.close)
  const ema20Series = EMA.calculate({ period: 20, values: closes })
  const lastEma = ema20Series[ema20Series.length - 1]
  const lastClose = closes[closes.length - 1]
  const prevClose = closes[closes.length - 2]
  const twoBarsBack = closes[closes.length - 3] ?? prevClose

  const twoBarDropPct = twoBarsBack > 0 ? ((lastClose - twoBarsBack) / twoBarsBack) * 100 : 0
  const isBelowEma = lastEma != null && lastClose < lastEma
  const isDumping = twoBarDropPct <= -0.75 || (isBelowEma && twoBarDropPct <= -0.4)

  let verdict: BtcRegimeInfo['verdict'] = 'neutral'
  let detail = 'BTC trading stable'

  if (isDumping) {
    verdict = 'bearish'
    detail = `BTC dropping (${twoBarDropPct.toFixed(2)}% over 2 bars, below 20 EMA)`
  } else if (lastEma != null && lastClose > lastEma && twoBarDropPct >= 0.5) {
    verdict = 'bullish'
    detail = `BTC trending bullish above 20 EMA (+${twoBarDropPct.toFixed(2)}%)`
  } else if (btcChange24h != null && btcChange24h <= -3.5) {
    verdict = 'bearish'
    detail = `BTC down ${btcChange24h.toFixed(1)}% 24h`
  }

  return {
    verdict,
    change24h: btcChange24h != null ? round(btcChange24h, 2) : null,
    price: btcPrice ?? lastClose,
    detail,
  }
}

/** Determine higher-timeframe anchor for any trading timeframe. */
export function getMacroTimeframe(primaryTimeframe: string): string {
  switch (primaryTimeframe) {
    case '1m':
    case '3m':
    case '5m':
      return '15m'
    case '15m':
    case '30m':
      return '1h'
    case '1h':
    case '2h':
      return '4h'
    case '4h':
      return '1d'
    case '1d':
      return '1w'
    default:
      return '1h'
  }
}

/**
 * Aggregate market data for one analysis run.
 *
 * The exchange feed is required; the Chainlink oracle is best-effort and its
 * failure degrades gracefully to `chainlink: null` / `divergencePct: null`.
 */
export async function getMarketSnapshot(options: SnapshotOptions = {}): Promise<MarketSnapshot> {
  const symbol = options.symbol ?? config.symbol
  const timeframe = options.timeframe ?? config.timeframe
  const limit = options.limit ?? config.candleLimit
  const fetchMacro = options.fetchMacro ?? true
  const fetchBtc = options.fetchBtcRegime ?? true
  const macroTimeframe = getMacroTimeframe(timeframe)

  const isAltcoin = symbol !== 'BTC/USDT' && !symbol.startsWith('BTC/')

  const [candles, macroCandles, btcCandles, price, chainlink] = await Promise.all([
    fetchCandles(symbol, timeframe, limit),
    fetchMacro ? fetchCandles(symbol, macroTimeframe, 220).catch(() => []) : Promise.resolve([]),
    isAltcoin && fetchBtc ? fetchCandles('BTC/USDT', '15m', 35).catch(() => []) : Promise.resolve([]),
    fetchLastPrice(symbol),
    symbol === 'ETH/USDT' ? fetchChainlinkEthUsd().catch(() => null) : Promise.resolve(null),
  ])

  if (candles.length === 0) {
    throw new Error(`No candles returned for ${symbol} ${timeframe}`)
  }

  const btcRegime = isAltcoin && btcCandles.length > 0 ? evaluateBtcRegime(btcCandles) : null

  const divergencePct =
    chainlink && chainlink.price > 0
      ? round(((price - chainlink.price) / chainlink.price) * 100, 3)
      : null

  return {
    symbol,
    timeframe,
    macroTimeframe,
    candles,
    macroCandles: macroCandles.length > 0 ? macroCandles : undefined,
    price,
    chainlink,
    divergencePct,
    btcRegime,
  }
}
