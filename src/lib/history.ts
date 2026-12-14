import bs58 from 'bs58'
import { PublicKey } from '@solana/web3.js'
import type { ConfirmedSignatureInfo, ParsedTransactionWithMeta, PartiallyDecodedInstruction } from '@solana/web3.js'

import { assetSymbol } from './assets'
import { PROGRAM_ID, connection, formatBaseUnits } from './vault'

export type HistoryKind = 'deposit' | 'withdraw'

export interface VaultHistoryEntry {
  signature: string
  blockTime: number | null
  kind: HistoryKind
  amount: number
  decimals: number
  symbol: string
  counterparty: string
  failed: boolean
}

const SIGNATURE_PAGE = 100
const MAX_PAGES = 10
const PARSE_CONCURRENCY = 5

const IX_DEPOSIT_SOL = 1
const IX_WITHDRAW_SOL = 2
const IX_DEPOSIT_TOKEN = 3
const IX_WITHDRAW_TOKEN = 4

interface DecodedVaultInstruction {
  tag: number
  amount: number
  accounts: string[]
}

function keyText(key: PublicKey | string): string {
  return typeof key === 'string' ? key : key.toBase58()
}

function decodeAmount(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint32(1, true) + view.getUint32(5, true) * 2 ** 32
}

/** Finds the first vault-program instruction (deposit/withdraw only). */
function findVaultInstruction(tx: ParsedTransactionWithMeta): DecodedVaultInstruction | null {
  const instructions = tx.transaction.message.instructions
  for (const instruction of instructions) {
    if ('parsed' in instruction) {
      continue
    }
    const decoded = instruction as PartiallyDecodedInstruction
    if (!decoded.programId.equals(PROGRAM_ID)) {
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = bs58.decode(decoded.data)
    } catch {
      continue
    }
    if (bytes.length !== 9) {
      continue
    }
    const tag = bytes[0]
    if (tag !== IX_DEPOSIT_SOL && tag !== IX_WITHDRAW_SOL && tag !== IX_DEPOSIT_TOKEN && tag !== IX_WITHDRAW_TOKEN) {
      continue
    }
    return {
      tag,
      amount: decodeAmount(bytes),
      accounts: decoded.accounts.map(keyText),
    }
  }
  return null
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) {
        return
      }
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

async function fetchMintDecimals(mints: string[]): Promise<Map<string, number>> {
  const unique = Array.from(new Set(mints))
  const decimals = new Map<string, number>()
  await mapWithConcurrency(unique, 3, async (mint) => {
    try {
      const info = await connection.getParsedAccountInfo(new PublicKey(mint), 'confirmed')
      const data = info.value?.data
      if (data && 'parsed' in data) {
        const value = data.parsed?.info?.decimals
        if (typeof value === 'number') {
          decimals.set(mint, value)
        }
      }
    } catch {
      // Default to 0 decimals; the entry still shows the mint short name.
    }
  })
  return decimals
}

/**
 * Real on-chain history for one vault PDA: newest first, deposits/withdrawals
 * only, decoded from the vault program's instruction data.
 */
export async function fetchVaultHistory(vault: PublicKey): Promise<VaultHistoryEntry[]> {
  const signatureInfos: ConfirmedSignatureInfo[] = []
  let before: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await connection.getSignaturesForAddress(vault, { limit: SIGNATURE_PAGE, before }, 'confirmed')
    signatureInfos.push(...batch)
    if (batch.length < SIGNATURE_PAGE) {
      break
    }
    before = batch[batch.length - 1].signature
  }

  const transactions = await mapWithConcurrency(signatureInfos, PARSE_CONCURRENCY, (info) =>
    connection
      .getParsedTransaction(info.signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      })
      .catch(() => null),
  )

  const decoded: {
    info: ConfirmedSignatureInfo
    instruction: DecodedVaultInstruction
    mint: string | null
  }[] = []

  transactions.forEach((tx, index) => {
    if (!tx) {
      return
    }
    const instruction = findVaultInstruction(tx)
    if (!instruction) {
      return
    }
    let mint: string | null = null
    if (instruction.tag === IX_DEPOSIT_TOKEN || instruction.tag === IX_WITHDRAW_TOKEN) {
      mint = instruction.accounts[2] ?? null
    }
    decoded.push({ info: signatureInfos[index], instruction, mint })
  })

  const decimalsByMint = await fetchMintDecimals(
    decoded.map((entry) => entry.mint).filter((mint): mint is string => mint !== null),
  )

  return decoded
    .sort((a, b) => (b.info.blockTime ?? 0) - (a.info.blockTime ?? 0))
    .map(({ info, instruction, mint }) => {
      const decimals = mint ? (decimalsByMint.get(mint) ?? 0) : 9
      const isToken = instruction.tag === IX_DEPOSIT_TOKEN || instruction.tag === IX_WITHDRAW_TOKEN
      const isDeposit = instruction.tag === IX_DEPOSIT_SOL || instruction.tag === IX_DEPOSIT_TOKEN
      // SOL deposit: depositor. SOL withdraw: destination wallet.
      // Token deposit: depositor wallet. Token withdraw: destination token account.
      const counterpartyIndex = isDeposit ? 0 : isToken ? 4 : 2
      return {
        signature: info.signature,
        blockTime: info.blockTime ?? null,
        kind: isDeposit ? 'deposit' : 'withdraw',
        amount: instruction.amount,
        decimals,
        symbol: mint ? assetSymbol(mint) : 'SOL',
        counterparty: instruction.accounts[counterpartyIndex] ?? '',
        failed: info.err !== null,
      }
    })
}

export function formatHistoryAmount(entry: VaultHistoryEntry): string {
  return `${formatBaseUnits(entry.amount, entry.decimals)} ${entry.symbol}`
}

export function maskHistoryAddress(address: string): string {
  if (address.length <= 10) {
    return address
  }
  return `${address.slice(0, 4)}...${address.slice(-4)}`
}
