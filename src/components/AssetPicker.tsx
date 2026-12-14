import { Pressable, StyleSheet, Text, View } from 'react-native'

import { colors, monoFont } from '../theme'

export interface AssetChoice {
  key: string
  label: string
  balance: string
}

interface AssetPickerProps {
  options: AssetChoice[]
  selected: string
  onSelect: (key: string) => void
}

export function AssetPicker({ options, selected, onSelect }: AssetPickerProps) {
  return (
    <View style={styles.wrap}>
      {options.map((option) => {
        const active = option.key === selected
        return (
          <Pressable
            key={option.key}
            onPress={() => onSelect(option.key)}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.label, active && styles.labelActive]}>{option.label}</Text>
            <Text style={[styles.balance, active && styles.balanceActive]}>{option.balance}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  chip: {
    borderWidth: 1,
    borderColor: colors.inputBorder,
    backgroundColor: colors.inputBg,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginRight: 8,
    marginBottom: 8,
  },
  chipActive: { backgroundColor: colors.chipBg, borderColor: colors.accent },
  label: { color: colors.text, fontSize: 13, fontWeight: '600' },
  labelActive: { color: colors.accent },
  balance: {
    color: colors.meta,
    fontFamily: monoFont,
    fontSize: 11,
    marginTop: 2,
  },
  balanceActive: { color: colors.text },
})
