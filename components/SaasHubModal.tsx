'use client'

import { useCallback, useEffect, useState } from 'react'
import { useAccount, useSignMessage } from 'wagmi'

type SaasUser = {
  id: string
  walletAddress: string
  displayName: string
  role: string
  tier: 'FREE' | 'PRO' | 'VIP'
  tierExpiresAt: number | null
  referralCode: string
}

type VaultConfig = {
  userId: string
  useLocalDefault: boolean
  exchangeId: 'binance' | 'bybit' | 'okx' | 'bitget'
  enabled: boolean
  killSwitch: boolean
  dryRun: boolean
  testnet: boolean
  notionalUsd: number
  maxNotionalUsd: number
  dailyLossLimitUsd: number
  maxDailyTrades: number
  useOcoBracket: boolean
  reversalScalpMode: boolean
  apiKeySet: boolean
  secretSet: boolean
  keyMasked?: string
  hasEnvCredentials: boolean
  alertEmail: string
  telegramChatId: string
}

type MarketplaceStrategy = {
  id: number
  creatorUserId: string
  creatorName: string
  name: string
  description: string
  archetype: 'BREAKOUT' | 'TREND' | 'SCALP' | 'AI_GAINER'
  targetSymbols: string[]
  timeframe: string
  monthlyFeeUsdt: number
  winRatePct: number
  totalReturnPct: number
  maxDrawdownPct: number
  sharpeRatio: number
  subscribersCount: number
  verifiedTradesCount: number
  isSubscribed: boolean
  userSubscription?: {
    allocationUsd: number
    maxRiskPerTradePct: number
    autoExecute: number
    status: string
  } | null
}

type SubscriptionPlan = {
  tier: 'FREE' | 'PRO' | 'VIP'
  name: string
  tagline: string
  monthlyPriceUsdt: number
  features: string[]
}

