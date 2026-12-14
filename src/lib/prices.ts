import * as SecureStore from 'expo-secure-store'

export interface MarketCoin {
  usd: number
  ngn: number | null
  usd24h: number | null
  ngn24h: number | null
  lastUpdatedAt: number | null
}

export interface MarketPrices {
  sol: MarketCoin
  usdc: MarketCoin
  fetchedAt: number
  stale: boolean
}

export interface MarketSnapshot {
  prices: MarketPrices | null
  error: string | null
}

// Keyless public endpoint: one batched call for both coins and both currencies.
// The free tier allows ~5 calls/min per shared IP, so the app keeps one shared
// cache and never fetches faster than MIN_REFRESH_MS.
const PUBLIC_API_URL =
  'https://api.coingecko.com/api/v3/simple/price' +
  '?ids=solana,usd-coin' +
  '&vs_currencies=usd,ngn' +
  '&include_24hr_change=true' +
  '&include_last_updated_at=true'

const CACHE_KEY = 'ltv_market_prices_v1'
const MIN_REFRESH_MS = 90_000
const BACKOFF_BASE_MS = 60_000
const BACKOFF_MAX_MS = 5 * 60_000

let cached: MarketPrices | null = null
let loadPromise: Promise<MarketSnapshot> | null = null
let lastAttemptAt = 0
let backoffUntil = 0
let failureCount = 0
let hydrated = false
let lastError: string | null = null

function parseCoin(raw: unknown): MarketCoin | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const value = raw as Record<string, unknown>
  const usd = value.usd
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) {
    return null
  }
  const numberOrNull = (input: unknown): number | null =>
    typeof input === 'number' && Number.isFinite(input) ? input : null
  return {
    usd,
    ngn: numberOrNull(value.ngn),
    usd24h: numberOrNull(value.usd_24h_change),
    ngn24h: numberOrNull(value.ngn_24h_change),
    lastUpdatedAt: numberOrNull(value.last_updated_at),
  }
}

function validSnapshot(value: MarketPrices): boolean {
  return (
    typeof value?.fetchedAt === 'number' &&
    Number.isFinite(value.fetchedAt) &&
    typeof value.sol?.usd === 'number' &&
    typeof value.usdc?.usd === 'number'
  )
}

async function hydrate(): Promise<void> {
  if (hydrated) {
    return
  }
  hydrated = true
  try {
    const stored = await SecureStore.getItemAsync(CACHE_KEY)
    if (stored) {
      const parsed = JSON.parse(stored) as MarketPrices
      if (validSnapshot(parsed)) {
        cached = { ...parsed, stale: true }
      }
    }
  } catch {
    // A corrupt cache is simply ignored; the first fetch replaces it.
  }
}

function present(snapshot: MarketPrices | null, stale: boolean): MarketSnapshot {
  return {
    prices: snapshot ? { ...snapshot, stale: snapshot.stale || stale } : null,
    error: lastError,
  }
}

export async function fetchMarketPrices(force = false): Promise<MarketSnapshot> {
  await hydrate()
  const now = Date.now()

  // A manual refresh is throttled to the same 90s window as the cache.
  if (cached && now - cached.fetchedAt < MIN_REFRESH_MS) {
    return present(cached, false)
  }
  if (loadPromise) {
    return loadPromise
  }
  if (now < backoffUntil) {
    return present(cached, true)
  }
  if (force && now - lastAttemptAt < MIN_REFRESH_MS) {
    return present(cached, true)
  }

  lastAttemptAt = now
  loadPromise = (async (): Promise<MarketSnapshot> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12_000)
    try {
      const response = await fetch(PUBLIC_API_URL, { signal: controller.signal })
      if (!response.ok) {
        throw new Error(`CoinGecko responded ${response.status}`)
      }
      const json = (await response.json()) as Record<string, unknown>
      const sol = parseCoin(json.solana)
      const usdc = parseCoin(json['usd-coin'])
      if (!sol || !usdc) {
        throw new Error('CoinGecko response is missing a required price')
      }
      const data: MarketPrices = {
        sol,
        usdc,
        fetchedAt: Date.now(),
        stale: false,
      }
      cached = data
      failureCount = 0
      backoffUntil = 0
      lastError = null
      void SecureStore.setItemAsync(CACHE_KEY, JSON.stringify(data)).catch(() => undefined)
      return { prices: data, error: null }
    } catch (error) {
      failureCount += 1
      backoffUntil = Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** (failureCount - 1), BACKOFF_MAX_MS)
      lastError = error instanceof Error ? error.message : 'CoinGecko request failed'
      return present(cached, true)
    } finally {
      clearTimeout(timeout)
      loadPromise = null
    }
  })()
  return loadPromise
}

export function formatUsd(value: number): string {
  const decimals = value < 1 ? 4 : 2
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`
}

export function formatNgn(value: number): string {
  return `₦${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
}

export function formatChange(value: number | null): string {
  if (value === null) {
    return '-'
  }
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

export const ATTRIBUTION = 'Data by CoinGecko API'
