// Side-effect import: completes `process.env` for CLI scripts too.
import '@/lib/env'

/**
 * Central configuration. Every tunable lives here and can be overridden with
 * environment variables (see .env.local.example).
 */

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback
  return value === 'true' || value === '1'
}

function cleanKey(value: string | undefined): string {
  if (!value) return ''
  let s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim()
  }
  return s
}

export const config = {
  symbol: process.env.BINANCE_SYMBOL ?? 'ETH/USDT',
  timeframe: process.env.CANDLE_INTERVAL ?? '15m',

  /** Candles requested per analysis. Ichimoku needs 52 + 26 = 78 minimum. */
  candleLimit: 300,

  thresholds: {
    // Tuned empirically: with a 4-indicator weighted composite, ±35 produces
    // almost no signals (the indicators cancel out). ±25 gives a usable flow.
    // See `npm run backtest` to re-tune.
    long: num(process.env.LONG_THRESHOLD, 25),
    short: num(process.env.SHORT_THRESHOLD, -25),
  },

  /**
   * Base weights for the directional indicators. Must sum to 1.
   *
   * These are *starting* weights: the ADX regime filter tilts them at runtime,
   * and they are renormalised over whichever indicators actually returned a
   * value. Validated with `npm run backtest`.
   */
  weights: {
    // trend-following
    ichimoku: 0.13,
    macd: 0.11,
    emaTrend: 0.1,
    supertrend: 0.1,
    // mean-reversion
    bollinger: 0.09,
    rsi: 0.09,
    stochRsi: 0.08,
    vwap: 0.09,
    // context / confirmation
    volume: 0.11,
    pattern: 0.1,
  },

  bollinger: { period: 20, stdDev: 2 },

  rsi: { period: 14 },

  macd: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },

  emaTrend: { fast: 20, mid: 50, slow: 200 },

  supertrend: {
    period: num(process.env.SUPERTREND_PERIOD, 10),
    multiplier: num(process.env.SUPERTREND_MULTIPLIER, 3.0),
  },

  stochRsi: { rsiPeriod: 14, stochasticPeriod: 14, kPeriod: 3, dPeriod: 3 },

  /** Rolling VWAP window. 96 × 15m = 24 hours. */
  vwap: { window: 96, deadband: 0.15 },

  volume: { lookback: 20, spikeRatio: 1.5 },

  /** ADX trend-strength regime that tilts trend vs mean-reversion weights. */
  regime: {
    period: 14,
    trendingThreshold: 25,
    rangingThreshold: 20,
    trendTilt: 1.5,
    meanReversionTilt: 0.5,
    rangingTrendTilt: 0.6,
    rangingMeanReversionTilt: 1.4,
  },

  /** ATR makes the decision threshold adaptive to volatility. */
  atr: {
    period: 14,
    adaptive: true,
    minMultiplier: 0.8,
    maxMultiplier: 1.4,
  },

  /** Confluence: reward agreement between indicators, dampen conflict. */
  confluence: {
    agreeThreshold: 15,
    strongAgreementCount: 5,
    conflictDampenCount: 3,
    agreementBoost: 1.15,
    conflictDampen: 0.7,
  },

  /**
   * Trade plan: converts a signal into entry / stop-loss / take-profit levels.
   *
   * The stop sits `stopAtrMultiple` × ATR away from entry, and the target is a
   * multiple of that risk, so the reward-to-risk ratio is explicit rather than
   * arbitrary.
   */
  trade: {
    /**
     * Stop distance in multiples of ATR (default 2.0 for 15m intraday).
     */
    stopAtrMultiple: num(process.env.STOP_ATR_MULTIPLE, 2.0),
    /** Primary Take Profit multiple (1.8R for realistic 15m target reaching). */
    rewardMultiple: num(process.env.REWARD_MULTIPLE, 1.8),
    /** Tier 1 Take Profit multiple (1.0R) where stop ratchets to breakeven. */
    tp1RewardMultiple: num(process.env.TP1_REWARD_MULTIPLE, 1.0),
    /** Refuse LONG entries when the trend group is confirmed bearish. */
    blockCounterTrend: true,
  },

  /** Anti-chasing & pullback filter to avoid buying impulse tops */
  chase: {
    maxRsi: num(process.env.MAX_ENTRY_RSI, 65),
    maxBollingerB: num(process.env.MAX_BOLLINGER_B, 0.90),
    maxEmaFastDeviationPct: num(process.env.MAX_EMA_DEV_PCT, 2.0),
  },

  ichimoku: {
    conversionPeriod: 9,
    basePeriod: 26,
    spanPeriod: 52,
    displacement: 26,
  },

  chainlink: {
    // Public endpoints come and go — override with ETH_RPC_URL (Alchemy/Infura)
    // for anything beyond local use. `npm run check-oracle` verifies this.
    rpcUrl: process.env.ETH_RPC_URL ?? 'https://ethereum-rpc.publicnode.com',
    /** Chainlink ETH/USD aggregator proxy on Ethereum mainnet. */
    feed:
      process.env.CHAINLINK_ETH_USD_FEED ??
      '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
  },

  email: {
    apiKey: process.env.RESEND_API_KEY ?? '',
    from: process.env.ALERT_EMAIL_FROM ?? 'onboarding@resend.dev',
    to: process.env.ALERT_EMAIL_TO ?? '',
  },

  telegram: {
    /** Bot token from @BotFather. */
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
    /** Target chat / channel / group id. */
    chatId: process.env.TELEGRAM_CHAT_ID ?? '',
  },

  binanceSquare: {
    /** Binance Square Creator OpenAPI key. */
    apiKey: cleanKey(
      process.env.BINANCE_SQUARE_OPENAPI_KEY ??
      process.env.BINANCE_SQUARE_API_KEY
    ),
    /** Auto-publish signals to Binance Square (default: false, only on manual button clicks unless enabled). */
    autoPost: bool(process.env.BINANCE_SQUARE_AUTO_POST, false),
    /** Tokens allowed to auto-publish (e.g. 'ETH,BTC,SOL' or '*' for all). */
    allowedTokens: (process.env.BINANCE_SQUARE_AUTO_POST_TOKENS ?? process.env.SQUARE_AUTO_POST_TOKENS ?? 'ETH,BTC,SOL')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
    /** Maximum daily automated posts per token. */
    maxDailyPostsPerToken: Math.max(
      1,
      num(
        process.env.BINANCE_SQUARE_MAX_POSTS_PER_TOKEN ??
          process.env.SQUARE_MAX_POSTS_PER_TOKEN_PER_DAY,
        2
      )
    ),
  },

  /**
   * Automatic order placement.
   *
   * Every switch defaults to the safe side — trading OFF, dry-run ON, testnet ON
   * — so the app sends nothing until it is deliberately armed from /settings.
   */
  exchange: {
    /** Target spot exchange ('binance' | 'bybit' | 'okx' | 'bitget'). */
    exchangeId: (process.env.EXCHANGE_ID ?? 'binance') as 'binance' | 'bybit' | 'okx' | 'bitget',
    /** Master arm switch. */
    enabled: bool(process.env.TRADING_ENABLED ?? process.env.AUTO_TRADE_ENABLED, false),
    /** Immediate halt, checked before every order. */
    killSwitch: bool(process.env.TRADING_KILL_SWITCH, false),
    /** Log the intended order instead of sending it. */
    dryRun: bool(process.env.TRADING_DRY_RUN ?? process.env.DRY_RUN, true),
    /** Spot Testnet / Sandbox (fake funds) rather than mainnet. */
    testnet: bool(process.env.EXCHANGE_TESTNET ?? process.env.BINANCE_TESTNET, true),
    apiKey: cleanKey(
      process.env.EXCHANGE_API_KEY ??
      process.env.BINANCE_API_KEY ??
      process.env.BINANCE_KEY ??
      process.env.BINANCE_APIKEY
    ),
    secret: cleanKey(
      process.env.EXCHANGE_SECRET ??
      process.env.BINANCE_SECRET ??
      process.env.BINANCE_API_SECRET ??
      process.env.BINANCE_SECRET_KEY
    ),
    /** Optional API passphrase for OKX / Bitget. */
    password: cleanKey(
      process.env.EXCHANGE_PASSWORD ??
      process.env.OKX_PASSPHRASE ??
      process.env.BITGET_PASSPHRASE
    ),
    /** Broker / Referral partner ID for automated fee rebates (30%-40%). */
    brokerId: cleanKey(
      process.env.EXCHANGE_BROKER_ID ??
      process.env.BINANCE_BROKER_ID ??
      'x-ETHBOT'
    ),
    /** Fixed notional per entry, in quote currency. */
    notionalUsd: num(process.env.TRADE_NOTIONAL_USD, 100),
    /** Hard cap — refuse any single order above this. */
    maxNotionalUsd: num(process.env.MAX_NOTIONAL_USD, 100),
    /** Rolling 24h realised-loss limit; breaching it pauses trading. */
    dailyLossLimitUsd: num(process.env.DAILY_LOSS_LIMIT_USD, 50),
    /** Max trades allowed per 24h window (default 5 for active day trading). */
    maxDailyTrades: num(process.env.MAX_DAILY_TRADES, 5),
    /** Automatically attach Binance native OCO bracket (SL + TP) on BUY orders. */
    useOcoBracket: bool(process.env.USE_OCO_BRACKET, true),
    /** Reversal scalping mode: allows BUY on strong bullish candle patterns / oversold bounce even in downtrends (default: false). */
    reversalScalpMode: bool(process.env.REVERSAL_SCALP_MODE, false),
    /** Informational target profit goal per trade in USDT (e.g. 3 or 5 USDT). */
    targetProfitUsd: num(process.env.TARGET_PROFIT_USD, 5),
    /** Investment budget used for target profit goal calculations (defaults to notionalUsd). */
    targetProfitInvestmentUsd: num(process.env.TARGET_PROFIT_INVESTMENT_USD, num(process.env.TRADE_NOTIONAL_USD, 100)),
    /** Target profit calculation mode: 'fixed-investment' (solve TP/SL) or 'signal-targets' (solve required capital). */
    targetProfitMode: (
      process.env.TARGET_PROFIT_MODE === 'signal-targets' ? 'signal-targets' : 'fixed-investment'
    ) as 'fixed-investment' | 'signal-targets',
    /** Reward:Risk ratio used to derive Stop Loss for fixed-investment USDT profit goal (default 2.0). */
    targetProfitRiskReward: num(process.env.TARGET_PROFIT_RR, 2.0),
    /** Whether to factor 0.2% round-trip Binance spot fees into USDT profit goal calculations. */
    targetProfitIncludeFees: bool(process.env.TARGET_PROFIT_INCLUDE_FEES, false),
  },

  /** Broker partner rebate IDs across exchanges */
  broker: {
    binance: cleanKey(process.env.BINANCE_BROKER_ID ?? 'x-ETHBOT'),
    bybit: cleanKey(process.env.BYBIT_BROKER_ID ?? 'ethbot'),
    okx: cleanKey(process.env.OKX_BROKER_ID ?? 'ethbot'),
    bitget: cleanKey(process.env.BITGET_BROKER_ID ?? 'ethbot'),
  },

  /** Reversal Scalper parameters for intraday candle bounces */
  scalp: {
    targetDistancePct: num(process.env.SCALP_TARGET_PCT, 1.2), // 1.2% quick take profit
    stopDistancePct: num(process.env.SCALP_STOP_PCT, 0.8), // 0.8% tight protective stop
    minBullishPatternStrength: 60,
    oversoldRsiThreshold: 35,
  },

  /** Hot Coins automated breakout and pump execution */
  hotCoins: {
    enabled: bool(process.env.HOT_COINS_AUTO_BUY, false),
    topCoinsCount: num(process.env.HOT_COINS_TOP_COUNT, 3),
    minHeatScore: num(process.env.HOT_COINS_MIN_HEAT_SCORE, 70),
    orderNotionalUsd: num(process.env.HOT_COINS_NOTIONAL_USD, 50),
    maxNotionalUsd: num(process.env.HOT_COINS_MAX_NOTIONAL_USD, 100),
    dailyLossLimitUsd: num(process.env.HOT_COINS_DAILY_LOSS_LIMIT_USD, 50),
    maxDailyTrades: num(process.env.HOT_COINS_MAX_DAILY_TRADES, 6),
    cooldownMinutes: num(process.env.HOT_COINS_COOLDOWN_MINUTES, 60),
    useOcoBracket: bool(process.env.HOT_COINS_USE_OCO, true),
    stopLossPct: num(process.env.HOT_COINS_STOP_LOSS_PCT, 3.0),
    takeProfitPct: num(process.env.HOT_COINS_TAKE_PROFIT_PCT, 6.0),
    dryRun: bool(process.env.HOT_COINS_DRY_RUN, true),
  },

  db: {
    url: process.env.DATABASE_URL ?? 'file:./data/signals.db',
  },

  /** Web3 Multi-Tenant SaaS & Local Development Default Fallback */
  saas: {
    /** Pick default local config (.env.local + /settings) automatically in development. */
    localDefaultFallback: bool(process.env.SAAS_LOCAL_DEFAULT_FALLBACK, true),
    /** 32-byte master secret for AES-256-GCM tenant vault encryption and session signing. */
    masterKey: cleanKey(
      process.env.SAAS_MASTER_KEY ??
      process.env.NEXTAUTH_SECRET ??
      'eth-signal-local-dev-master-vault-key-2026',
    ),
    /** Platform treasury wallet address for receiving USDT/USDC subscription payments. */
    treasuryWallet: cleanKey(
      process.env.SAAS_TREASURY_WALLET ??
      '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    ),
  },
} as const

export type AppConfig = typeof config
