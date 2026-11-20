import { binance, type Exchange, type OHLCV, kraken } from 'ccxt'
import { config } from '@/lib/config'
import type { Candle } from '@/lib/types'
import { normalizeSymbol } from '@/lib/constants/coins'

let client: Exchange | null = null
let fallbackExchange: Exchange | null = null

function getClient(): Exchange {
  if (!client) {
    client = new binance({
      enableRateLimit: true,
      options: { defaultType: 'spot', fetchMarkets: ['spot'], fetchCurrencies: false },
      urls: {
        api: {
          public: 'https://data-api.binance.vision/api/v3',
        },
      },
    })
    const proxy = process.env.BINANCE_PROXY_URL ?? process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY
    if (proxy) {
      client.httpsProxy = proxy
    }
  }
  return client
}

function getFallbackExchange(): Exchange {
  if (!fallbackExchange) {
    fallbackExchange = new kraken({
      enableRateLimit: true,
    })
  }
  return fallbackExchange
}

/** Binance caps a single klines request at 1000 bars. */
const MAX_PER_REQUEST = 1000

function toCandles(rows: OHLCV[]): Candle[] {
  return rows.map((row) => ({
    time: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5] ?? 0),
  }))
}

function timeframeMs(exchange: Exchange, timeframe: string): number {
  const seconds = Number(exchange.parseTimeframe(timeframe))
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 900) * 1000
}

/**
 * Fetch OHLCV candles (oldest → newest) for the configured market.
 *
 * Binance silently caps a single request at 1000 candles, so anything larger is
 * paginated forward from the earliest bar we need. Without this, backtests
 * asking for 5000 candles would quietly run on 1000.
 */
function isGeoBlocked(err: unknown): boolean {
  if (!err) return false
  const msg = String((err as Error)?.message || err).toLowerCase()
  return msg.includes('451') || msg.includes('restricted location') || msg.includes('unavailable for legal reasons')
}

export async function fetchCandles(
  symbol: string = config.symbol,
  timeframe: string = config.timeframe,
  limit: number = config.candleLimit,
): Promise<Candle[]> {
  const normSymbol = normalizeSymbol(symbol)
  try {
    const exchange = getClient()

    if (limit <= MAX_PER_REQUEST) {
      return toCandles(await exchange.fetchOHLCV(normSymbol, timeframe, undefined, limit))
    }

    const step = timeframeMs(exchange, timeframe)
    const collected = new Map<number, OHLCV>()
    let since = Date.now() - limit * step

    while (collected.size < limit) {
      const batch: OHLCV[] = await exchange.fetchOHLCV(normSymbol, timeframe, since, MAX_PER_REQUEST)
      if (batch.length === 0) break

      for (const row of batch) collected.set(Number(row[0]), row)

      const lastTime = Number(batch[batch.length - 1][0])
      const next = lastTime + step
      if (next <= since) break // no forward progress — bail out
      since = next
      if (since > Date.now()) break
    }

    return toCandles(
      Array.from(collected.values())
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .slice(-limit),
    )
  } catch (error) {
    if (isGeoBlocked(error)) {
      console.warn('Binance geo-restricted (451). Falling back to Kraken market data...')
      const fallback = getFallbackExchange()
      const candles = await fallback.fetchOHLCV(normSymbol, timeframe, undefined, Math.min(limit, 720))
      return toCandles(candles)
    }
    throw error
  }
}

/** Latest traded price for the configured market. */
export async function fetchLastPrice(symbol: string = config.symbol): Promise<number> {
  const normSymbol = normalizeSymbol(symbol)
  try {
    const exchange = getClient()
    const ticker = await exchange.fetchTicker(normSymbol)
    const price = ticker.last ?? ticker.close

    if (typeof price !== 'number' || !Number.isFinite(price)) {
      throw new Error(`No price available for ${symbol}`)
    }
    return price
  } catch (error) {
    if (isGeoBlocked(error)) {
      console.warn('Binance geo-restricted (451). Falling back to Kraken ticker...')
      const fallback = getFallbackExchange()
      const ticker = await fallback.fetchTicker(normSymbol)
      const price = ticker.last ?? ticker.close
      if (typeof price !== 'number' || !Number.isFinite(price)) {
        throw new Error(`No price available for ${symbol} on fallback exchange`)
      }
      return price
    }
    throw error
  }
}

export type OrderBookEntry = { price: number; quantity: number }

export type OrderBookSnapshot = {
  symbol: string
  bids: OrderBookEntry[]
  asks: OrderBookEntry[]
  spread: number
  spreadPct: number
  midPrice: number
  timestamp: number
}

