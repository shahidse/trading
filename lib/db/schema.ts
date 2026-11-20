import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** Persisted signals. `indicators` and `reasons` are JSON-encoded strings. */
export const signals = sqliteTable('signals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull(),
  symbol: text('symbol').notNull(),
  timeframe: text('timeframe').notNull(),
  direction: text('direction').notNull(),
  score: real('score').notNull(),
  confidence: real('confidence').notNull(),
  price: real('price').notNull(),
  chainlinkPrice: real('chainlink_price'),
  divergencePct: real('divergence_pct'),
  indicators: text('indicators').notNull(),
  reasons: text('reasons').notNull(),
  /** JSON blobs for the ADX/ATR regime and the confluence analysis. */
  regime: text('regime'),
  confluence: text('confluence'),
  thresholds: text('thresholds'),
  /** JSON blob for the actionable entry/stop/target plan. */
  plan: text('plan'),
  emailed: integer('emailed').notNull().default(0),
})

export type SignalRow = typeof signals.$inferSelect
export type NewSignalRow = typeof signals.$inferInsert

/**
 * Key/value store for runtime-editable settings.
 *
 * Notification configuration (channel modes, recipients, keys) is saved here by
 * the `/settings` page so it can change without editing `.env.local` or
 * restarting the process. Values are JSON-encoded by the caller.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export type SettingRow = typeof settings.$inferSelect

/**
 * Audit log of every order the trader attempted.
 *
 * `status` records intent as well as outcome — `placed` | `dry-run` |
 * `refused` | `error` | `skipped` — so guard rejections are visible after the
 * fact instead of vanishing into a console line.
 */
export const tradeOrders = sqliteTable('trade_orders', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull(),
  symbol: text('symbol').notNull(),
  /** 'BUY' | 'SELL' */
  side: text('side').notNull(),
  /** Order type, e.g. 'market'. */
  type: text('type').notNull(),
  quantity: real('quantity').notNull(),
  price: real('price'),
  notionalUsd: real('notional_usd').notNull(),
  /** 'placed' | 'dry-run' | 'refused' | 'error' | 'skipped' */
  status: text('status').notNull(),
  /** Why it was refused / skipped, or how it was executed. */
  reason: text('reason'),
  /** 'testnet' | 'live' | 'dry-run' */
  environment: text('environment').notNull(),
  /** Realised P&L in USD, set on the closing (SELL) order. */
  realisedPnlUsd: real('realised_pnl_usd'),
  /** Raw exchange response, JSON-encoded. */
  response: text('response'),
  /** The signal that triggered this order, when there was one. */
  signalId: integer('signal_id'),
})

export type TradeOrderRow = typeof tradeOrders.$inferSelect
export type NewTradeOrderRow = typeof tradeOrders.$inferInsert

/**
 * Historical net-worth snapshots for the assets progress chart.
 */
export const portfolioSnapshots = sqliteTable('portfolio_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull(),
  totalUsd: real('total_usd').notNull(),
  totalPkr: real('total_pkr').notNull(),
  pkrRate: real('pkr_rate').notNull(),
  /** JSON-encoded array of { asset, amount, usdValue, pkrValue, price } */
  assetsBreakdown: text('assets_breakdown').notNull(),
  environment: text('environment').notNull(),
})

export type PortfolioSnapshotRow = typeof portfolioSnapshots.$inferSelect
export type NewPortfolioSnapshotRow = typeof portfolioSnapshots.$inferInsert

/**
 * Event-driven application and trading notifications.
 */
export const appNotifications = sqliteTable('app_notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull(),
  type: text('type').notNull(), // 'trade' | 'hot-coin' | 'risk' | 'signal' | 'system'
  level: text('level').notNull(), // 'info' | 'success' | 'warning' | 'error'
  title: text('title').notNull(),
  message: text('message').notNull(),
  symbol: text('symbol'),
  data: text('data'),
  read: integer('read').notNull().default(0),
})

export type AppNotificationRow = typeof appNotifications.$inferSelect
export type NewAppNotificationRow = typeof appNotifications.$inferInsert

/**
 * Tracked Binance Square posted predictions to monitor for milestone achievement.
 */
export const squarePostedPredictions = sqliteTable('square_posted_predictions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull(),
  symbol: text('symbol').notNull(),
  base: text('base').notNull(),
  name: text('name').notNull(),
  horizon: text('horizon').notNull(),
  horizonLabel: text('horizon_label').notNull(),
  entryPrice: real('entry_price').notNull(),
  targetPriceLow: real('target_price_low').notNull(),
  targetPriceHigh: real('target_price_high').notNull(),
  stopLossPrice: real('stop_loss_price').notNull(),
  predictedGainMin: real('predicted_gain_min').notNull(),
  predictedGainMax: real('predicted_gain_max').notNull(),
  contentId: text('content_id'),
  status: text('status').notNull().default('PENDING'), // 'PENDING' | 'TARGET_MET' | 'STOPPED_OUT' | 'EXPIRED'
  metAt: integer('met_at'),
  metPrice: real('met_price'),
  metPostId: text('met_post_id'),
})

export type SquarePostedPredictionRow = typeof squarePostedPredictions.$inferSelect
export type NewSquarePostedPredictionRow = typeof squarePostedPredictions.$inferInsert

export type StoredTradeOrder = TradeOrderRow
export type StoredAppNotification = AppNotificationRow

