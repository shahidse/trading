import { TOP_COINS, buildCoinUniverse, type CoinInfo } from '@/lib/constants/coins'
import { fetchAllSpotUsdtTickers } from './binance'
import { round } from '@/lib/utils'

export type ScannedHotCoin = {
  symbol: string
  base: string
  name: string
  category: CoinInfo['category']
  price: number
  change24h: number
  quoteVolume: number // 24h volume in USD
  high24h: number
  low24h: number
  rangePositionPct: number // 0% = at 24h low, 100% = at 24h high (breakout zone)
  volatilityPct: number
  heatScore: number // 0 - 100 pump/breakout probability
  signalType: 'BREAKOUT_IMMINENT' | 'MOMENTUM_SURGE' | 'PRE_PUMP_ACCUMULATION' | 'PULLBACK_BOUNCE' | 'NEUTRAL'
  signalHeadline: string
  predictedUpsidePct: number
  predictedUpsideMaxPct: number
  entryPrice: number
  stopLossPrice: number
  stopLossPct: number
  takeProfitPrice: number
  takeProfitPriceHigh: number
  riskRewardRatio: number
  targetPrice: number
  targetPriceHigh: number
  expectedPumpTime: string
  pumpTimeframeShort: string
  pumpWindow: 'IMMINENT_15M' | 'SHORT_TERM_1H' | 'ACCUMULATION_4H' | 'SWING_24H'
  expectedGainPer1k: number
  expectedGainMaxPer1k: number
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH'
  rank: number
  rvolEstimate?: number
  isSqueezeCoil?: boolean
}

export type ScannerResult = {
  timestamp: number
  btcMarketBias?: 'bullish' | 'bearish' | 'neutral'
  btcChange24h?: number
  allCoins: ScannedHotCoin[]
  hotCoins: ScannedHotCoin[]
  topGainers: ScannedHotCoin[]
  breakoutWatchlist: ScannedHotCoin[]
  prePumpWatchlist: ScannedHotCoin[]
  pullbackWatchlist: ScannedHotCoin[]
}

/**
 * Algorithmic Breakout & Hot Coin Screener.
 *
 * Scans liquid altcoins, memes, AI tokens, and Layer 1s to detect:
 * 1. Volume surges and whale accumulation
 * 2. Range compression breaking into expansion (24h High sweeps)
 * 3. Relative momentum outperforming BTC/ETH
 */
