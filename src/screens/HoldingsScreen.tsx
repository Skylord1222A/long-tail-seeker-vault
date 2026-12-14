import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, Share, StyleSheet, Text, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'

import { CopyButton } from '../components/CopyButton'
import type { TokenHolding } from '../lib/assets'
import { assetSymbol, formatTokenAmount, getSolBalance, getTokenHoldings } from '../lib/assets'
import { ATTRIBUTION, fetchMarketPrices, formatChange, formatNgn, formatUsd } from '../lib/prices'
import type { MarketSnapshot } from '../lib/prices'
import { colors, monoFont } from '../theme'
import { ActiveVault, USDC_MINT, formatSol } from '../lib/vault'

interface HoldingsScreenProps {
  vault: ActiveVault
}

export function HoldingsScreen({ vault }: HoldingsScreenProps) {
  const [market, setMarket] = useState<MarketSnapshot | null>(null)
  const [lamports, setLamports] = useState<number | null>(null)
  const [tokens, setTokens] = useState<TokenHolding[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const vaultKey = vault.address.toBase58()

  const load = useCallback(
    async (force = false) => {
      setBusy(true)
      setError(null)
      try {
        const [snapshot, vaultLamports, vaultTokens] = await Promise.all([
          fetchMarketPrices(force),
          getSolBalance(vault.address, true),
          getTokenHoldings(vault.address, true),
        ])
        setMarket(snapshot)
        setLamports(vaultLamports)
        setTokens(vaultTokens)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        setBusy(false)
      }
    },
    [vault.address],
  )

  useEffect(() => {
    const timer = setTimeout(() => {
      load(false).catch(() => undefined)
    }, 0)
    return () => clearTimeout(timer)
  }, [load])

  const prices = market?.prices ?? null
  const usdcHolding = useMemo(() => tokens?.find((token) => token.mint === USDC_MINT.toBase58()) ?? null, [tokens])
  const otherHoldings = useMemo(() => (tokens ?? []).filter((token) => token.mint !== USDC_MINT.toBase58()), [tokens])

  const solUi = lamports === null ? null : lamports / 1e9
  const usdcUi = usdcHolding ? usdcHolding.amount / 10 ** usdcHolding.decimals : 0

  const solUsd = solUi !== null && prices ? solUi * prices.sol.usd : null
  const usdcUsd = prices ? usdcUi * prices.usdc.usd : null
  const totalUsd = solUsd !== null && usdcUsd !== null ? solUsd + usdcUsd : null
  const totalNgn =
    solUi !== null && prices?.sol.ngn != null && prices?.usdc.ngn != null
      ? solUi * prices.sol.ngn + usdcUi * prices.usdc.ngn
      : null
  const solAllocation = totalUsd && solUsd !== null ? (solUsd / totalUsd) * 100 : null
  const usdcAllocation = totalUsd && usdcUsd !== null ? (usdcUsd / totalUsd) * 100 : null

  async function shareAddress() {
    try {
      await Share.share({
        title: 'Vault deposit address',
        message: vaultKey,
      })
    } catch {
      // The share sheet was dismissed or is unavailable.
    }
  }

  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Vault holdings</Text>
        {busy && lamports === null ? <ActivityIndicator color={colors.accent} size="small" /> : null}
        {error ? <Text style={styles.errorText}>Balances unavailable: {error}</Text> : null}

        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total vault value</Text>
          <Text style={styles.totalValue}>{totalUsd === null ? '-' : formatUsd(totalUsd)}</Text>
          <Text style={styles.totalNgn}>{totalNgn === null ? 'NGN unavailable' : formatNgn(totalNgn)}</Text>
        </View>

        <HoldingRow
          label="SOL"
          balance={solUi === null ? 'loading...' : `${formatSol(lamports ?? 0)} SOL`}
          price={prices ? `${formatUsd(prices.sol.usd)} · 24h ${formatChange(prices.sol.usd24h)}` : '-'}
          value={solUsd === null ? '-' : formatUsd(solUsd)}
          allocation={solAllocation === null ? '-' : `${solAllocation.toFixed(1)}%`}
        />
        <HoldingRow
          label="USDC"
          balance={`${formatTokenAmount(usdcHolding?.amount ?? 0, usdcHolding?.decimals ?? 6)} USDC`}
          price={prices ? `${formatUsd(prices.usdc.usd)} · 24h ${formatChange(prices.usdc.usd24h)}` : '-'}
          value={usdcUsd === null ? '-' : formatUsd(usdcUsd)}
          allocation={usdcAllocation === null ? '-' : `${usdcAllocation.toFixed(1)}%`}
        />

        {otherHoldings.map((token) => (
          <View key={token.mint} style={styles.otherRow}>
            <Text style={styles.otherSymbol}>{assetSymbol(token.mint)}</Text>
            <Text style={[styles.otherAmount, styles.mono]}>{formatTokenAmount(token.amount, token.decimals)}</Text>
            <Text style={styles.otherMeta}>no market price</Text>
          </View>
        ))}

        <Text style={styles.cardMeta}>
          {prices
            ? `${prices.stale ? 'Stale · ' : ''}Last updated ${new Date(prices.fetchedAt).toLocaleTimeString()}`
            : market?.error
              ? `Price unavailable: ${market.error}`
              : 'Price unavailable'}
        </Text>
        <Text style={styles.attribution}>{ATTRIBUTION}</Text>
        <Pressable onPress={() => load(true)} disabled={busy} style={styles.refreshButton}>
          <Text style={styles.refreshText}>{busy ? 'Refreshing...' : 'Refresh'}</Text>
        </Pressable>
        <Text style={styles.cardMeta}>
          Prices refresh at most every 90 seconds; balances are read fresh from devnet.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardLabel}>Deposit address</Text>
        <Text style={styles.cardMeta}>
          Anyone can send SOL or SPL tokens to this vault address. It is the vault PDA, not the owner wallet.
        </Text>
        <View style={styles.qrBox}>
          <QRCode value={vaultKey} size={176} backgroundColor="#ffffff" color="#0d140b" />
        </View>
        <Text style={[styles.mono, styles.address]}>{vaultKey}</Text>
        <View style={styles.buttonRow}>
          <Pressable onPress={shareAddress} style={styles.actionButton}>
            <Text style={styles.actionText}>Share</Text>
          </Pressable>
          <CopyButton value={vaultKey} />
        </View>
        <Text style={styles.cardMeta}>Scan with a phone wallet to copy the deposit address.</Text>
      </View>
    </View>
  )
}

