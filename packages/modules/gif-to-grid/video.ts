import { invokeFfmpeg, selectMotionKeyframes, type GifGridOptions } from './engine.ts'

const samples = 360
const sample = 'fps=2:round=up'
function input(file: string) {
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mpegts,mpeg,asf',
    '-threads',
    '2',
    '-i',
    file,
    '-map',
    '0:V:0',
    '-an',
    '-sn',
    '-dn',
  ]
}

async function jpeg(file: string, filter: string, options: GifGridOptions) {
  const { stdout } = await invokeFfmpeg(
    [
      ...input(file),
      '-vf',
      filter,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      '-c:v',
      'mjpeg',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    options,
  )
  if (stdout[0] !== 255 || stdout[1] !== 216) throw Error('视频没有可用画面')
  return stdout
}

export async function videoGrid(file: string, options: GifGridOptions) {
  const { stdout } = await invokeFfmpeg(
    [
      ...input(file),
      '-vf',
      sample + ',scale=64:64,format=gray',
      '-frames:v',
      String(samples + 1),
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    options,
  )
  const { indices } = selectMotionKeyframes(stdout.subarray(0, samples * 4096), {
    framePixels: 4096,
    maxFrames: options.maxFrames,
    changeThreshold: options.changeThreshold,
  })
  if (!indices.length) throw Error('视频没有可用画面')
  const n = Math.ceil(Math.sqrt(indices.length))
  const side = Math.min(640, Math.max(160, Math.round((options.cellMaxSide || 384) / 2) * 2))
  const size = side + ':' + side
  const color = '0x171a20'
  const buffer = await jpeg(
    file,
    [
      sample,
      'select=' + indices.map((i) => 'eq(n\\,' + i + ')').join('+'),
      'scale=' + size + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
      'setsar=1',
      'pad=' + size + ':(ow-iw)/2:(oh-ih)/2:' + color,
      'tile=' + n + 'x' + n + ':nb_frames=' + indices.length + ':padding=4:color=' + color,
    ].join(','),
    options,
  )
  return { buffer, indices, n, truncated: stdout.length > samples * 4096 }
}

export function videoFrame(file: string, index: number, options: GifGridOptions) {
  return jpeg(
    file,
    sample +
      ',select=eq(n\\,' +
      index +
      '),scale=1600:1600:force_original_aspect_ratio=decrease:force_divisible_by=2',
    options,
  )
}
