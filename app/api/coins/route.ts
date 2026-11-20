import { NextResponse } from 'next/server'
import { TOP_COINS, DEFAULT_SYMBOL, buildCoinUniverse } from '@/lib/constants/coins'
import { fetchAllSpotUsdtTickers } from '@/lib/data/binance'

export const dynamic = 'force-dynamic'

/**
 * Returns the list of tradeable coins (TOP_COINS + dynamically discovered live Binance USDT gainers).
 * Fetches 24h ticker prices from Binance for quick display.
 */
export async function GET() {
  try {
    const symbolsToFetch = TOP_COINS.map((c) => c.symbol)
    const tickers = await fetchAllSpotUsdtTickers(symbolsToFetch)
    const universe = buildCoinUniverse(Object.keys(tickers))

    const coins = universe.map((c) => ({
      ...c,
      price: tickers[c.symbol]?.price ?? null,
      change24h: tickers[c.symbol]?.change24h ?? null,
    }))

    return NextResponse.json({
      defaultSymbol: DEFAULT_SYMBOL,
      coins,
    })
  } catch {
    return NextResponse.json(
      { defaultSymbol: DEFAULT_SYMBOL, coins: TOP_COINS },
      { status: 200 },
    )
  }
}