export function SaasHubButton({
  onSelectSymbol,
}: {
  onSelectSymbol?: (symbol: string) => void
}) {
  const { address, isConnected } = useAccount()
  const { signMessageAsync } = useSignMessage()

  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'marketplace' | 'vault' | 'billing'>('marketplace')
  const [user, setUser] = useState<SaasUser | null>(null)
  const [isLocalDefaultSession, setIsLocalDefaultSession] = useState(true)
  const [vaultConfig, setVaultConfig] = useState<VaultConfig | null>(null)
  const [strategies, setStrategies] = useState<MarketplaceStrategy[]>([])
  const [plans, setPlans] = useState<SubscriptionPlan[]>([])
  const [treasuryWallet, setTreasuryWallet] = useState('')
  const [payments, setPayments] = useState<Array<{
    id: number
    txHash: string
    targetTier: string
    amountUsd: number
    tokenSymbol: string
    createdAt: number
  }>>([])

  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  // Copy-trading form state
  const [copyAllocationUsd, setCopyAllocationUsd] = useState(150)
  const [copyRiskPct, setCopyRiskPct] = useState(1.5)
  const [copyAutoExecute, setCopyAutoExecute] = useState(false)

  // Publish strategy form state
  const [showPublishForm, setShowPublishForm] = useState(false)
  const [newStratName, setNewStratName] = useState('')
  const [newStratDesc, setNewStratDesc] = useState('')
  const [newStratArchetype, setNewStratArchetype] = useState<'BREAKOUT' | 'TREND' | 'SCALP' | 'AI_GAINER'>('AI_GAINER')
  const [newStratSymbols, setNewStratSymbols] = useState('ETH/USDT, CYBER/USDT, ONE/USDT')
  const [newStratFee, setNewStratFee] = useState(19)

  // Vault form state
  const [vaultApiKey, setVaultApiKey] = useState('')
  const [vaultSecret, setVaultSecret] = useState('')
  const [txHashInput, setTxHashInput] = useState('')
  const [selectedChainId, setSelectedChainId] = useState(56)

  const loadSaasData = useCallback(async () => {
    try {
      const [authRes, marketRes, billRes] = await Promise.all([
        fetch('/api/saas/auth'),
        fetch('/api/saas/marketplace'),
        fetch('/api/saas/billing'),
      ])
      if (authRes.ok) {
        const authData = await authRes.json()
        setUser(authData.user)
        setIsLocalDefaultSession(Boolean(authData.isLocalDefaultSession))
        setVaultConfig(authData.vaultConfig)
      }
      if (marketRes.ok) {
        const marketData = await marketRes.json()
        setStrategies(marketData.strategies ?? [])
      }
      if (billRes.ok) {
        const billData = await billRes.json()
        setPlans(billData.plans ?? [])
        setTreasuryWallet(billData.treasuryWallet ?? '')
        setPayments(billData.payments ?? [])
      }
    } catch {
      // ignore background error
    }
  }, [])

  useEffect(() => {
    void loadSaasData()
  }, [loadSaasData])

  const handleSiweLogin = async () => {
    setErrorMsg(null)
    setStatusMsg(null)
    const targetWallet = address || '0x71C7656EC7ab88b098defB751B7401B5f6d8976F'
    setLoading(true)
    try {
      if (isConnected && address) {
        const nonceRes = await fetch(`/api/saas/auth?wallet=${encodeURIComponent(address)}`)
        const challenge = await nonceRes.json()
        if (!nonceRes.ok) throw new Error(challenge.error || 'Failed to get SIWE challenge')

        const signature = await signMessageAsync({ message: challenge.message })
        const verifyRes = await fetch('/api/saas/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'verify-siwe',
            walletAddress: address,
            message: challenge.message,
            signature,
          }),
        })
        const verifyData = await verifyRes.json()
        if (!verifyRes.ok) throw new Error(verifyData.error || 'SIWE verification failed')
        setUser(verifyData.user)
        setIsLocalDefaultSession(false)
        setVaultConfig(verifyData.vaultConfig)
        setStatusMsg(`Signed in via cryptographic SIWE signature as ${verifyData.user.displayName}`)
      } else {
        // Local dev instant wallet switch
        const res = await fetch('/api/saas/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'dev-wallet-login',
            walletAddress: targetWallet,
          }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Failed to switch wallet session')
        setUser(data.user)
        setIsLocalDefaultSession(false)
        setVaultConfig(data.vaultConfig)
        setStatusMsg(`Switched to Web3 Wallet Tenant (${data.user.displayName}) — Local Config fallback remains available`)
      }
      await loadSaasData()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Wallet sign-in failed')
    } finally {
      setLoading(false)
    }
  }

  const handleUseLocalDefaultSession = async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/saas/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'use-local-default' }),
      })
      const data = await res.json()
      setUser(data.user)
      setIsLocalDefaultSession(true)
      setVaultConfig(data.vaultConfig)
      setStatusMsg('Switched back to Local Default Config (.env.local + /settings)')
      await loadSaasData()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset to local default')
    } finally {
      setLoading(false)
    }
  }

  const handleToggleCopyStrategy = async (strategy: MarketplaceStrategy) => {
    setLoading(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const action = strategy.isSubscribed ? 'pause' : 'subscribe'
      const res = await fetch('/api/saas/marketplace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          strategyId: strategy.id,
          allocationUsd: copyAllocationUsd,
          maxRiskPerTradePct: copyRiskPct,
          autoExecute: copyAutoExecute,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update copy subscription')
      setStrategies(data.strategies ?? [])
      setStatusMsg(
        action === 'subscribe'
          ? `Subscribed to "${strategy.name}" ($${copyAllocationUsd} allocation, ${copyRiskPct}% risk cap)`
          : `Paused copy-trading for "${strategy.name}"`,
      )
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Copy-trading update failed')
    } finally {
      setLoading(false)
    }
  }

  const handlePublishStrategy = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setErrorMsg(null)
    try {
      const symbols = newStratSymbols
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
      const res = await fetch('/api/saas/marketplace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'publish',
          name: newStratName,
          description: newStratDesc,
          archetype: newStratArchetype,
          targetSymbols: symbols,
          timeframe: '15m',
          monthlyFeeUsdt: newStratFee,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to publish strategy')
      setStrategies(data.strategies ?? [])
      setShowPublishForm(false)
      setNewStratName('')
      setNewStratDesc('')
      setStatusMsg('Strategy published to the Copy-Trading Marketplace!')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Publish failed')
    } finally {
      setLoading(false)
    }
  }

  const handleSaveVault = async (useLocalDefault: boolean) => {
    setLoading(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const payload: Record<string, unknown> = {
        useLocalDefault,
      }
      if (!useLocalDefault && vaultConfig) {
        payload.exchangeId = vaultConfig.exchangeId
        payload.notionalUsd = vaultConfig.notionalUsd
        payload.maxNotionalUsd = vaultConfig.maxNotionalUsd
        payload.dailyLossLimitUsd = vaultConfig.dailyLossLimitUsd
        payload.maxDailyTrades = vaultConfig.maxDailyTrades
        payload.dryRun = vaultConfig.dryRun
        payload.testnet = vaultConfig.testnet
        if (vaultApiKey.trim()) payload.apiKey = vaultApiKey.trim()
        if (vaultSecret.trim()) payload.secret = vaultSecret.trim()
      }

      const res = await fetch('/api/saas/vault', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update vault')
      setVaultConfig(data.vaultConfig)
      setVaultApiKey('')
      setVaultSecret('')
      setStatusMsg(
        useLocalDefault
          ? 'Active Config: Inheriting Local Default Config (.env.local + /settings)'
          : 'Encrypted Tenant Credentials saved with AES-256-GCM in SaaS Vault!',
      )
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Vault update failed')
    } finally {
      setLoading(false)
    }
  }

  const handleUpgradeTier = async (targetTier: 'PRO' | 'VIP') => {
    setLoading(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const res = await fetch('/api/saas/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetTier,
          txHash: txHashInput.trim() || undefined,
          chainId: selectedChainId,
          tokenSymbol: 'USDT',
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Payment verification failed')
      setUser(data.user)
      setPayments(data.payments ?? [])
      setTxHashInput('')
      setStatusMsg(`Upgraded to ${targetTier} Tier! Tx verified: ${data.payment.txHash.slice(0, 14)}...`)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Subscription upgrade failed')
    } finally {
      setLoading(false)
    }
  }

  const activeSubsCount = strategies.filter((s) => s.isSubscribed).length
  const tierBadge = user?.tier ?? 'VIP'

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true)
          void loadSaasData()
        }}
        className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20"
        title="Open SaaS Cloud Bot, Copy-Trading Marketplace & Encrypted Vault"
      >
        <span>🌐 SaaS Hub</span>
        <span className="rounded-md bg-emerald-500/25 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200">
          {isLocalDefaultSession ? 'LOCAL DEV · VIP' : `${tierBadge}`}
        </span>
        {activeSubsCount > 0 && (
          <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
            {activeSubsCount} Copy
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-line bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-ink">
                    Web3 Cloud Bot & Copy-Trading SaaS Hub
                  </h2>
                  <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                    {isLocalDefaultSession
                      ? 'DEFAULT LOCAL CONFIG ACTIVE'
                      : `WALLET TENANT · ${user?.tier ?? 'PRO'}`}
                  </span>
                </div>
                <p className="text-xs text-muted">
                  {vaultConfig?.useLocalDefault
                    ? 'Using local default config (.env.local + /settings) for development. Switch to isolated tenant vault anytime.'
                    : `Using isolated AES-256-GCM encrypted vault for ${user?.displayName}`}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg border border-line bg-surface-2 px-2.5 py-1 text-xs font-bold text-muted hover:text-ink"
              >
                ✕ Close
              </button>
            </div>

            {/* Navigation Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-2/50 px-5 py-2.5">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('marketplace')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    activeTab === 'marketplace'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-subtle hover:text-ink'
                  }`}
                >
                  📈 Copy-Trading Marketplace ({strategies.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('vault')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    activeTab === 'vault'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-subtle hover:text-ink'
                  }`}
                >
                  🔐 Wallet Auth & Local/Tenant Config
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('billing')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    activeTab === 'billing'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-subtle hover:text-ink'
                  }`}
                >
                  💎 USDT Crypto Subscriptions
                </button>
              </div>

              <div className="text-[11px] font-mono text-muted">
                Active Account: <strong className="text-ink">{user?.displayName ?? 'Local Dev'}</strong>
              </div>
            </div>

            {/* Alerts */}
            {(statusMsg || errorMsg) && (
              <div className="px-5 pt-3">
                {statusMsg && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300">
                    ✓ {statusMsg}
                  </div>
                )}
                {errorMsg && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                    ⚠ {errorMsg}
                  </div>
                )}
              </div>
            )}

            {/* Tab Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {activeTab === 'marketplace' && (
                <div className="space-y-4">
                  {/* Copy Allocation Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-2 p-3.5">
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <label className="flex items-center gap-1.5">
                        <span className="text-muted">Copy Allocation ($ USDT):</span>
                        <input
                          type="number"
                          min={10}
                          max={50000}
                          value={copyAllocationUsd}
                          onChange={(e) => setCopyAllocationUsd(Number(e.target.value))}
                          className="w-20 rounded-lg border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                        />
                      </label>
                      <label className="flex items-center gap-1.5">
                        <span className="text-muted">Max Risk / Trade (%):</span>
                        <input
                          type="number"
                          step={0.25}
                          min={0.5}
                          max={5}
                          value={copyRiskPct}
                          onChange={(e) => setCopyRiskPct(Number(e.target.value))}
                          className="w-16 rounded-lg border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={copyAutoExecute}
                          onChange={(e) => setCopyAutoExecute(e.target.checked)}
                        />
                        <span className="text-ink font-semibold">Auto-Execute Orders (7 Guards Enforced)</span>
                      </label>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowPublishForm(!showPublishForm)}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      {showPublishForm ? 'Cancel' : '+ Publish Strategy'}
                    </button>
                  </div>

                  {/* Publish New Strategy Form */}
                  {showPublishForm && (
                    <form
                      onSubmit={handlePublishStrategy}
                      className="rounded-xl border border-emerald-500/30 bg-surface-2 p-4 space-y-3"
                    >
                      <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                        Publish Strategy to SaaS Copy-Trading Marketplace
                      </h4>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <input
                          type="text"
                          required
                          placeholder="Strategy Name (e.g. Cyber & One Gainer Bot)"
                          value={newStratName}
                          onChange={(e) => setNewStratName(e.target.value)}
                          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink"
                        />
                        <select
                          value={newStratArchetype}
                          onChange={(e) => setNewStratArchetype(e.target.value as any)}
                          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink"
                        >
                          <option value="AI_GAINER">AI Gainer & VWAP Breakout</option>
                          <option value="TREND">15m/1h Trend Confluence</option>
                          <option value="BREAKOUT">Volatility Squeeze Breakout</option>
                          <option value="SCALP">Intraday Reversal Scalper</option>
                        </select>
                        <input
                          type="text"
                          value={newStratSymbols}
                          onChange={(e) => setNewStratSymbols(e.target.value)}
                          placeholder="ETH/USDT, CYBER/USDT, ONE/USDT"
                          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink font-mono"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <input
                          type="text"
                          placeholder="Strategy thesis & risk rules..."
                          value={newStratDesc}
                          onChange={(e) => setNewStratDesc(e.target.value)}
                          className="flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink"
                        />
                        <label className="flex items-center gap-1.5 text-xs text-muted">
                          <span>Fee ($ USDT/mo):</span>
                          <input
                            type="number"
                            min={0}
                            max={500}
                            value={newStratFee}
                            onChange={(e) => setNewStratFee(Number(e.target.value))}
                            className="w-16 rounded-lg border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={loading}
                          className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-black hover:bg-emerald-400"
                        >
                          Publish Now
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Strategy Cards Grid */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {strategies.map((strat) => (
                      <div
                        key={strat.id}
                        className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                          strat.isSubscribed
                            ? 'border-emerald-500/50 bg-emerald-500/5'
                            : 'border-line bg-surface-2/60'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                                {strat.archetype} · {strat.timeframe}
                              </span>
                              <h3 className="mt-1 text-sm font-bold text-ink">{strat.name}</h3>
                              <p className="text-[11px] text-subtle">By {strat.creatorName}</p>
                            </div>
                            <div className="text-right font-mono">
                              <span className="text-sm font-bold text-up">
                                +{strat.totalReturnPct.toFixed(1)}%
                              </span>
                              <p className="text-[10px] text-muted">
                                {strat.monthlyFeeUsdt === 0 ? 'FREE' : `$${strat.monthlyFeeUsdt} USDT/mo`}
                              </p>
                            </div>
                          </div>

                          <p className="mt-2 text-xs text-muted leading-relaxed">
                            {strat.description}
                          </p>

                          {/* Target Coin Pills */}
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {strat.targetSymbols.map((sym) => (
                              <button
                                key={sym}
                                type="button"
                                onClick={() => {
                                  if (onSelectSymbol) {
                                    onSelectSymbol(sym)
                                    setOpen(false)
                                  }
                                }}
                                className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold text-ink hover:border-emerald-500/50 hover:text-emerald-300"
                                title="Click to load this coin in chart"
                              >
                                {sym}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="mt-4 border-t border-line/60 pt-3">
                          <div className="grid grid-cols-4 gap-2 text-center font-mono text-xs">
                            <div>
                              <p className="text-[10px] text-muted">Win Rate</p>
                              <p className="font-bold text-ink">{strat.winRatePct}%</p>
                            </div>
                            <div>
                              <p className="text-[10px] text-muted">Max DD</p>
                              <p className="font-bold text-amber-300">-{strat.maxDrawdownPct}%</p>
                            </div>
                            <div>
                              <p className="text-[10px] text-muted">Sharpe</p>
                              <p className="font-bold text-ink">{strat.sharpeRatio}</p>
                            </div>
                            <div>
                              <p className="text-[10px] text-muted">Copiers</p>
                              <p className="font-bold text-emerald-300">{strat.subscribersCount}</p>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => handleToggleCopyStrategy(strat)}
                            className={`mt-3 w-full rounded-xl py-2 text-xs font-bold transition ${
                              strat.isSubscribed
                                ? 'border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                : 'bg-emerald-500 text-black hover:bg-emerald-400'
                            }`}
                          >
                            {strat.isSubscribed
                              ? `✓ Copying Active ($${strat.userSubscription?.allocationUsd ?? copyAllocationUsd}) · Click to Pause`
                              : `Copy Strategy ($${copyAllocationUsd} USDT)`}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'vault' && (
                <div className="space-y-4">
                  {/* Local Dev Default Banner */}
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold text-emerald-300">
                          🛠 Local Development Default Configuration Mode
                        </h3>
                        <p className="mt-0.5 text-xs text-muted">
                          By default, the SaaS engine inherits your local <code className="text-ink">.env.local</code> and{' '}
                          <code className="text-ink">/settings</code> configuration so local development works with zero extra setup.
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => handleSaveVault(true)}
                          className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                            vaultConfig?.useLocalDefault
                              ? 'bg-emerald-500 text-black'
                              : 'border border-line bg-surface text-ink hover:bg-surface-3'
                          }`}
                        >
                          {vaultConfig?.useLocalDefault
                            ? '✓ Using Local Default Config'
                            : 'Use Local Default Config'}
                        </button>
                        {!isLocalDefaultSession && (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={handleUseLocalDefaultSession}
                            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-muted hover:text-ink"
                          >
                            Reset to Local Dev Owner
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Web3 Wallet Sign-In Section */}
                  <div className="rounded-xl border border-line bg-surface-2 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-ink">
                          Web3 Wallet Tenant Authentication (SIWE / EIP-4361)
                        </h4>
                        <p className="text-xs text-muted">
                          Current Session: <span className="font-mono text-ink">{user?.walletAddress}</span> ({user?.tier})
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleSiweLogin}
                        className="rounded-xl bg-indigo-500 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-400"
                      >
                        {isConnected && address
                          ? `⚡ Sign In with Connected Wallet (${address.slice(0, 6)}...${address.slice(-4)})`
                          : '⚡ Test Multi-Tenant Wallet Login (Dev SIWE)'}
                      </button>
                    </div>
                  </div>

                  {/* Isolated Tenant AES-256-GCM Exchange Key Vault */}
                  <div className="rounded-xl border border-line bg-surface-2 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-ink">
                          AES-256-GCM Encrypted Tenant Exchange Vault
                        </h4>
                        <p className="text-xs text-muted">
                          Status:{' '}
                          {vaultConfig?.useLocalDefault
                            ? `Inheriting Local Config (${vaultConfig.keyMasked ?? 'No env key set'})`
                            : `Isolated Tenant Key (${vaultConfig?.keyMasked ?? 'Not set'})`}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <input
                        type="password"
                        placeholder="Tenant Exchange API Key (Encrypted with AES-256-GCM)"
                        value={vaultApiKey}
                        onChange={(e) => setVaultApiKey(e.target.value)}
                        className="rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink font-mono"
                      />
                      <input
                        type="password"
                        placeholder="Tenant Exchange API Secret (Encrypted with AES-256-GCM)"
                        value={vaultSecret}
                        onChange={(e) => setVaultSecret(e.target.value)}
                        className="rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink font-mono"
                      />
                    </div>

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => handleSaveVault(false)}
                        className="rounded-xl border border-emerald-500/40 bg-emerald-500/20 px-4 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30"
                      >
                        Save & Switch to Isolated Tenant Vault
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'billing' && (
                <div className="space-y-4">
                  {/* Treasury Info */}
                  <div className="rounded-xl border border-line bg-surface-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-ink">
                          On-Chain USDT / USDC Subscription Checkout
                        </h4>
                        <p className="text-xs text-muted">
                          Send USDT/USDC on BSC, Ethereum, Arbitrum, or Base to Treasury:{' '}
                          <code className="font-mono text-emerald-300">{treasuryWallet}</code>
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <select
                          value={selectedChainId}
                          onChange={(e) => setSelectedChainId(Number(e.target.value))}
                          className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink"
                        >
                          <option value={56}>BNB Smart Chain (BEP-20)</option>
                          <option value={1}>Ethereum (ERC-20)</option>
                          <option value={42161}>Arbitrum One</option>
                          <option value={8453}>Base Mainnet</option>
                        </select>
                        <input
                          type="text"
                          placeholder="0x... TxHash (Optional in Dev Mode)"
                          value={txHashInput}
                          onChange={(e) => setTxHashInput(e.target.value)}
                          className="w-56 rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Pricing Cards */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {plans.map((plan) => {
                      const isCurrent = user?.tier === plan.tier
                      return (
                        <div
                          key={plan.tier}
                          className={`flex flex-col justify-between rounded-xl border p-4 ${
                            isCurrent
                              ? 'border-emerald-500 bg-emerald-500/10'
                              : 'border-line bg-surface-2/60'
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between">
                              <span className="font-mono text-xs font-bold uppercase text-emerald-300">
                                {plan.tier}
                              </span>
                              {isCurrent && (
                                <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                  ACTIVE PLAN
                                </span>
                              )}
                            </div>
                            <h3 className="mt-1 text-base font-bold text-ink">{plan.name}</h3>
                            <p className="mt-1 font-mono text-xl font-black text-ink">
                              ${plan.monthlyPriceUsdt}{' '}
                              <span className="text-xs font-normal text-muted">USDT / month</span>
                            </p>
                            <p className="mt-1 text-xs text-muted">{plan.tagline}</p>

                            <ul className="mt-3 space-y-1.5 text-xs text-subtle">
                              {plan.features.map((f) => (
                                <li key={f} className="flex items-start gap-1.5">
                                  <span className="text-emerald-400">✓</span>
                                  <span>{f}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="mt-4 pt-3 border-t border-line/60">
                            {plan.tier === 'FREE' ? (
                              <span className="block text-center text-xs text-muted py-1.5">
                                Included Base Tier
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleUpgradeTier(plan.tier as 'PRO' | 'VIP')}
                                className="w-full rounded-xl bg-emerald-500 py-2 text-xs font-bold text-black hover:bg-emerald-400"
                              >
                                {isCurrent
                                  ? `Extend ${plan.name} (+30 Days)`
                                  : `Unlock ${plan.name} (${plan.monthlyPriceUsdt} USDT)`}
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Verified Payments Log */}
                  {payments.length > 0 && (
                    <div className="rounded-xl border border-line bg-surface-2 p-3.5">
                      <h4 className="text-xs font-bold text-ink mb-2">
                        Verified On-Chain Subscription Receipts
                      </h4>
                      <div className="space-y-1.5 text-xs font-mono">
                        {payments.map((p) => (
                          <div
                            key={p.id}
                            className="flex items-center justify-between rounded-lg bg-surface px-3 py-1.5"
                          >
                            <span className="text-emerald-300 font-bold">{p.targetTier}</span>
                            <span className="text-ink">${p.amountUsd} {p.tokenSymbol}</span>
                            <span className="text-muted truncate max-w-[220px]">{p.txHash}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
