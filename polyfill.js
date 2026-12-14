import { Buffer } from 'buffer'
import { install } from 'react-native-quick-crypto'

install()

// web3.js and MWA expect a global Buffer in the React Native runtime.
if (!global.Buffer) {
  global.Buffer = Buffer
}
