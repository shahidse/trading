'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TargetProfitMode } from '@/lib/exchange/allocation'

export type TargetProfitConfig = {
  /** Desired profit in USDT per trade (e.g. 3, 5, 10). */
  targetProfitUsd: number
  /** Capital deployed per trade in USDT (used in 'fixed-investment' mode). */
  investmentUsd: number
  /** 'fixed-investment' solves TP/SL prices; 'signal-targets' solves required capital. */
  mode: TargetProfitMode
  /** Reward:Risk ratio used to derive Stop Loss in 'fixed-investment' mode. */
  riskRewardRatio: number
  /** Include 0.2% Binance Spot round-trip fee (0.1% buy + 0.1% sell). */
  includeFees: boolean
}

export const DEFAULT_TARGET_PROFIT_CONFIG: TargetProfitConfig = {
  targetProfitUsd: 5,
  investmentUsd: 100,
  mode: 'fixed-investment',
  riskRewardRatio: 2,
  includeFees: false,
}

const STORAGE_KEY = 'eth_signal_target_profit_config'
const SYNC_EVENT = 'eth_signal_target_profit_changed'

// Track whether we already hydrated from /api/trades once in this page session
let hydratedFromServer = false
let serverHydratePromise: Promise<Partial<TargetProfitConfig> | null> | null = null

function sanitizeConfig(raw: Partial<TargetProfitConfig> | null | undefined): TargetProfitConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_TARGET_PROFIT_CONFIG
  const targetProfitUsd =
    typeof raw.targetProfitUsd === 'number' && Number.isFinite(raw.targetProfitUsd) && raw.targetProfitUsd > 0
      ? raw.targetProfitUsd
      : DEFAULT_TARGET_PROFIT_CONFIG.targetProfitUsd
  const investmentUsd =
    typeof raw.investmentUsd === 'number' && Number.isFinite(raw.investmentUsd) && raw.investmentUsd > 0
      ? raw.investmentUsd
      : DEFAULT_TARGET_PROFIT_CONFIG.investmentUsd
  const mode: TargetProfitMode =
    raw.mode === 'signal-targets' || raw.mode === 'fixed-investment'
      ? raw.mode
      : DEFAULT_TARGET_PROFIT_CONFIG.mode
  const riskRewardRatio =
    typeof raw.riskRewardRatio === 'number' && Number.isFinite(raw.riskRewardRatio) && raw.riskRewardRatio > 0
      ? Math.min(Math.max(raw.riskRewardRatio, 0.25), 20)
      : DEFAULT_TARGET_PROFIT_CONFIG.riskRewardRatio
  const includeFees =
    typeof raw.includeFees === 'boolean' ? raw.includeFees : DEFAULT_TARGET_PROFIT_CONFIG.includeFees

  return { targetProfitUsd, investmentUsd, mode, riskRewardRatio, includeFees }
}

export function readLocalTargetProfitConfig(): TargetProfitConfig | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return sanitizeConfig(JSON.parse(raw) as Partial<TargetProfitConfig>)
  } catch {
    return null
  }
}

export function persistLocalTargetProfitConfig(config: TargetProfitConfig): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
    window.dispatchEvent(new CustomEvent<TargetProfitConfig>(SYNC_EVENT, { detail: config }))
  } catch {
    // Ignore storage quota / private mode errors
  }
}

async function fetchServerTargetProfitConfig(): Promise<Partial<TargetProfitConfig> | null> {
  if (serverHydratePromise) return serverHydratePromise
  serverHydratePromise = fetch('/api/trades')
    .then(async (res) => {
      if (!res.ok) return null
      const json = (await res.json()) as {
        settings?: {
          notionalUsd?: number
          targetProfitUsd?: number
          targetProfitInvestmentUsd?: number
          targetProfitMode?: TargetProfitMode
          targetProfitRiskReward?: number
          targetProfitIncludeFees?: boolean
        }
      }
      const s = json.settings
      if (!s) return null
      return {
        targetProfitUsd: s.targetProfitUsd,
        investmentUsd: s.targetProfitInvestmentUsd ?? s.notionalUsd,
        mode: s.targetProfitMode,
        riskRewardRatio: s.targetProfitRiskReward,
        includeFees: s.targetProfitIncludeFees,
      }
    })
    .catch(() => null)
  return serverHydratePromise
}

/**
 * Shared client hook for the USDT Profit Goal configuration.
 * Keeps all dashboard cards (TradePlanCard, HotCoinsRadar, FutureGainersPredictor)
 * synced in real time and persists edits to localStorage + SQLite (/api/trades).
 */
export function useTargetProfitConfig() {
  const [config, setConfig] = useState<TargetProfitConfig>(DEFAULT_TARGET_PROFIT_CONFIG)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const local = readLocalTargetProfitConfig()
    if (local) {
      setConfig(local)
    }

    if (!hydratedFromServer) {
      hydratedFromServer = true
      void fetchServerTargetProfitConfig().then((serverCfg) => {
        // Only apply server values if user hasn't already customized locally,
        // or merge missing defaults from server
        if (!local && serverCfg) {
          const merged = sanitizeConfig(serverCfg)
          setConfig(merged)
          persistLocalTargetProfitConfig(merged)
        }
      })
    }

    const onSync = (event: Event) => {
      const custom = event as CustomEvent<TargetProfitConfig>
      if (custom.detail) {
        setConfig(sanitizeConfig(custom.detail))
      }
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        const updated = readLocalTargetProfitConfig()
        if (updated) setConfig(updated)
      }
    }

    window.addEventListener(SYNC_EVENT, onSync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const updateConfig = useCallback((patch: Partial<TargetProfitConfig>) => {
    setConfig((prev) => {
      const next = sanitizeConfig({ ...prev, ...patch })
      persistLocalTargetProfitConfig(next)

      // Debounce persistence to SQLite (/api/trades) so `/settings` stays in sync
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        void fetch('/api/trades', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            targetProfitUsd: next.targetProfitUsd,
            targetProfitInvestmentUsd: next.investmentUsd,
            targetProfitMode: next.mode,
            targetProfitRiskReward: next.riskRewardRatio,
            targetProfitIncludeFees: next.includeFees,
          }),
        }).catch(() => {
          // Silently ignore in stateless / offline environments
        })
      }, 600)

      return next
    })
  }, [])

  return { config, updateConfig }
}
