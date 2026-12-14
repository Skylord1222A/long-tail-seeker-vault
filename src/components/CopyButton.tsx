import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import * as Clipboard from 'expo-clipboard'

import { colors } from '../theme'

interface CopyButtonProps {
  value: string
  label?: string
}

export function CopyButton({ value, label = 'Copy' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) {
      return
    }
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? 'Copied' : `${label} to clipboard`}
      onPress={async () => {
        await Clipboard.setStringAsync(value)
        setCopied(true)
      }}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Text style={styles.text}>{copied ? 'Copied' : label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: {
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
    marginLeft: 8,
    marginTop: 1,
  },
  pressed: { opacity: 0.7 },
  text: { color: colors.accent, fontSize: 12, fontWeight: '700' },
})