function HoldingRow({
  label,
  balance,
  price,
  value,
  allocation,
}: {
  label: string
  balance: string
  price: string
  value: string
  allocation: string
}) {
  return (
    <View style={styles.holdingRow}>
      <View style={styles.holdingHead}>
        <Text style={styles.holdingSymbol}>{label}</Text>
        <Text style={styles.holdingBalance}>{balance}</Text>
      </View>
      <View style={styles.holdingHead}>
        <Text style={styles.holdingMeta}>{price}</Text>
        <Text style={styles.holdingValue}>
          {value} · {allocation}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 14,
    padding: 16,
  },
  cardLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  cardMeta: { color: colors.meta, fontSize: 12, lineHeight: 17, marginTop: 6 },
  mono: { fontFamily: monoFont },
  attribution: {
    color: colors.meta,
    fontSize: 11,
    marginTop: 8,
  },
  totalRow: { marginBottom: 10, marginTop: 4 },
  totalLabel: { color: colors.muted, fontSize: 13 },
  totalValue: {
    color: colors.text,
    fontSize: 28,
    fontWeight: '700',
    marginTop: 2,
  },
  totalNgn: { color: colors.meta, fontSize: 14, marginTop: 2 },
  holdingRow: {
    borderTopColor: colors.cardBorder,
    borderTopWidth: 1,
    paddingVertical: 10,
  },
  holdingHead: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  holdingSymbol: { color: colors.text, fontSize: 16, fontWeight: '700' },
  holdingBalance: { color: colors.text, fontSize: 14 },
  holdingMeta: { color: colors.meta, fontSize: 12, marginTop: 2 },
  holdingValue: { color: colors.text, fontSize: 13, marginTop: 2 },
  otherRow: {
    alignItems: 'center',
    borderTopColor: colors.cardBorder,
    borderTopWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  otherSymbol: { color: colors.text, fontSize: 13, fontWeight: '600' },
  otherAmount: { color: colors.mono, fontSize: 12 },
  otherMeta: { color: colors.meta, fontSize: 11 },
  refreshButton: {
    alignSelf: 'flex-start',
    backgroundColor: colors.chipBg,
    borderRadius: 8,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  refreshText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  qrBox: {
    alignItems: 'center',
    alignSelf: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    marginVertical: 16,
    padding: 14,
  },
  address: {
    color: colors.mono,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
  },
  buttonRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    marginTop: 12,
  },
  actionButton: {
    backgroundColor: colors.chipBg,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  actionText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  errorText: { color: colors.danger, fontSize: 12, marginTop: 6 },
})