/** Fetch top bids, asks, and depth from the order book. */
export async function fetchOrderBook(
  symbol: string = config.symbol,
  limit = 15,
): Promise<OrderBookSnapshot> {
  const normSymbol = normalizeSymbol(symbol)
  try {
    const exchange = getClient()
    const book = await exchange.fetchOrderBook(normSymbol, limit)

    const bids: OrderBookEntry[] = (book.bids || []).slice(0, limit).map(([p, q]) => ({
      price: Number(p),
      quantity: Number(q),
    }))
    const asks: OrderBookEntry[] = (book.asks || []).slice(0, limit).map(([p, q]) => ({
      price: Number(p),
      quantity: Number(q),
    }))

    const bestBid = bids[0]?.price ?? 0
    const bestAsk = asks[0]?.price ?? 0
    const spread = bestAsk > bestBid ? bestAsk - bestBid : 0
    const midPrice = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk
    const spreadPct = midPrice > 0 ? (spread / midPrice) * 100 : 0

    return {
      symbol,
      bids,
      asks,
      spread: Number(spread.toFixed(2)),
      spreadPct: Number(spreadPct.toFixed(4)),
      midPrice: Number(midPrice.toFixed(2)),
      timestamp: book.timestamp ?? Date.now(),
    }
  } catch (error) {
    if (isGeoBlocked(error)) {
      const fallback = getFallbackExchange()
      const book = await fallback.fetchOrderBook(symbol, limit)
      const bids: OrderBookEntry[] = (book.bids || []).slice(0, limit).map(([p, q]) => ({
        price: Number(p),
        quantity: Number(q),
      }))
      const asks: OrderBookEntry[] = (book.asks || []).slice(0, limit).map(([p, q]) => ({
        price: Number(p),
        quantity: Number(q),
      }))
      const bestBid = bids[0]?.price ?? 0
      const bestAsk = asks[0]?.price ?? 0
      const spread = bestAsk > bestBid ? bestAsk - bestBid : 0
      const midPrice = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk
      const spreadPct = midPrice > 0 ? (spread / midPrice) * 100 : 0

      return {
        symbol,
        bids,
        asks,
        spread: Number(spread.toFixed(2)),
        spreadPct: Number(spreadPct.toFixed(4)),
        midPrice: Number(midPrice.toFixed(2)),
        timestamp: book.timestamp ?? Date.now(),
      }
    }
    throw error
  }
}

export type MiniTicker = {
  price: number
  change24h: number
  quoteVolume?: number
  high?: number
  low?: number
  vwap?: number
  open?: number
  bid?: number
  ask?: number
  tradeCount?: number
}

const EXCLUDED_SPOT_BASES = new Set([
  'USDC',
  'FDUSD',
  'TUSD',
  'USDP',
  'DAI',
  'BUSD',
  'USDE',
  'USD1',
  'USDT',
  'EUR',
  'EURI',
  'AEUR',
  'GBP',
  'AUD',
  'BRL',
  'TRY',
  'ZAR',
  'PAXG',
  'WBTC',
  'WBETH',
  'BETH',
  'UST',
  'USTC',
])

export function isEligibleDynamicUsdtPair(symbol: string): boolean {
  if (!symbol.endsWith('/USDT')) return false
  const [base, quote] = symbol.split('/')
  if (!base || quote !== 'USDT') return false
  if (EXCLUDED_SPOT_BASES.has(base)) return false
  if (
    base.endsWith('UP') ||
    base.endsWith('DOWN') ||
    base.endsWith('BULL') ||
    base.endsWith('BEAR')
  ) {
    return false
  }
  return true
}

function toMiniTicker(t: any): MiniTicker {
  const vwapRaw = Number(t.vwap ?? t.info?.weightedAvgPrice ?? 0)
  const openRaw = Number(t.open ?? t.info?.openPrice ?? 0)
  const bidRaw = Number(t.bid ?? t.info?.bidPrice ?? 0)
  const askRaw = Number(t.ask ?? t.info?.askPrice ?? 0)
  const countRaw = Number(t.info?.count ?? 0)
  return {
    price: Number(t.last ?? t.close ?? 0),
    change24h: Number(t.percentage ?? 0),
    quoteVolume: Number(t.quoteVolume ?? 0),
    high: Number(t.high ?? 0),
    low: Number(t.low ?? 0),
    vwap: vwapRaw > 0 ? vwapRaw : undefined,
    open: openRaw > 0 ? openRaw : undefined,
    bid: bidRaw > 0 ? bidRaw : undefined,
    ask: askRaw > 0 ? askRaw : undefined,
    tradeCount: countRaw > 0 ? countRaw : undefined,
  }
}

let cachedSpotUsdtTickers: { data: Record<string, MiniTicker>; expiresAt: number } | null = null
const TICKER_CACHE_TTL_MS = 15_000

/**
 * Fast direct fetch of all Binance 24hr spot tickers without CCXT's heavy `exchangeInfo`
 * round-trip. Cached in-memory for 15s so scanner, predictor, and /api/coins share it.
 */
