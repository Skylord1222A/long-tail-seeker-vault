import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native'

import { CopyButton } from '../components/CopyButton'
import { fetchVaultHistory, formatHistoryAmount, maskHistoryAddress } from '../lib/history'
import type { VaultHistoryEntry } from '../lib/history'
import { colors, monoFont } from '../theme'
import { ActiveVault, EXPLORER_TX } from '../lib/vault'

interface HistoryScreenProps {
  vault: ActiveVault
}

function formatWhen(blockTime: number | null): string {
  if (blockTime === null) {
    return 'Time unavailable'
  }
  return new Date(blockTime * 1000).toLocaleString()
}

export function HistoryScreen({ vault }: HistoryScreenProps) {
  const [entries, setEntries] = useState<VaultHistoryEntry[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const load = useCallback(async () => {
    const id = requestId.current + 1
    requestId.current = id
    setBusy(true)
    setError(null)
    try {
      const list = await fetchVaultHistory(vault.address)
      if (id === requestId.current) {
        setEntries(list)
      }
    } catch (failure) {
      if (id === requestId.current) {
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    } finally {
      if (id === requestId.current) {
        setBusy(false)
      }
    }
  }, [vault.address])

  useEffect(() => {
    // Kick the first fetch on a microtask so the effect itself does not set state synchronously.
    Promise.resolve()
      .then(load)
      .catch(() => undefined)
  }, [load])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        load().catch(() => undefined)
      }
    })
    return () => subscription.remove()
  }, [load])

  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.cardLabel}>Vault history</Text>
        <Text style={styles.cardMeta}>
          Real devnet transactions for this vault, newest first. Read from the chain; nothing here is mocked.
        </Text>
        <View style={styles.row}>
          <Text style={[styles.mono, styles.flexText]}>{vault.address.toBase58()}</Text>
          <CopyButton value={vault.address.toBase58()} />
        </View>
        {busy ? <ActivityIndicator color={colors.accent} size="small" /> : null}
        {error ? <Text style={styles.errorText}>History unavailable: {error}</Text> : null}
        <Pressable onPress={() => load().catch(() => undefined)} disabled={busy} style={styles.refreshButton}>
          <Text style={styles.refreshText}>Refresh history</Text>
        </Pressable>
      </View>

      {entries === null && busy ? (
        <View style={styles.card}>
          <Text style={styles.cardMeta}>Loading on-chain history...</Text>
        </View>
      ) : entries !== null && entries.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.emptyTitle}>No transactions yet</Text>
          <Text style={styles.cardMeta}>
            Deposits and withdrawals for this vault will appear here as soon as they are confirmed on devnet.
          </Text>
        </View>
      ) : (
        entries?.map((entry) => (
          <View key={entry.signature} style={styles.card}>
            <View style={styles.entryHeader}>
              <Text style={[styles.kindBadge, entry.kind === 'deposit' ? styles.depositBadge : styles.withdrawBadge]}>
                {entry.kind === 'deposit' ? 'Deposit' : 'Withdraw'}
              </Text>
              <Text style={[styles.statusBadge, entry.failed ? styles.failedText : styles.confirmedText]}>
                {entry.failed ? 'Failed' : 'Confirmed'}
              </Text>
            </View>
            <Text style={styles.amount}>{formatHistoryAmount(entry)}</Text>
            <Text style={styles.cardMeta}>{formatWhen(entry.blockTime)}</Text>
            <Text style={styles.cardMeta}>
              {entry.kind === 'deposit' ? 'From' : 'To'}:{' '}
              <Text style={styles.monoInline}>{maskHistoryAddress(entry.counterparty)}</Text>
              {entry.kind === 'withdraw' && entry.symbol !== 'SOL' ? ' (destination token account)' : ''}
            </Text>
            <Text style={styles.cardMeta}>Transaction signature</Text>
            <Text style={styles.mono}>{entry.signature}</Text>
            <Pressable onPress={() => Linking.openURL(EXPLORER_TX(entry.signature))}>
              <Text style={styles.link}>Open on Solana Explorer (devnet)</Text>
            </Pressable>
          </View>
        ))
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 16,
    marginBottom: 16,
  },
  cardLabel: { color: colors.text, fontSize: 16, fontWeight: '600', marginBottom: 8 },
  cardMeta: { color: colors.meta, fontSize: 13, marginBottom: 8, lineHeight: 18 },
  mono: {
    color: colors.mono,
    fontFamily: monoFont,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 6,
  },
  monoInline: { color: colors.mono, fontFamily: monoFont },
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  flexText: { flex: 1 },
  refreshButton: { alignSelf: 'flex-start', paddingVertical: 4 },
  refreshText: { color: colors.accent, fontSize: 12, fontWeight: '600' },
  errorText: { color: colors.danger, fontSize: 12, marginTop: 6, lineHeight: 17 },
  emptyTitle: {
    color: colors.warn,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 8,
  },
  entryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  kindBadge: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  depositBadge: { color: colors.accentText, backgroundColor: colors.accent },
  withdrawBadge: { color: colors.warn, backgroundColor: colors.warnBox },
  statusBadge: { fontSize: 12, fontWeight: '700' },
  confirmedText: { color: colors.accent },
  failedText: { color: colors.danger },
  amount: { color: colors.text, fontSize: 20, fontWeight: '700', marginBottom: 4 },
  link: { color: colors.accent, fontSize: 13, fontWeight: '600', marginTop: 6 },
})
