import type { VideoLayout, VideoPoint } from '../../sdk/aurabot.js'
import { timecode } from './timeline.ts'

// A small transparent PAM overlay keeps the timestamps legible even in headless
// installations without system fonts or an FFmpeg build with drawtext.
const digits: Record<string, number[]> = {
  '0': [14,17,19,21,25,17,14], '1': [4,12,4,4,4,4,14],
  '2': [14,17,1,2,4,8,31], '3': [30,1,1,14,1,1,30],
  '4': [2,6,10,18,31,2,2], '5': [31,16,16,30,1,1,30],
  '6': [6,8,16,30,17,17,14], '7': [31,1,2,4,8,8,8],
  '8': [14,17,17,14,17,17,14], '9': [14,17,17,15,1,2,12],
  '#': [10,10,31,10,31,10,10], ':': [0,4,4,0,4,4,0], '.': [0,0,0,0,0,4,4],
}

export function labels({ tiles, width, height }: VideoLayout, group: VideoPoint[], offset: number) {
  const header = Buffer.from(['P7', 'WIDTH ' + width, 'HEIGHT ' + height, 'DEPTH 4',
    'MAXVAL 255', 'TUPLTYPE RGB_ALPHA', 'ENDHDR', ''].join('\n'))
  const pixels = Buffer.alloc(width * height * 4)
  tiles.forEach(({ x, y, width: w, height: h }, i) => {
    const tag = '#' + (i + offset + 1)
    const full = tag + ' ' + timecode(group[i].second)
    const text = full.length * 6 + 8 > w ? tag : full
    const size = text.length * 12 + 8 <= w ? 2 : 1
    const left = x + 5, top = y + h + Math.floor((24 - 7 * size) / 2)
    for (let k = 0; k < text.length; k++) {
      const glyph = digits[text[k]]
      if (!glyph) continue
      for (let r = 0; r < 7 * size; r++) {
        for (let c = 0; c < 5 * size; c++) {
          if (!(glyph[Math.floor(r / size)] & (16 >> Math.floor(c / size)))) continue
          const col = left + 6 * size * k + c
          if (col < x + w) pixels.writeUInt32BE(0xf2f5faff, ((top + r) * width + col) * 4)
        }
      }
    }
  })
  return Buffer.concat([header, pixels])
}
