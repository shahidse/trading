import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { and, asc, desc, eq, gt, ne } from 'drizzle-orm'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { config } from '@/lib/config'
import type {
  ConfluenceInfo,
  IndicatorScore,
  RegimeInfo,
  Signal,
  SignalDirection,
  TradePlan,
} from '@/lib/types'
import * as schema from './schema'
import {
  appNotifications,
  portfolioSnapshots,
  settings as settingsTable,
  signals,
  tradeOrders,
  squarePostedPredictions,
  type AppNotificationRow,
  type NewAppNotificationRow,
  type PortfolioSnapshotRow,
  type SignalRow,
  type TradeOrderRow,
  type NewTradeOrderRow,
  type SquarePostedPredictionRow,
  type NewSquarePostedPredictionRow,
} from './schema'
export type { SquarePostedPredictionRow, NewSquarePostedPredictionRow }
import type { FutureCoinPrediction } from '@/lib/data/predictions'

type DB = BetterSQLite3Database<typeof schema>

export type StoredSignal = Signal & { id: number; emailed: boolean }

let db: DB | null = null

function resolveDbFile(url: string): string {
  // If explicitly provided via environment
  if (process.env.DATABASE_URL) {
    const raw = process.env.DATABASE_URL.startsWith('file:')
      ? process.env.DATABASE_URL.slice('file:'.length)
      : process.env.DATABASE_URL
    return path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw)
  }

  // Detect serverless environments (Netlify, AWS Lambda, Vercel) where filesystem is read-only except /tmp
  const isServerless =
    Boolean(process.env.NETLIFY) ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
    Boolean(process.env.VERCEL)

  if (isServerless) {
    return path.join('/tmp', 'signals.db')
  }

  const raw = url.startsWith('file:') ? url.slice('file:'.length) : url
  return path.isAbsolute(raw) ? raw : path.join(process.cwd(), raw)
}

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS signals (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at       INTEGER NOT NULL,
  symbol           TEXT    NOT NULL,
  timeframe        TEXT    NOT NULL,
  direction        TEXT    NOT NULL,
  score            REAL    NOT NULL,
  confidence       REAL    NOT NULL,
  price            REAL    NOT NULL,
  chainlink_price  REAL,
  divergence_pct   REAL,
  indicators       TEXT    NOT NULL,
  reasons          TEXT    NOT NULL,
  regime           TEXT,
  confluence       TEXT,
  thresholds       TEXT,
  plan             TEXT,
  emailed          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_signals_created_at ON signals (created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trade_orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at       INTEGER NOT NULL,
  symbol           TEXT    NOT NULL,
  side             TEXT    NOT NULL,
  type             TEXT    NOT NULL,
  quantity         REAL    NOT NULL,
  price            REAL,
  notional_usd     REAL    NOT NULL,
  status           TEXT    NOT NULL,
  reason           TEXT,
  environment      TEXT    NOT NULL,
  realised_pnl_usd REAL,
  response         TEXT,
  signal_id        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_trade_orders_created_at ON trade_orders (created_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at       INTEGER NOT NULL,
  total_usd        REAL    NOT NULL,
  total_pkr        REAL    NOT NULL,
  pkr_rate         REAL    NOT NULL,
  assets_breakdown TEXT    NOT NULL,
  environment      TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_portfolio_snapshots_created_at ON portfolio_snapshots (created_at DESC);

CREATE TABLE IF NOT EXISTS app_notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  type       TEXT    NOT NULL,
  level      TEXT    NOT NULL,
  title      TEXT    NOT NULL,
  message    TEXT    NOT NULL,
  symbol     TEXT,
  data       TEXT,
  read       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_app_notifications_created_at ON app_notifications (created_at DESC);

CREATE TABLE IF NOT EXISTS square_posted_predictions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at          INTEGER NOT NULL,
  symbol              TEXT    NOT NULL,
  base                TEXT    NOT NULL,
  name                TEXT    NOT NULL,
  horizon             TEXT    NOT NULL,
  horizon_label       TEXT    NOT NULL,
  entry_price         REAL    NOT NULL,
  target_price_low    REAL    NOT NULL,
  target_price_high   REAL    NOT NULL,
  stop_loss_price     REAL    NOT NULL,
  predicted_gain_min  REAL    NOT NULL,
  predicted_gain_max  REAL    NOT NULL,
  content_id          TEXT,
  status              TEXT    NOT NULL DEFAULT 'PENDING',
  met_at              INTEGER,
  met_price           REAL,
  met_post_id         TEXT
);
CREATE INDEX IF NOT EXISTS idx_square_preds_status ON square_posted_predictions (status, created_at DESC);

CREATE TABLE IF NOT EXISTS saas_users (
  id              TEXT    PRIMARY KEY,
  wallet_address  TEXT    NOT NULL UNIQUE,
  nonce           TEXT    NOT NULL,
  display_name    TEXT    NOT NULL,
  role            TEXT    NOT NULL DEFAULT 'user',
  tier            TEXT    NOT NULL DEFAULT 'FREE',
  tier_expires_at INTEGER,
  referral_code   TEXT    NOT NULL,
  referred_by     TEXT,
  created_at      INTEGER NOT NULL,
  last_login_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS crypto_payments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT    NOT NULL,
  wallet_address TEXT    NOT NULL,
  chain_id       INTEGER NOT NULL DEFAULT 1,
  tx_hash        TEXT    NOT NULL UNIQUE,
  token_symbol   TEXT    NOT NULL DEFAULT 'USDT',
  amount_usd     REAL    NOT NULL,
  target_tier    TEXT    NOT NULL,
  duration_days  INTEGER NOT NULL DEFAULT 30,
  status         TEXT    NOT NULL DEFAULT 'CONFIRMED',
  created_at     INTEGER NOT NULL,
  verified_at    INTEGER
);

CREATE TABLE IF NOT EXISTS tenant_configs (
  user_id                TEXT    PRIMARY KEY,
  use_local_default      INTEGER NOT NULL DEFAULT 1,
  exchange_id            TEXT    NOT NULL DEFAULT 'binance',
  encrypted_api_key      TEXT    NOT NULL DEFAULT '',
  encrypted_secret       TEXT    NOT NULL DEFAULT '',
  encrypted_password     TEXT    NOT NULL DEFAULT '',
  enabled                INTEGER NOT NULL DEFAULT 0,
  kill_switch            INTEGER NOT NULL DEFAULT 0,
  dry_run                INTEGER NOT NULL DEFAULT 1,
  testnet                INTEGER NOT NULL DEFAULT 1,
  notional_usd           REAL    NOT NULL DEFAULT 100,
  max_notional_usd       REAL    NOT NULL DEFAULT 100,
  daily_loss_limit_usd   REAL    NOT NULL DEFAULT 50,
  max_daily_trades       INTEGER NOT NULL DEFAULT 5,
  use_oco_bracket        INTEGER NOT NULL DEFAULT 1,
  reversal_scalp_mode    INTEGER NOT NULL DEFAULT 0,
  telegram_bot_token_enc TEXT    NOT NULL DEFAULT '',
  telegram_chat_id       TEXT    NOT NULL DEFAULT '',
  alert_email            TEXT    NOT NULL DEFAULT '',
  updated_at             INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS marketplace_strategies (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_user_id       TEXT    NOT NULL,
  creator_name          TEXT    NOT NULL,
  name                  TEXT    NOT NULL,
  description           TEXT    NOT NULL,
  archetype             TEXT    NOT NULL,
  target_symbols        TEXT    NOT NULL,
  timeframe             TEXT    NOT NULL DEFAULT '15m',
  monthly_fee_usdt      REAL    NOT NULL DEFAULT 0,
  win_rate_pct          REAL    NOT NULL DEFAULT 68.5,
  total_return_pct      REAL    NOT NULL DEFAULT 42.0,
  max_drawdown_pct      REAL    NOT NULL DEFAULT 6.4,
  sharpe_ratio          REAL    NOT NULL DEFAULT 2.1,
  subscribers_count     INTEGER NOT NULL DEFAULT 1,
  verified_trades_count INTEGER NOT NULL DEFAULT 24,
  is_public             INTEGER NOT NULL DEFAULT 1,
  created_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS copy_subscriptions (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  follower_user_id        TEXT    NOT NULL,
  strategy_id             INTEGER NOT NULL,
  status                  TEXT    NOT NULL DEFAULT 'ACTIVE',
  allocation_usd          REAL    NOT NULL DEFAULT 100,
  max_risk_per_trade_pct  REAL    NOT NULL DEFAULT 1.5,
  auto_execute            INTEGER NOT NULL DEFAULT 0,
  created_at              INTEGER NOT NULL
);
`

/**
 * Add columns introduced after the first release, so an existing local
 * database keeps working instead of erroring on a missing column.
 */
function ensureColumns(sqlite: Database.Database): void {
  const existing = new Set(
    (sqlite.prepare('PRAGMA table_info(signals)').all() as { name: string }[]).map((r) => r.name),
  )
  const additions: [string, string][] = [
    ['regime', 'TEXT'],
    ['confluence', 'TEXT'],
    ['thresholds', 'TEXT'],
    ['plan', 'TEXT'],
  ]
  for (const [name, type] of additions) {
    if (!existing.has(name)) {
      sqlite.exec(`ALTER TABLE signals ADD COLUMN ${name} ${type}`)
    }
  }
}

/**
 * Lazily open (and initialise) the SQLite database.
 *
 * The table is created on first use so local development needs no migration
 * step. Use `drizzle-kit` later if you move to a versioned schema.
 */
export function getDb(): DB {
  if (db) return db

  const file = resolveDbFile(config.db.url)
  fs.mkdirSync(path.dirname(file), { recursive: true })

  const sqlite = new Database(file)
  try {
    sqlite.pragma('journal_mode = WAL')
  } catch {
    sqlite.pragma('journal_mode = DELETE')
  }
  sqlite.exec(CREATE_TABLE)
  ensureColumns(sqlite)

  db = drizzle(sqlite, { schema })
  return db
}

function toStored(row: SignalRow): StoredSignal {
  return {
    id: row.id,
    symbol: row.symbol,
    timeframe: row.timeframe,
    direction: row.direction as SignalDirection,
    score: row.score,
    confidence: row.confidence,
    price: row.price,
    chainlinkPrice: row.chainlinkPrice ?? null,
    divergencePct: row.divergencePct ?? null,
    timestamp: row.createdAt,
    // Rows written before the regime/confluence columns existed fall back to
    // a neutral placeholder rather than throwing.
    regime: row.regime
      ? (JSON.parse(row.regime) as RegimeInfo)
      : {
          adx: null,
          regime: 'unknown',
          direction: 'unknown',
          atrPct: null,
          atrValue: null,
          volatilityRatio: null,
          thresholdMultiplier: 1,
          tilt: 'neutral',
          detail: 'not recorded (legacy row)',
        },
    confluence: row.confluence
      ? (JSON.parse(row.confluence) as ConfluenceInfo)
      : {
          bullish: 0,
          bearish: 0,
          agreeing: 0,
          conflicting: 0,
          multiplier: 1,
          verdict: 'mixed',
          detail: 'not recorded (legacy row)',
        },
    thresholdsUsed: row.thresholds
      ? (JSON.parse(row.thresholds) as { long: number; short: number })
      : { long: config.thresholds.long, short: config.thresholds.short },
    plan: row.plan
      ? (JSON.parse(row.plan) as TradePlan)
      : {
          action: 'STAY_OUT',
          headline: 'No trade plan recorded (legacy row)',
          forFlat: '—',
          forHolder: '—',
          gate: 'no-edge',
          levels: null,
          protectiveStop: null,
          rationale: [],
        },
    indicators: JSON.parse(row.indicators) as IndicatorScore[],
    reasons: JSON.parse(row.reasons) as string[],
    emailed: row.emailed === 1,
  }
}

/** Persist a signal and return its row id. */
export function saveSignal(signal: Signal): number {
  const row = getDb()
    .insert(signals)
    .values({
      createdAt: signal.timestamp,
      symbol: signal.symbol,
      timeframe: signal.timeframe,
      direction: signal.direction,
      score: signal.score,
      confidence: signal.confidence,
      price: signal.price,
      chainlinkPrice: signal.chainlinkPrice,
      divergencePct: signal.divergencePct,
      indicators: JSON.stringify(signal.indicators),
      reasons: JSON.stringify(signal.reasons),
      regime: JSON.stringify(signal.regime),
      confluence: JSON.stringify(signal.confluence),
      thresholds: JSON.stringify(signal.thresholdsUsed),
      plan: JSON.stringify(signal.plan),
      emailed: 0,
    })
    .returning({ id: signals.id })
    .get()

  return row?.id ?? 0
}

export function getRecentSignals(limit = 50, symbol?: string): StoredSignal[] {
  if (symbol) {
    return getDb()
      .select()
      .from(signals)
      .where(eq(signals.symbol, symbol))
      .orderBy(desc(signals.id))
      .limit(limit)
      .all()
      .map(toStored)
  }
  return getDb()
    .select()
    .from(signals)
    .orderBy(desc(signals.id))
    .limit(limit)
    .all()
    .map(toStored)
}

export function getLastSignal(symbol?: string): StoredSignal | null {
  if (symbol) {
    const row = getDb()
      .select()
      .from(signals)
      .where(eq(signals.symbol, symbol))
      .orderBy(desc(signals.id))
      .limit(1)
      .get()
    return row ? toStored(row) : null
  }
  const row = getDb().select().from(signals).orderBy(desc(signals.id)).limit(1).get()
  return row ? toStored(row) : null
}

export function markEmailed(id: number): void {
  getDb().update(signals).set({ emailed: 1 }).where(eq(signals.id, id)).run()
}

/** Read a settings value by key, or null when unset. */
export function getSetting(key: string): string | null {
  const row = getDb().select().from(settingsTable).where(eq(settingsTable.key, key)).get()
  return row?.value ?? null
}

/** Upsert a settings value. Values are strings; JSON-encode structured data. */
export function setSetting(key: string, value: string): void {
  const updatedAt = Date.now()
  getDb()
    .insert(settingsTable)
    .values({ key, value, updatedAt })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value, updatedAt } })
    .run()
}

/** A stored trade order. */
export type StoredTradeOrder = TradeOrderRow

/** Append an order attempt to the audit log and return its id. */
export function recordTradeOrder(order: Omit<NewTradeOrderRow, 'createdAt'>): number {
  const row = getDb()
    .insert(tradeOrders)
    .values({ ...order, createdAt: Date.now() })
    .returning({ id: tradeOrders.id })
    .get()

  return row?.id ?? 0
}

/** Most recent order attempts, newest first. */
export function getRecentTradeOrders(limit = 50): StoredTradeOrder[] {
  return getDb().select().from(tradeOrders).orderBy(desc(tradeOrders.id)).limit(limit).all()
}

/** Sum of realised P&L recorded at or after `since` (Unix ms), optionally filtered by symbol. */
export function realisedPnlSince(since: number, symbol?: string): number {
  try {
    const conditions = [gt(tradeOrders.createdAt, since)]
    if (symbol) conditions.push(eq(tradeOrders.symbol, symbol))
    const rows = getDb()
      .select({ pnl: tradeOrders.realisedPnlUsd })
      .from(tradeOrders)
      .where(and(...conditions))
      .all()

    return rows.reduce((sum, row) => sum + (row.pnl ?? 0), 0)
  } catch {
    return 0
  }
}

/** Number of buy trade entries placed (or dry-run simulated) since `since` (Unix ms), optionally filtered by symbol. */
export function countTradesSince(since: number, symbol?: string): number {
  try {
    const conditions = [
      gt(tradeOrders.createdAt, since),
      eq(tradeOrders.side, 'BUY'),
    ]
    if (symbol) conditions.push(eq(tradeOrders.symbol, symbol))
    const rows = getDb()
      .select({ id: tradeOrders.id })
      .from(tradeOrders)
      .where(and(...conditions))
      .all()

    return rows.length
  } catch {
    return 0
  }
}

export type CoinTradeStats = {
  symbol: string
  totalOrders: number
  totalBuys: number
  totalSells: number
  winningTrades: number
  losingTrades: number
  winRatePct: number
  realisedPnlUsd: number
}

/** Aggregate trading performance and win-rate for a specific symbol. */
export function getCoinTradeStats(symbol: string): CoinTradeStats {
  try {
    const rows = getDb()
      .select()
      .from(tradeOrders)
      .where(eq(tradeOrders.symbol, symbol))
      .all()

    let buys = 0
    let sells = 0
    let wins = 0
    let losses = 0
    let pnl = 0

    for (const r of rows) {
      if (r.side === 'BUY') buys++
      if (r.side === 'SELL') {
        sells++
        if (r.realisedPnlUsd !== null && r.realisedPnlUsd !== undefined) {
          pnl += r.realisedPnlUsd
          if (r.realisedPnlUsd > 0) wins++
          else if (r.realisedPnlUsd < 0) losses++
        }
      }
    }

    const closed = wins + losses
    const winRatePct = closed > 0 ? (wins / closed) * 100 : 0

    return {
      symbol,
      totalOrders: rows.length,
      totalBuys: buys,
      totalSells: sells,
      winningTrades: wins,
      losingTrades: losses,
      winRatePct,
      realisedPnlUsd: pnl,
    }
  } catch {
    return {
      symbol,
      totalOrders: 0,
      totalBuys: 0,
      totalSells: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRatePct: 0,
      realisedPnlUsd: 0,
    }
  }
}

/**
 * The position *we* opened and have not yet closed.
 *
 * Only orders with status `placed` count, so dry runs and refusals never look
 * like a live position. Used to size a SELL — the bot never sells ETH it did
 * not buy.
 */
export function getOpenBuyPosition(symbol: string): StoredTradeOrder | null {
  const db = getDb()

  const lastBuy = db
    .select()
    .from(tradeOrders)
    .where(
      and(
        eq(tradeOrders.symbol, symbol),
        eq(tradeOrders.side, 'BUY'),
        eq(tradeOrders.status, 'placed'),
      ),
    )
    .orderBy(desc(tradeOrders.id))
    .limit(1)
    .get()

  if (!lastBuy) return null

  const closingSell = db
    .select({ id: tradeOrders.id })
    .from(tradeOrders)
    .where(
      and(
        eq(tradeOrders.symbol, symbol),
        eq(tradeOrders.side, 'SELL'),
        eq(tradeOrders.status, 'placed'),
        ne(tradeOrders.type, 'oco'),
        gt(tradeOrders.id, lastBuy.id),
      ),
    )
    .limit(1)
    .get()

  return closingSell ? null : lastBuy
}

/**
 * The current simulated position in dry-run mode (BUY or SELL).
 * In dry-run mode, both long (BUY first) and short (SELL first) positions are tracked.
 */
export function getOpenDryRunPosition(
  symbol: string,
): { side: 'BUY' | 'SELL'; order: StoredTradeOrder } | null {
  const db = getDb()

  const orders = db
    .select()
    .from(tradeOrders)
    .where(
      and(
        eq(tradeOrders.symbol, symbol),
        eq(tradeOrders.status, 'dry-run'),
        ne(tradeOrders.type, 'oco'),
      ),
    )
    .orderBy(asc(tradeOrders.id))
    .all()

  let current: { side: 'BUY' | 'SELL'; order: StoredTradeOrder } | null = null

  for (const order of orders) {
    if (!current) {
      current = { side: order.side as 'BUY' | 'SELL', order }
    } else if (current.side !== order.side) {
      // Opposite side closes the position
      current = null
    } else {
      current = { side: order.side as 'BUY' | 'SELL', order }
    }
  }

  return current
}

export type StoredPortfolioSnapshot = PortfolioSnapshotRow

export function savePortfolioSnapshot(data: {
  totalUsd: number
  totalPkr: number
  pkrRate: number
  assetsBreakdown: string
  environment: string
  createdAt?: number
}): number {
  const db = getDb()
  const result = db
    .insert(portfolioSnapshots)
    .values({
      createdAt: data.createdAt ?? Date.now(),
      totalUsd: data.totalUsd,
      totalPkr: data.totalPkr,
      pkrRate: data.pkrRate,
      assetsBreakdown: data.assetsBreakdown,
      environment: data.environment,
    })
    .run()
  return Number(result.lastInsertRowid)
}

export function getPortfolioSnapshots(limit = 100): StoredPortfolioSnapshot[] {
  const db = getDb()
  return db
    .select()
    .from(portfolioSnapshots)
    .orderBy(desc(portfolioSnapshots.createdAt))
    .limit(limit)
    .all()
}

export function getLatestPortfolioSnapshot(): StoredPortfolioSnapshot | null {
  const db = getDb()
  return (
    db
      .select()
      .from(portfolioSnapshots)
      .orderBy(desc(portfolioSnapshots.createdAt))
      .limit(1)
      .get() ?? null
  )
}

export type StoredAppNotification = AppNotificationRow

// In-memory fallback for stateless deployments
export const inMemoryNotifications: StoredAppNotification[] = []

export function recordAppNotification(
  notification: Omit<NewAppNotificationRow, 'createdAt' | 'id'>,
): number {
  const item: StoredAppNotification = {
    id: inMemoryNotifications.length + 1,
    createdAt: Date.now(),
    type: notification.type,
    level: notification.level,
    title: notification.title,
    message: notification.message,
    symbol: notification.symbol ?? null,
    data: notification.data ?? null,
    read: notification.read ?? 0,
  }
  inMemoryNotifications.unshift(item)
  if (inMemoryNotifications.length > 100) inMemoryNotifications.pop()

  try {
    const row = getDb()
      .insert(appNotifications)
      .values({ ...notification, createdAt: Date.now() })
      .returning({ id: appNotifications.id })
      .get()
    return row?.id ?? item.id
  } catch {
    return item.id
  }
}

export function getRecentNotifications(limit = 30): StoredAppNotification[] {
  try {
    return getDb()
      .select()
      .from(appNotifications)
      .orderBy(desc(appNotifications.createdAt))
      .limit(limit)
      .all()
  } catch {
    return inMemoryNotifications.slice(0, limit)
  }
}

export function getUnreadNotificationsCount(): number {
  try {
    const rows = getDb()
      .select({ id: appNotifications.id })
      .from(appNotifications)
      .where(eq(appNotifications.read, 0))
      .all()
    return rows.length
  } catch {
    return inMemoryNotifications.filter((n) => n.read === 0).length
  }
}

export function markNotificationRead(id: number): void {
  const mem = inMemoryNotifications.find((n) => n.id === id)
  if (mem) mem.read = 1
  try {
    getDb().update(appNotifications).set({ read: 1 }).where(eq(appNotifications.id, id)).run()
  } catch {}
}

export function markAllNotificationsRead(): void {
  for (const n of inMemoryNotifications) n.read = 1
  try {
    getDb().update(appNotifications).set({ read: 1 }).run()
  } catch {}
}

export function clearAllNotifications(): void {
  inMemoryNotifications.length = 0
  try {
    getDb().delete(appNotifications).run()
  } catch {}
}

/**
 * Record a Binance Square published prediction for milestone tracking.
 */
export function recordSquarePostedPrediction(
  pred: FutureCoinPrediction,
  contentId?: string
): number {
  const db = getDb()
  const now = Date.now()
  const result = db
    .insert(squarePostedPredictions)
    .values({
      createdAt: now,
      symbol: pred.symbol,
      base: pred.base,
      name: pred.name,
      horizon: pred.horizon,
      horizonLabel: pred.horizonLabel,
      entryPrice: pred.currentPrice,
      targetPriceLow: pred.targetPriceLow,
      targetPriceHigh: pred.targetPriceHigh,
      stopLossPrice: pred.stopLossPrice,
      predictedGainMin: pred.predictedGainPctMin,
      predictedGainMax: pred.predictedGainPctMax,
      contentId: contentId ?? null,
      status: 'PENDING',
    })
    .returning({ id: squarePostedPredictions.id })
    .get()

  return result.id
}

/**
 * Get all active/pending Square predictions that have not yet hit target or expired.
 */
export function getPendingSquarePostedPredictions(): SquarePostedPredictionRow[] {
  const db = getDb()
  return db
    .select()
    .from(squarePostedPredictions)
    .where(eq(squarePostedPredictions.status, 'PENDING'))
    .orderBy(desc(squarePostedPredictions.createdAt))
    .all()
}

/**
 * Update milestone status of a posted prediction (e.g. TARGET_MET, STOPPED_OUT, EXPIRED).
 */
export function updateSquarePostedPredictionStatus(
  id: number,
  status: 'TARGET_MET' | 'STOPPED_OUT' | 'EXPIRED',
  metPrice?: number,
  metPostId?: string
): void {
  const db = getDb()
  const now = Date.now()
  db.update(squarePostedPredictions)
    .set({
      status,
      metAt: status === 'TARGET_MET' ? now : null,
      metPrice: metPrice ?? null,
      metPostId: metPostId ?? null,
    })
    .where(eq(squarePostedPredictions.id, id))
    .run()
}

/**
 * Get recent Square posted predictions for UI display and tracking history.
 */
export function getSquarePostedPredictions(limit = 20): SquarePostedPredictionRow[] {
  const db = getDb()
  return db
    .select()
    .from(squarePostedPredictions)
    .orderBy(desc(squarePostedPredictions.createdAt))
    .limit(limit)
    .all()
}

