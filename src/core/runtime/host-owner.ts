import { isIPv4 } from 'node:net'

interface HostPeer {
  principal?: { kind?: string }
  signal?: AbortSignal
}

const peers = new WeakMap<object, HostPeer>()

export function bindHostPeer(req: object, peer?: HostPeer) {
  if (peer === undefined) peers.delete(req)
  else peers.set(req, peer)
}

export function isHostOwner(ctx, req: object) {
  try {
    const peer: HostPeer = peers.has(req)
      ? peers.get(req)
      : ctx?.get?.('connection', false)?.admit?.(req)?.peer
    return peer?.principal?.kind === 'owner' && !peer.signal?.aborted
  } catch {
    return false
  }
}

export function isLanAddress(address: string) {
  if (!isIPv4(address)) return false
  const [first, second] = address.split('.').map(Number)
  return (
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 169 && second === 254)
  )
}