// ============================================================================
// Multi-Tenant Web3 SaaS Schema (Users, Crypto Billing, Vault, Copy-Trading)
// ============================================================================

export const saasUsers = sqliteTable('saas_users', {
  id: text('id').primaryKey(), // 'local-dev-owner' or wallet-based UUID
  walletAddress: text('wallet_address').notNull().unique(),
  nonce: text('nonce').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('user'), // 'user' | 'creator' | 'admin'
  tier: text('tier').notNull().default('FREE'), // 'FREE' | 'PRO' | 'VIP'
  tierExpiresAt: integer('tier_expires_at'),
  referralCode: text('referral_code').notNull(),
  referredBy: text('referred_by'),
  createdAt: integer('created_at').notNull(),
  lastLoginAt: integer('last_login_at').notNull(),
})

export type SaasUserRow = typeof saasUsers.$inferSelect
export type NewSaasUserRow = typeof saasUsers.$inferInsert

export const cryptoPayments = sqliteTable('crypto_payments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: text('user_id').notNull(),
  walletAddress: text('wallet_address').notNull(),
  chainId: integer('chain_id').notNull().default(1),
  txHash: text('tx_hash').notNull().unique(),
  tokenSymbol: text('token_symbol').notNull().default('USDT'),
  amountUsd: real('amount_usd').notNull(),
  targetTier: text('target_tier').notNull(), // 'PRO' | 'VIP'
  durationDays: integer('duration_days').notNull().default(30),
  status: text('status').notNull().default('CONFIRMED'), // 'PENDING' | 'CONFIRMED' | 'FAILED'
  createdAt: integer('created_at').notNull(),
  verifiedAt: integer('verified_at'),
})

export type CryptoPaymentRow = typeof cryptoPayments.$inferSelect
export type NewCryptoPaymentRow = typeof cryptoPayments.$inferInsert

export const tenantConfigs = sqliteTable('tenant_configs', {
  userId: text('user_id').primaryKey(),
  useLocalDefault: integer('use_local_default').notNull().default(1), // 1 = inherit local .env.local/settings
  exchangeId: text('exchange_id').notNull().default('binance'),
  encryptedApiKey: text('encrypted_api_key').notNull().default(''),
  encryptedSecret: text('encrypted_secret').notNull().default(''),
  encryptedPassword: text('encrypted_password').notNull().default(''),
  enabled: integer('enabled').notNull().default(0),
  killSwitch: integer('kill_switch').notNull().default(0),
  dryRun: integer('dry_run').notNull().default(1),
  testnet: integer('testnet').notNull().default(1),
  notionalUsd: real('notional_usd').notNull().default(100),
  maxNotionalUsd: real('max_notional_usd').notNull().default(100),
  dailyLossLimitUsd: real('daily_loss_limit_usd').notNull().default(50),
  maxDailyTrades: integer('max_daily_trades').notNull().default(5),
  useOcoBracket: integer('use_oco_bracket').notNull().default(1),
  reversalScalpMode: integer('reversal_scalp_mode').notNull().default(0),
  telegramBotTokenEnc: text('telegram_bot_token_enc').notNull().default(''),
  telegramChatId: text('telegram_chat_id').notNull().default(''),
  alertEmail: text('alert_email').notNull().default(''),
  updatedAt: integer('updated_at').notNull(),
})

export type TenantConfigRow = typeof tenantConfigs.$inferSelect
export type NewTenantConfigRow = typeof tenantConfigs.$inferInsert

export const marketplaceStrategies = sqliteTable('marketplace_strategies', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  creatorUserId: text('creator_user_id').notNull(),
  creatorName: text('creator_name').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  archetype: text('archetype').notNull(), // 'BREAKOUT' | 'TREND' | 'SCALP' | 'AI_GAINER'
  targetSymbols: text('target_symbols').notNull(), // JSON array e.g. ["ETH/USDT","SOL/USDT","CYBER/USDT"]
  timeframe: text('timeframe').notNull().default('15m'),
  monthlyFeeUsdt: real('monthly_fee_usdt').notNull().default(0),
  winRatePct: real('win_rate_pct').notNull().default(68.5),
  totalReturnPct: real('total_return_pct').notNull().default(42.0),
  maxDrawdownPct: real('max_drawdown_pct').notNull().default(6.4),
  sharpeRatio: real('sharpe_ratio').notNull().default(2.1),
  subscribersCount: integer('subscribers_count').notNull().default(1),
  verifiedTradesCount: integer('verified_trades_count').notNull().default(24),
  isPublic: integer('is_public').notNull().default(1),
  createdAt: integer('created_at').notNull(),
})

export type MarketplaceStrategyRow = typeof marketplaceStrategies.$inferSelect
export type NewMarketplaceStrategyRow = typeof marketplaceStrategies.$inferInsert

export const copySubscriptions = sqliteTable('copy_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  followerUserId: text('follower_user_id').notNull(),
  strategyId: integer('strategy_id').notNull(),
  status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'PAUSED'
  allocationUsd: real('allocation_usd').notNull().default(100),
  maxRiskPerTradePct: real('max_risk_per_trade_pct').notNull().default(1.5),
  autoExecute: integer('auto_execute').notNull().default(0), // 0 = dry-run/signal copy, 1 = auto-order
  createdAt: integer('created_at').notNull(),
})

export type CopySubscriptionRow = typeof copySubscriptions.$inferSelect
export type NewCopySubscriptionRow = typeof copySubscriptions.$inferInsert
