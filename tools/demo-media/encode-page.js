/* 注入到 renderer.html：用瀏覽器內建的 WebCodecs 把截圖編成 H.264、把旁白編成 Opus。
 * generate.js 逐格呼叫 FFENC.addFrame，最後用 FFENC.drain 取回編碼後的資料，再在 Node 端封裝成 MP4。 */
(() => {
  const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bytesToB64 = (buf) => {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const state = { video: [], audio: [], avcC: null, opusHead: null, error: null };
  let venc = null;
  let aenc = null;
  let cfg = null;

  function chunkData(chunk) {
    const buf = new Uint8Array(chunk.byteLength);
    chunk.copyTo(buf);
    return buf;
  }

  async function init({ width, height, fps, quantizer, bitrate, audioRate, channels, audioBitrate, codec = 'avc1.4d001f', audioCodec = 'opus' }) {
    Object.assign(state, { video: [], audio: [], avcC: null, opusHead: null, error: null });
    cfg = { width, height, fps, quantizer };
    const base = { codec, width, height, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' };
    const q = { ...base, bitrateMode: 'quantizer' };
    cfg.useQuantizer = (await VideoEncoder.isConfigSupported(q)).supported;
    venc = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) state.avcC = bytesToB64(meta.decoderConfig.description);
        state.video.push({ b64: bytesToB64(chunkData(chunk)), key: chunk.type === 'key', ts: chunk.timestamp });
      },
      error: (e) => { state.error = `video: ${e.message}`; },
    });
    venc.configure(cfg.useQuantizer ? q : { ...base, bitrate, bitrateMode: 'variable' });
    aenc = new AudioEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) state.opusHead = bytesToB64(meta.decoderConfig.description);
        state.audio.push({ b64: bytesToB64(chunkData(chunk)), ts: chunk.timestamp, dur: chunk.duration });
      },
      error: (e) => { state.error = `audio: ${e.message}`; },
    });
    aenc.configure({ codec: audioCodec, sampleRate: audioRate, numberOfChannels: channels, bitrate: audioBitrate, ...(audioCodec === 'opus' ? {} : { aac: { format: 'aac' } }) });
    return { useQuantizer: cfg.useQuantizer };
  }

  async function addFrame(jpegB64, index, key) {
    if (state.error) throw new Error(state.error);
    const bitmap = await createImageBitmap(new Blob([b64ToBytes(jpegB64)], { type: 'image/jpeg' }));
    const frame = new VideoFrame(bitmap, { timestamp: Math.round((index * 1e6) / cfg.fps), duration: Math.round(1e6 / cfg.fps) });
    venc.encode(frame, cfg.useQuantizer ? { keyFrame: key, avc: { quantizer: cfg.quantizer } } : { keyFrame: key });
    frame.close();
    bitmap.close();
    while (venc.encodeQueueSize > 8) await new Promise((r) => venc.addEventListener('dequeue', r, { once: true }));
    return true;
  }

  async function addAudio(pcmB64, sampleRate, channels) {
    const bytes = b64ToBytes(pcmB64);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    const frames = pcm.length / channels;
    const per = sampleRate; // 每次送一秒
    for (let start = 0; start < frames; start += per) {
      const n = Math.min(per, frames - start);
      const planar = new Float32Array(n * channels);
      for (let c = 0; c < channels; c += 1) {
        for (let i = 0; i < n; i += 1) planar[c * n + i] = pcm[(start + i) * channels + c] / 32768;
      }
      const data = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round((start * 1e6) / sampleRate), data: planar });
      aenc.encode(data);
      data.close();
    }
    await aenc.flush();
    return true;
  }

  async function finish() {
    await venc.flush();
    if (state.error) throw new Error(state.error);
    venc.close();
    aenc.close();
    return true;
  }

  function drain() {
    const out = { video: state.video, audio: state.audio, avcC: state.avcC, opusHead: state.opusHead };
    state.video = [];
    state.audio = [];
    return out;
  }

  window.FFENC = { init, addFrame, addAudio, finish, drain };
})();
true;
