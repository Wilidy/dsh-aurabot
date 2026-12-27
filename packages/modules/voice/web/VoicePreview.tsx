import React, { useState } from '../../../../client/core/ui/react.ts'
import { FlowNumber } from '../../../../client/core/ui/CountText.tsx'
import { MediaPlayer } from '../../../../client/core/ui/MediaPlayer.tsx'

export function VoicePreview({ src, start }: { src: string; start: number }) {
  const [seconds, setSeconds] = useState('')
  return <div className="voice-preview-result">
    <span className="voice-preview-time" role="status">
      {seconds && <>试听耗时 <FlowNumber value={seconds} /> 秒</>}
    </span>
    <MediaPlayer src={src} preload="metadata" autoPlay onReady={() => {
      if (!seconds) setSeconds(((performance.now() - start) / 1000).toFixed(2))
    }} />
  </div>
}
