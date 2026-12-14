import { PublicKey } from '@solana/web3.js'

import { TOKEN_PROGRAM_ID, USDC_MINT, VAULT_LEN, connection, formatBaseUnits } from './vault'

export interface TokenHolding {
  mint: string
  account: string
  amount: number
  decimals: number
}

const solCache = new Map<string, number>()
const tokenCache = new Map<string, TokenHolding[]>()
let rentMinCache: number | null = null

export async function getSolBalance(address: PublicKey, force = false): Promise<number> {
  const key = address.toBase58()
  if (!force) {
    const cached = solCache.get(key)
    if (cached !== undefined) {
      return cached
    }
  }
  const lamports = await connection.getBalance(address, 'confirmed')
  solCache.set(key, lamports)
  return lamports
}

export async function getTokenHoldings(owner: PublicKey, force = false): Promise<TokenHolding[]> {
  const key = owner.toBase58()
  if (!force) {
    const cached = tokenCache.get(key)
    if (cached) {
      return cached
    }
  }
  const response = await connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, 'confirmed')
  const byMint = new Map<string, TokenHolding>()
  for (const item of response.value) {
    const data = item.account.data
    if (!('parsed' in data)) {
      continue
    }
    const info = data.parsed?.info
    const mint = info?.mint
    const tokenAmount = info?.tokenAmount
    if (typeof mint !== 'string' || !tokenAmount) {
      continue
    }
    const amount = Number(tokenAmount.amount)
    const decimals = Number(tokenAmount.decimals)
    if (!Number.isFinite(amount) || !Number.isFinite(decimals)) {
      continue
    }
    const holding: TokenHolding = {
      mint,
      account: item.pubkey.toBase58(),
      amount,
      decimals,
    }
    const existing = byMint.get(mint)
    if (!existing || amount > existing.amount) {
      byMint.set(mint, holding)
    }
  }
  const holdings = Array.from(byMint.values())
  tokenCache.set(key, holdings)
  return holdings
}

export async function getTokenAccountAmount(address: PublicKey): Promise<number> {
  try {
    const balance = await connection.getTokenAccountBalance(address, 'confirmed')
    return Number(balance.value.amount)
  } catch {
    return 0
  }
}

export async function getVaultRentMinimum(): Promise<number> {
  if (rentMinCache === null) {
    rentMinCache = await connection.getMinimumBalanceForRentExemption(VAULT_LEN, 'confirmed')
  }
  return rentMinCache
}

export function assetSymbol(mint: string): string {
  return mint === USDC_MINT.toBase58() ? 'USDC' : `${mint.slice(0, 4)}...${mint.slice(-4)}`
}

export function formatTokenAmount(amount: number, decimals: number): string {
  return formatBaseUnits(amount, decimals)
}

export function sameTokenHoldings(a: TokenHolding[] | null, b: TokenHolding[]): boolean {
  if (!a || a.length !== b.length) {
    return false
  }
  return a.every(
    (token, index) =>
      token.mint === b[index].mint &&
      token.account === b[index].account &&
      token.amount === b[index].amount &&
      token.decimals === b[index].decimals,
  )
}
