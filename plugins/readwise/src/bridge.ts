import { nativePlugin, network } from '@repeaty/plugin-api'
import { createReadwiseApi } from './api'
export const api = createReadwiseApi(nativePlugin, (input, signal) =>
  network.request(input, signal),
)