export async function scanHotCoins(): Promise<ScannerResult> {
  const seedSymbols = TOP_COINS.map((c) => c.symbol)
  const tickers = await fetchAllSpotUsdtTickers(seedSymbols)
  const coinUniverse = buildCoinUniverse(Object.keys(tickers))

  const btcTicker = tickers['BTC/USDT']
  const btcChange24h = btcTicker?.change24h ?? 0
  const btcMarketBias: 'bullish' | 'bearish' | 'neutral' =
    btcChange24h <= -3.0 ? 'bearish' : btcChange24h >= 2.0 ? 'bullish' : 'neutral'

  const scanned: ScannedHotCoin[] = []

  for (const coin of coinUniverse) {
    const t = tickers[coin.symbol]
    if (!t || !t.price || t.price <= 0) continue

    const price = t.price
    const change24h = t.change24h
    const quoteVolume = t.quoteVolume ?? 0
    const high = t.high && t.high > 0 ? t.high : price * 1.02
    const low = t.low && t.low > 0 ? t.low : price * 0.98
    const vwap = t.vwap && t.vwap > 0 ? t.vwap : (high + low + price) / 3
    const tradeCount = t.tradeCount ?? 0

    const range = high - low
    const rangePositionPct = range > 0 ? round(((price - low) / range) * 100, 1) : 50
    const volatilityPct = low > 0 ? round(((high - low) / low) * 100, 2) : 0
    const vwapDiffPct = vwap > 0 ? round(((price - vwap) / vwap) * 100, 2) : 0
    const rvolEstimate =
      quoteVolume > 0 && volatilityPct > 0
        ? round(Math.min(Math.max((quoteVolume / 10_000_000) * (1 + Math.max(vwapDiffPct, 0) * 0.25), 0.6), 4.5), 2)
        : 1.0

    // Volatility Squeeze / Range Compression detection (expanded to catch mid-cap $2.5M+ coils):
    const isSqueezeCoil =
      volatilityPct <= 4.8 &&
      quoteVolume >= 2_500_000 &&
      Math.abs(change24h) <= 4.0 &&
      rangePositionPct >= 55 &&
      vwapDiffPct >= -0.3

    // Heat & Breakout Probability Algorithm:
    // 1. Proximity to 24h High & Closing Strength (0 - 35 pts) - pressing resistance without upper-wick rejection
    let rangeScore = 0
    if (rangePositionPct >= 90) rangeScore = 35
    else if (rangePositionPct >= 82) rangeScore = 30
    else if (rangePositionPct >= 72) rangeScore = 22
    else if (rangePositionPct >= 60) rangeScore = 14
    else if (rangePositionPct <= 30 && change24h > -5) rangeScore = 15 // Squeeze at support

    if (isSqueezeCoil) rangeScore += 10

    // 2. Momentum, Early Breakout Ignition & VWAP Pressure (0 - 38 pts)
    // Early breakout ignition (+2.5% to +15% with price above 24h VWAP) scores highest
    let momentumScore = 0
    if (change24h >= 2.5 && change24h <= 15) {
      momentumScore = 35 // Early-to-mid breakout sweet spot (before exhaustion)
    } else if (change24h > 15 && change24h <= 28) {
      momentumScore = 27 // Active gainer in flight
    } else if (change24h > 28) {
      momentumScore = 14 // Overextended exhaustion risk
    } else if (change24h >= 0 && change24h < 2.5) {
      momentumScore = 22 // Pre-breakout coil
    } else if (change24h < -8 && rangePositionPct <= 25) {
      momentumScore = 14 // Oversold potential bounce
    }

    // VWAP Accumulation vs Post-Pump Distribution Filter:
    let vwapScore = 0
    if (vwapDiffPct >= 0.5 && vwapDiffPct <= 7.5 && rangePositionPct >= 70) {
      // Price trading above 24h volume-weighted average price = active net buying right now
      vwapScore = 10
    } else if (vwapDiffPct < -0.6 && change24h > 3) {
      // Price dumped below 24h VWAP despite positive 24h change = old pump fading (bull trap!)
      vwapScore = -14
    }

    // Upper-Wick Rejection Penalty: coin spiked earlier and lost >45% of its 24h range
    const upperWickPenalty =
      volatilityPct >= 6 && rangePositionPct < 55 && change24h > 2 ? 10 : 0

    // 3. Calibrated Liquidity & Order-Flow Intensity (0 - 25 pts)
    // Removes mega-cap ($150M) bias so $2.5M-$60M high-velocity altcoins can rank #1 when breaking out
    let volumeScore = 8
    const highTradeIntensity = tradeCount >= 25_000 || (quoteVolume >= 3_000_000 && rangePositionPct >= 80)
    if (quoteVolume >= 12_000_000 && quoteVolume <= 120_000_000) {
      volumeScore = 24 // Prime mid-cap gainer liquidity zone
    } else if (quoteVolume > 120_000_000) {
      volumeScore = coin.category === 'Major' && volatilityPct < 3.0 ? 17 : 23
    } else if (quoteVolume >= 3_000_000) {
      volumeScore = highTradeIntensity ? 22 : 19
    } else if (quoteVolume >= 1_200_000) {
      volumeScore = highTradeIntensity ? 17 : 13
    }

    // Category bonus: High-beta altcoins, AI, Layer 1/2, DeFi, and Memes move fastest on Binance Gainers
    let categoryBonus = 0
    if (coin.category === 'Meme' || coin.category === 'AI / Data') categoryBonus = 5
    else if (coin.category === 'Layer 1' || coin.category === 'Layer 2' || coin.category === 'DeFi') categoryBonus = 3

    // BTC Dump Penalty for Altcoins:
    let btcPenalty = 0
    if (btcMarketBias === 'bearish' && coin.category !== 'Major' && rangePositionPct >= 80) {
      btcPenalty = 12 // Suppress high-range breakout chasing during BTC dump
    }

    const rawHeat =
      rangeScore +
      momentumScore +
      vwapScore +
      volumeScore +
      categoryBonus -
      upperWickPenalty -
      btcPenalty
    const heatScore = Math.min(Math.max(rawHeat, 10), 99)

    // Determine Signal Archetype
    let signalType: ScannedHotCoin['signalType'] = 'NEUTRAL'
    let signalHeadline = 'Consolidating in range'

    if (rangePositionPct >= 76 && change24h >= 1.8 && vwapDiffPct >= 0 && heatScore >= 68) {
      signalType = 'BREAKOUT_IMMINENT'
      signalHeadline = `Pressing 24h High ($${high}) · +${vwapDiffPct}% above 24h VWAP`
    } else if (change24h >= 4.5 && vwapDiffPct >= -0.2 && heatScore >= 65) {
      signalType = 'MOMENTUM_SURGE'
      signalHeadline = `Strong gainer momentum (+${round(change24h, 1)}% 24h, holding above VWAP)`
    } else if (isSqueezeCoil && heatScore >= 55) {
      signalType = 'PRE_PUMP_ACCUMULATION'
      signalHeadline = '🌀 Volatility Squeeze Coil: Tight range pressing resistance before expansion'
    } else if (quoteVolume >= 2_500_000 && rangePositionPct >= 45 && rangePositionPct <= 78 && change24h >= -2.5 && change24h <= 4.5 && vwapDiffPct >= -0.4) {
      signalType = 'PRE_PUMP_ACCUMULATION'
      signalHeadline = 'Quiet smart-money accumulation holding above 24h VWAP'
    } else if (change24h <= -3.5 && rangePositionPct <= 25) {
      signalType = 'PULLBACK_BOUNCE'
      signalHeadline = 'Deep oversold dip test'
    }

    // 4. Calculate "How Much to Pump" (Target Expansion & Upside)
    let minUpside = 3.5
    let maxMultiplier = 1.6

    if (coin.category === 'Meme' || coin.category === 'Fan Token') {
      minUpside = 6.0
      maxMultiplier = 2.2
    } else if (coin.category === 'AI / Data' || coin.category === 'Layer 2' || coin.category === 'DeFi') {
      minUpside = 4.5
      maxMultiplier = 1.8
    } else if (coin.category === 'Major') {
      minUpside = 2.0
      maxMultiplier = 1.35
    }

    let predictedUpsidePct = round(Math.max(volatilityPct * 0.6, minUpside), 1)
    if (signalType === 'BREAKOUT_IMMINENT') {
      predictedUpsidePct = round(Math.max(volatilityPct * 0.75, minUpside * 1.3), 1)
    } else if (signalType === 'MOMENTUM_SURGE') {
      predictedUpsidePct = round(Math.max(volatilityPct * 0.65, minUpside * 1.15), 1)
    } else if (signalType === 'PRE_PUMP_ACCUMULATION') {
      predictedUpsidePct = round(Math.max(volatilityPct * 0.9, minUpside * 1.4), 1)
    } else if (signalType === 'PULLBACK_BOUNCE') {
      predictedUpsidePct = round(Math.max(Math.abs(change24h) * 0.65, minUpside), 1)
    }

    const predictedUpsideMaxPct = round(predictedUpsidePct * maxMultiplier, 1)

    // Calculate Entry, Stop Loss, and Take Profit (Exit) Levels
    const decimals = price < 0.0001 ? 8 : price < 0.01 ? 6 : price < 1 ? 4 : 2
    const entryPrice = round(price, decimals)

    let stopLossPct = 2.0
    if (signalType === 'BREAKOUT_IMMINENT') {
      stopLossPct = round(Math.min(Math.max(volatilityPct * 0.35, 1.8), 4.0), 1)
    } else if (signalType === 'PULLBACK_BOUNCE') {
      const distToLowPct = low > 0 ? ((price - low) / price) * 100 : 2.0
      stopLossPct = round(Math.min(Math.max(distToLowPct + 1.2, 1.5), 4.5), 1)
    } else if (signalType === 'PRE_PUMP_ACCUMULATION') {
      const distToLowPct = low > 0 ? ((price - low) / price) * 100 : 2.0
      stopLossPct = round(Math.min(Math.max(distToLowPct + 1.0, 1.5), 4.0), 1)
    } else {
      stopLossPct = round(Math.min(Math.max(volatilityPct * 0.4, 2.0), 4.5), 1)
    }

    const stopLossPrice = round(price * (1 - stopLossPct / 100), decimals)
    const targetPrice = round(price * (1 + predictedUpsidePct / 100), decimals)
    const targetPriceHigh = round(price * (1 + predictedUpsideMaxPct / 100), decimals)
    const riskRewardRatio = round(predictedUpsidePct / Math.max(stopLossPct, 0.5), 2)

    const expectedGainPer1k = round(1000 * (predictedUpsidePct / 100), 1)
    const expectedGainMaxPer1k = round(1000 * (predictedUpsideMaxPct / 100), 1)

    // 5. Calculate "When Expected to Pump" (Timing Window)
    let expectedPumpTime = '6h – 24h (Range Bound)'
    let pumpTimeframeShort = '6h – 24h'
    let pumpWindow: ScannedHotCoin['pumpWindow'] = 'SWING_24H'

    if (signalType === 'BREAKOUT_IMMINENT' && rangePositionPct >= 85) {
      expectedPumpTime = '⚡ Next 15m – 45m (Breakout Testing)'
      pumpTimeframeShort = '15m – 45m'
      pumpWindow = 'IMMINENT_15M'
    } else if (signalType === 'BREAKOUT_IMMINENT') {
      expectedPumpTime = '⚡ 30m – 1.5h (Resistance Press)'
      pumpTimeframeShort = '30m – 1.5h'
      pumpWindow = 'IMMINENT_15M'
    } else if (signalType === 'MOMENTUM_SURGE') {
      expectedPumpTime = '🚀 1h – 3h (Momentum Expansion)'
      pumpTimeframeShort = '1h – 3h'
      pumpWindow = 'SHORT_TERM_1H'
    } else if (signalType === 'PULLBACK_BOUNCE') {
      expectedPumpTime = '🔄 1h – 4h (Support Dip Bounce)'
      pumpTimeframeShort = '1h – 4h'
      pumpWindow = 'SHORT_TERM_1H'
    } else if (signalType === 'PRE_PUMP_ACCUMULATION') {
      expectedPumpTime = '💎 3h – 8h (Whale Accumulation)'
      pumpTimeframeShort = '3h – 8h'
      pumpWindow = 'ACCUMULATION_4H'
    }

    const riskLevel: ScannedHotCoin['riskLevel'] =
      coin.category === 'Meme' || volatilityPct > 15
        ? 'HIGH'
        : coin.category === 'Major'
        ? 'LOW'
        : 'MEDIUM'

    scanned.push({
      symbol: coin.symbol,
      base: coin.base,
      name: coin.name,
      category: coin.category,
      price: entryPrice,
      change24h: round(change24h, 2),
      quoteVolume: round(quoteVolume, 0),
      high24h: round(high, decimals),
      low24h: round(low, decimals),
      rangePositionPct,
      volatilityPct,
      heatScore,
      signalType,
      signalHeadline,
      predictedUpsidePct,
      predictedUpsideMaxPct,
      entryPrice,
      stopLossPrice,
      stopLossPct,
      takeProfitPrice: targetPrice,
      takeProfitPriceHigh: targetPriceHigh,
      riskRewardRatio,
      targetPrice,
      targetPriceHigh,
      expectedPumpTime,
      pumpTimeframeShort,
      pumpWindow,
      expectedGainPer1k,
      expectedGainMaxPer1k,
      riskLevel,
      rank: 0,
      rvolEstimate,
      isSqueezeCoil,
    })
  }

  // Sort strictly by highest pump probability descending:
  // 1. Heat Score (0-100)
  // 2. Proximity to 24h High (pressing breakout resistance)
  // 3. 24h Quote Volume (whale liquidity)
  scanned.sort((a, b) => {
    if (b.heatScore !== a.heatScore) return b.heatScore - a.heatScore
    if (b.rangePositionPct !== a.rangePositionPct) return b.rangePositionPct - a.rangePositionPct
    return b.quoteVolume - a.quoteVolume
  })

  scanned.forEach((c, idx) => {
    c.rank = idx + 1
  })

  const topGainers = [...scanned].sort((a, b) => b.change24h - a.change24h)
  const breakoutWatchlist = scanned
    .filter((c) => c.signalType === 'BREAKOUT_IMMINENT' || c.signalType === 'MOMENTUM_SURGE')
    .sort((a, b) => b.heatScore - a.heatScore || b.rangePositionPct - a.rangePositionPct || b.quoteVolume - a.quoteVolume)
  const prePumpWatchlist = scanned
    .filter((c) => c.signalType === 'PRE_PUMP_ACCUMULATION')
    .sort((a, b) => b.heatScore - a.heatScore || b.quoteVolume - a.quoteVolume)
  const pullbackWatchlist = scanned
    .filter((c) => c.signalType === 'PULLBACK_BOUNCE')
    .sort((a, b) => b.heatScore - a.heatScore || b.quoteVolume - a.quoteVolume)

  return {
    timestamp: Date.now(),
    btcMarketBias,
    btcChange24h: round(btcChange24h, 2),
    allCoins: scanned,
    hotCoins: scanned,
    topGainers,
    breakoutWatchlist,
    prePumpWatchlist,
    pullbackWatchlist,
  }
}