async function fetchBinance24hrTickersFast(): Promise<Record<string, MiniTicker> | null> {
  const now = Date.now()
  if (cachedSpotUsdtTickers && now < cachedSpotUsdtTickers.expiresAt) {
    return cachedSpotUsdtTickers.data
  }

  const endpoints = [
    'https://data-api.binance.vision/api/v3/ticker/24hr',
    'https://api.binance.com/api/v3/ticker/24hr',
  ]

  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(7_000),
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) continue
      const rows = (await res.json()) as Array<Record<string, any>>
      if (!Array.isArray(rows) || rows.length === 0) continue

      const map: Record<string, MiniTicker> = {}
      for (const row of rows) {
        const rawSym = String(row.symbol ?? '')
        if (!rawSym.endsWith('USDT') || rawSym.length <= 4) continue
        const base = rawSym.slice(0, -4)
        const sym = `${base}/USDT`
        const price = Number(row.lastPrice ?? 0)
        if (!Number.isFinite(price) || price <= 0) continue

        const vwapRaw = Number(row.weightedAvgPrice ?? 0)
        const openRaw = Number(row.openPrice ?? 0)
        const bidRaw = Number(row.bidPrice ?? 0)
        const askRaw = Number(row.askPrice ?? 0)
        const countRaw = Number(row.count ?? 0)

        map[sym] = {
          price,
          change24h: Number(row.priceChangePercent ?? 0),
          quoteVolume: Number(row.quoteVolume ?? 0),
          high: Number(row.highPrice ?? 0),
          low: Number(row.lowPrice ?? 0),
          vwap: vwapRaw > 0 ? vwapRaw : undefined,
          open: openRaw > 0 ? openRaw : undefined,
          bid: bidRaw > 0 ? bidRaw : undefined,
          ask: askRaw > 0 ? askRaw : undefined,
          tradeCount: countRaw > 0 ? countRaw : undefined,
        }
      }

      if (Object.keys(map).length > 0) {
        cachedSpotUsdtTickers = { data: map, expiresAt: Date.now() + TICKER_CACHE_TTL_MS }
        return map
      }
    } catch {
      // try next endpoint
    }
  }

  return null
}

/**
 * Fetch all active Binance Spot USDT tickers (seed symbols + dynamically discovered
 * high-volume or top-gainer Binance USDT markets).
 */
export async function fetchAllSpotUsdtTickers(
  seedSymbols: string[] = [],
): Promise<Record<string, MiniTicker>> {
  const seedSet = new Set(seedSymbols.map((s) => normalizeSymbol(s)))

  const fastMap = await fetchBinance24hrTickersFast()
  if (fastMap) {
    const result: Record<string, MiniTicker> = {}
    for (const [sym, mini] of Object.entries(fastMap)) {
      const isSeed = seedSet.has(sym)
      if (!isSeed && !isEligibleDynamicUsdtPair(sym)) continue
      if (
        isSeed ||
        (mini.quoteVolume ?? 0) >= 1_200_000 ||
        mini.change24h >= 3.0
      ) {
        result[sym] = mini
      }
    }
    if (Object.keys(result).length > 0) return result
  }

  return fetchMultipleTickers(seedSymbols)
}

/** Fetch multiple coin tickers in batch. */
export async function fetchMultipleTickers(symbols: string[]): Promise<Record<string, MiniTicker>> {
  const normalizedSymbols = symbols.map((s) => normalizeSymbol(s))
  const wanted = new Set(normalizedSymbols)

  const fastMap = await fetchBinance24hrTickersFast()
  if (fastMap) {
    const result: Record<string, MiniTicker> = {}
    for (const [sym, mini] of Object.entries(fastMap)) {
      if (wanted.size === 0 || wanted.has(sym)) {
        result[sym] = mini
      }
    }
    if (Object.keys(result).length > 0) return result
  }

  const exchange = getClient()
  try {
    let raw: Record<string, any>
    try {
      raw = await exchange.fetchTickers(normalizedSymbols)
    } catch {
      try {
        await exchange.loadMarkets()
        const markets = exchange.markets ?? {}
        const validSymbols = normalizedSymbols.filter((s) => s in markets)
        raw = validSymbols.length > 0 ? await exchange.fetchTickers(validSymbols) : await exchange.fetchTickers()
      } catch {
        raw = await exchange.fetchTickers()
      }
    }

    const result: Record<string, MiniTicker> = {}
    for (const [sym, t] of Object.entries(raw)) {
      if (t && (wanted.size === 0 || wanted.has(sym))) {
        result[sym] = toMiniTicker(t)
      }
    }
    return result
  } catch (error) {
    if (isGeoBlocked(error)) {
      try {
        const fallback = getFallbackExchange()
        await fallback.loadMarkets()
        const fallbackMarkets = fallback.markets ?? {}
        const validFallback = symbols.filter((s) => s in fallbackMarkets)
        const raw = await fallback.fetchTickers(validFallback)
        const result: Record<string, MiniTicker> = {}
        for (const [sym, t] of Object.entries(raw)) {
          if (t) {
            result[sym] = toMiniTicker(t)
          }
        }
        return result
      } catch {
        return {}
      }
    }
    return {}
  }
}

