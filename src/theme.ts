import { Platform } from 'react-native'

export const colors = {
  bg: '#0d140b',
  card: '#162013',
  cardBorder: '#26351f',
  inputBg: '#0f170c',
  inputBorder: '#2c3d25',
  text: '#f2f7ee',
  muted: '#9db797',
  meta: '#8fa489',
  mono: '#d7e6d1',
  accent: '#8bd17c',
  accentText: '#0f1a0c',
  warn: '#f0c64d',
  warnBox: '#2a2410',
  warnBorder: '#6b5a1f',
  danger: '#d96b5f',
  chipBg: '#243d1f',
}

export const monoFont = Platform.OS === 'ios' ? 'Menlo' : 'monospace'
