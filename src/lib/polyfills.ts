import { Buffer } from 'buffer'
import * as Crypto from 'expo-crypto'

type CryptoShim = {
  getRandomValues?: (array: Uint8Array) => Uint8Array
}

const shimmed = globalThis as unknown as {
  Buffer?: typeof Buffer
  crypto?: CryptoShim
}

if (!shimmed.Buffer) {
  shimmed.Buffer = Buffer
}

if (!shimmed.crypto) {
  shimmed.crypto = {}
}

if (!shimmed.crypto.getRandomValues) {
  shimmed.crypto.getRandomValues = (array: Uint8Array) => Crypto.getRandomValues(array)
}

export {}
