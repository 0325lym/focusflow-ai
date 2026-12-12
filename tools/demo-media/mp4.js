'use strict';
/**
 * 最小 MP4 封裝：一條 H.264 影像軌＋一條聲音軌（Opus，或給 PowerPoint、iPhone 用的 AAC）。
 * moov 放在 mdat 前面（faststart），瀏覽器不用下載完整個檔案就能播放與跳轉。
 * 每個 sample 自成一個 chunk，依時間順序交錯排列。
 *
 * video: { width, height, timescale, avcC: Buffer, samples: [{ data: Buffer, duration, key }] }
 * audio: { sampleRate: 48000, channels, preSkip, inputSampleRate, samples: [{ data: Buffer, duration }] }
 *   聲音是 AAC 時改給 aac: { config: Buffer（AudioSpecificConfig）, bitrate }，不需要 preSkip、inputSampleRate
 *   duration 皆以各自軌道的 timescale 計
 */
const u8 = (n) => Buffer.from([n & 0xff]);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const zeros = (n) => Buffer.alloc(n);
const str = (s) => Buffer.from(s, 'ascii');

function box(type, ...parts) {
  const body = Buffer.concat(parts.flat());
  return Buffer.concat([u32(8 + body.length), str(type), body]);
}
function fullBox(type, version, flags, ...parts) {
  return box(type, u8(version), u8(flags >> 16), u8(flags >> 8), u8(flags), ...parts);
}

const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32);
const LANG_UND = 0x55c4;

function stts(durations) {
  const runs = [];
  for (const d of durations) {
    const last = runs[runs.length - 1];
    if (last && last[1] === d) last[0] += 1; else runs.push([1, d]);
  }
  return fullBox('stts', 0, 0, u32(runs.length), ...runs.map(([c, d]) => [u32(c), u32(d)]));
}

function trak({ id, handler, timescale, durations, sizes, offsets, keys, sampleEntry, movieDuration, isVideo, width, height }) {
  const mediaDuration = durations.reduce((a, b) => a + b, 0);
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(movieDuration), zeros(8), u16(0), u16(0),
    u16(isVideo ? 0 : 0x0100), u16(0), ...MATRIX, u32(isVideo ? width << 16 : 0), u32(isVideo ? height << 16 : 0));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(mediaDuration), u16(LANG_UND), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), str(handler), zeros(12), str(isVideo ? 'VideoHandler\0' : 'SoundHandler\0'));
  const xmhd = isVideo ? fullBox('vmhd', 0, 1, zeros(8)) : fullBox('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const stbl = box('stbl',
    fullBox('stsd', 0, 0, u32(1), sampleEntry),
    stts(durations),
    keys ? fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32)) : [],
    fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
    fullBox('stsz', 0, 0, u32(0), u32(sizes.length), ...sizes.map(u32)),
    fullBox('stco', 0, 0, u32(offsets.length), ...offsets.map(u32)));
  return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', xmhd, dinf, stbl)));
}

function avc1(width, height, avcC) {
  return box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
    zeros(32), u16(0x0018), u16(0xffff), box('avcC', avcC));
}

function opus({ channels, preSkip, inputSampleRate }) {
  const dOps = box('dOps', u8(0), u8(channels), u16(preSkip), u32(inputSampleRate), u16(0), u8(0));
  return box('Opus', zeros(6), u16(1), zeros(8), u16(channels), u16(16), u16(0), u16(0), u32(48000 << 16), dOps);
}

function mp4a({ channels, aac }) {
  const desc = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u8(tag), u8(body.length), body]); };
  const esds = fullBox('esds', 0, 0, desc(0x03, u16(2), u8(0),
    desc(0x04, u8(0x40), u8(0x15), zeros(3), u32(aac.bitrate), u32(aac.bitrate), desc(0x05, aac.config)),
    desc(0x06, u8(2))));
  return box('mp4a', zeros(6), u16(1), zeros(8), u16(channels), u16(16), u16(0), u16(0), u32(48000 * 65536), esds);
}

function mux({ video, audio }) {
  // 依時間順序交錯排列兩軌的 sample
  const order = [];
  let tv = 0;
  video.samples.forEach((s, i) => { order.push({ track: 'v', i, t: tv / video.timescale }); tv += s.duration; });
  let ta = 0;
  audio.samples.forEach((s, i) => { order.push({ track: 'a', i, t: ta / 48000 }); ta += s.duration; });
  order.sort((a, b) => a.t - b.t || (a.track === 'v' ? -1 : 1));

  const movieTimescale = 1000;
  const movieDuration = Math.round(Math.max(tv / video.timescale, ta / 48000) * movieTimescale);
  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));

  const build = (base) => {
    const vOff = []; const aOff = [];
    let pos = base;
    for (const o of order) {
      const s = o.track === 'v' ? video.samples[o.i] : audio.samples[o.i];
      (o.track === 'v' ? vOff : aOff)[o.i] = pos;
      pos += s.data.length;
    }
    const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(movieTimescale), u32(movieDuration), u32(0x00010000), u16(0x0100),
      zeros(10), ...MATRIX, zeros(24), u32(3));
    const vt = trak({
      id: 1, handler: 'vide', timescale: video.timescale, isVideo: true, width: video.width, height: video.height, movieDuration,
      durations: video.samples.map((s) => s.duration), sizes: video.samples.map((s) => s.data.length), offsets: vOff,
      keys: video.samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean), sampleEntry: avc1(video.width, video.height, video.avcC),
    });
    const at = trak({
      id: 2, handler: 'soun', timescale: 48000, isVideo: false, movieDuration,
      durations: audio.samples.map((s) => s.duration), sizes: audio.samples.map((s) => s.data.length), offsets: aOff,
      keys: null, sampleEntry: audio.aac ? mp4a(audio) : opus(audio),
    });
    return box('moov', mvhd, vt, at);
  };
  const moovSize = build(0).length;
  const mdatBody = order.map((o) => (o.track === 'v' ? video.samples[o.i] : audio.samples[o.i]).data);
  const mdatSize = 8 + mdatBody.reduce((n, b) => n + b.length, 0);
  const moov = build(ftyp.length + moovSize + 8);
  return Buffer.concat([ftyp, moov, u32(mdatSize), str('mdat'), ...mdatBody]);
}

module.exports = { mux };
