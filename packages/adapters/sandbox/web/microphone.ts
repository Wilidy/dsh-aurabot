function wav(chunks: Int16Array[], rate: number) {
  const size = chunks.reduce((n, part) => n + part.byteLength, 0)
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const tag = (offset: number, text: string) =>
    new Uint8Array(header, offset, text.length).set(new TextEncoder().encode(text))
  tag(0, 'RIFF')
  view.setUint32(4, size + 36, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, size, true)
  return new File([header, ...chunks.map((part) => part.buffer as ArrayBuffer)], '录音.wav', {
    type: 'audio/wav',
  })
}

export function microphoneButton(
  button: HTMLButtonElement,
  status: HTMLElement,
  attach: (file: File) => void,
) {
  let session: AbortController | undefined
  let recorder: AudioWorkletNode | undefined
  function show(text: string) {
    status.textContent = text
    status.hidden = !text
  }
  function cancel() {
    session?.abort()
    session = undefined
    recorder = undefined
    button.setAttribute('aria-pressed', 'false')
    button.ariaLabel = '开始录音'
    show('')
  }
  async function start() {
    const controller = new AbortController()
    const { signal } = controller
    session = controller
    const streams: MediaStream[] = []
    let ctx: AudioContext | undefined
    signal.addEventListener(
      'abort',
      () => {
        streams.forEach((stream) => stream.getTracks().forEach((track) => track.stop()))
        if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {})
      },
      { once: true },
    )
    async function open(audio: MediaTrackConstraints) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio })
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop())
        signal.throwIfAborted()
      }
      streams.push(stream)
      return stream
    }
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw Error('录音需要 HTTPS 或本机 localhost，并允许浏览器使用麦克风。')
      show('正在打开麦克风，点击可取消')
      button.ariaLabel = '取消打开麦克风'

      ctx = new AudioContext({ sampleRate: 16000 })
      await ctx.resume()
      signal.throwIfAborted()
      const first = await open({ channelCount: 1 })
      const track = first.getAudioTracks()[0]
      const devices = await navigator.mediaDevices.enumerateDevices()
      signal.throwIfAborted()
      const used = track.getSettings()
      const defaultAlias = !used.deviceId || ['default', 'communications'].includes(used.deviceId)
      const primaryId =
        defaultAlias && used.groupId
          ? devices.find(
              (d) =>
                d.kind === 'audioinput' &&
                d.groupId === used.groupId &&
                !['default', 'communications'].includes(d.deviceId),
            )?.deviceId
          : used.deviceId
      const others = devices.filter(
        (d) =>
          d.kind === 'audioinput' &&
          d.deviceId &&
          !['default', 'communications', primaryId].includes(d.deviceId),
      )
      await ctx.audioWorklet.addModule('/microphone-worklet.mjs')
      signal.throwIfAborted()
      const node = new AudioWorkletNode(ctx, 'sandbox-microphone', {
        numberOfInputs: others.length + 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      })
      recorder = node

      node.connect(ctx.destination)
      const labels = [
        track.label || '默认麦克风',
        ...others.map((d, i) => d.label || '麦克风 ' + (i + 2)),
      ]
      const recording = (i: number) => show('录音中 · ' + labels[i] + ' · 点击停止')
      const chunks: Int16Array[] = []
      node.port.onmessage = ({ data }) => {
        if (signal.aborted) return
        if (data === 'done') {
          const file = chunks.length ? wav(chunks, ctx.sampleRate) : null
          cancel()
          if (file) attach(file)
          else show('未录到音频，请检查麦克风后重试。')
        } else if (data instanceof Int16Array) chunks.push(data)
        else recording(data.active)
      }
      ctx.createMediaStreamSource(first).connect(node, 0, 0)
      button.ariaLabel = '停止录音'
      button.setAttribute('aria-pressed', 'true')
      recording(0)
      const limit = window.setTimeout(() => node.port.postMessage('stop'), 120000)
      signal.addEventListener('abort', () => window.clearTimeout(limit), { once: true })

      await Promise.allSettled(
        others.map(async (d, i) => {
          const stream = await open({ deviceId: { exact: d.deviceId }, channelCount: 1 })
          if (!signal.aborted) ctx.createMediaStreamSource(stream).connect(node, 0, i + 1)
        }),
      )
    } catch (error) {
      if (signal.aborted) return
      cancel()
      show(
        error.name === 'NotAllowedError'
          ? '麦克风权限未开启，请在浏览器中允许录音。'
          : '无法录音：' + error.message,
      )
    }
  }
  button.onclick = () => {
    if (recorder) recorder.port.postMessage('stop')
    else if (session) cancel()
    else void start()
  }
  window.addEventListener('pagehide', cancel)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && session) cancel()
  })
  return cancel
}
