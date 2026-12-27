import React, { useRef } from './react.ts'
import { createMediaPlayer, type PlayerProps } from './media-playback.ts'

export function MediaPlayer(props: PlayerProps) {
  const host = useRef(null as HTMLSpanElement | null)
  const callbacks = useRef(props)
  React.useLayoutEffect(() => { callbacks.current = props })
  React.useLayoutEffect(() => {
    const player = createMediaPlayer({
      ...props,
      onPlaying: active => callbacks.current.onPlaying?.(active),
      onReady: () => callbacks.current.onReady?.(),
      onError: () => callbacks.current.onError?.(),
    })
    host.current.append(player.root)
    return player.dispose
  }, [props.src, props.video, props.compact, props.preload, props.autoPlay, props.label])
  return <span ref={host} style={{ display: 'contents' }} />
}
