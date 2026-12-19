// ========================
// Pure-JS Voice Audio Codec (Zero-FFmpeg Pipeline)
// Giải mã gói Opus 48kHz từ Discord -> Hạ mẫu 16kHz Mono PCM 16-bit -> Đóng gói chuẩn RIFF WAV trên RAM
// Tối ưu bộ nhớ đệm & lọc bỏ khoảng lặng / nhiễu mic trước khi gửi Speech-to-Text
// ========================

let OpusScriptClass = null;

export const DISCORD_SAMPLE_RATE = 48_000;
export const TARGET_STT_SAMPLE_RATE = 16_000;
export const MAX_UTTERANCE_DURATION_MS = 35_000; // Cắt đoạn tối đa 35s (~1.1MB WAV) để RAM luôn nhẹ
export const MIN_UTTERANCE_DURATION_MS = 750;    // Bỏ qua tiếng ho / click chuột ngắn < 0.75s
export const DEFAULT_MIN_RMS_ENERGY = 190;       // Ngưỡng biên độ Int16 (0..32767) lọc nhiễu nền mic

async function loadOpusScript() {
  if (OpusScriptClass) return OpusScriptClass;
  const mod = await import('opusscript');
  OpusScriptClass = mod.default || mod;
  return OpusScriptClass;
}

/**
 * Tạo bộ giải mã Opus 48kHz Mono cho một luồng người nói
 */
export async function createMonoOpusDecoder() {
  const OpusScript = await loadOpusScript();
  const app = OpusScript.Application?.VOIP ?? OpusScript.Application?.AUDIO ?? 2048;
  return new OpusScript(DISCORD_SAMPLE_RATE, 1, app);
}

/**
 * Hạ tần số lấy mẫu từ 48kHz Mono Int16LE xuống 16kHz Mono Int16LE (tỷ lệ nguyên 3:1)
 * Sử dụng bộ lọc thông thấp [1, 2, 1] / 4 chống răng cưa âm thanh (anti-aliasing)
 * @param {Buffer} pcm48kBuffer Buffer PCM 16-bit Little Endian ở 48kHz Mono
 * @returns {Buffer} Buffer PCM 16-bit Little Endian ở 16kHz Mono
 */
export function downsample48kTo16kMono(pcm48kBuffer) {
  if (!Buffer.isBuffer(pcm48kBuffer) || pcm48kBuffer.length < 6) {
    return Buffer.alloc(0);
  }
  const inSamples = Math.floor(pcm48kBuffer.length / 2);
  const outSamples = Math.floor(inSamples / 3);
  if (outSamples <= 0) return Buffer.alloc(0);

  const outBuf = Buffer.allocUnsafe(outSamples * 2);
  for (let i = 0; i < outSamples; i += 1) {
    const idx = i * 3;
    const s0 = pcm48kBuffer.readInt16LE(idx * 2);
    const s1 = pcm48kBuffer.readInt16LE((idx + 1) * 2);
    const s2 = pcm48kBuffer.readInt16LE((idx + 2) * 2);
    const filtered = (s0 + (s1 << 1) + s2) >> 2;
    const clamped = filtered > 32767 ? 32767 : filtered < -32768 ? -32768 : filtered;
    outBuf.writeInt16LE(clamped, i * 2);
  }
  return outBuf;
}

/**
 * Đánh giá năng lượng giọng nói thực tế (RMS & tỷ lệ khung có tiếng nói) trên PCM 16kHz
 * Giúp loại bỏ hoàn toàn tiếng sôi mic / thở nhẹ / im lặng để tránh ảo giác AI (Whisper Hallucination)
 */
export function analyzePcm16SpeechActivity(pcm16Buffer, sampleRate = TARGET_STT_SAMPLE_RATE, minRms = DEFAULT_MIN_RMS_ENERGY) {
  if (!Buffer.isBuffer(pcm16Buffer) || pcm16Buffer.length < 4) {
    return { durationMs: 0, rms: 0, peak: 0, activeFrameRatio: 0, hasSpeech: false };
  }

  const totalSamples = Math.floor(pcm16Buffer.length / 2);
  const durationMs = Math.round((totalSamples / sampleRate) * 1000);

  let sumSq = 0;
  let peak = 0;
  const frameSize = Math.max(160, Math.floor(sampleRate * 0.02)); // Khung 20ms (320 mẫu ở 16kHz)
  let totalFrames = 0;
  let activeFrames = 0;

  for (let offset = 0; offset + frameSize <= totalSamples; offset += frameSize) {
    let frameSq = 0;
    for (let j = 0; j < frameSize; j += 1) {
      const sample = pcm16Buffer.readInt16LE((offset + j) * 2);
      const abs = sample < 0 ? -sample : sample;
      if (abs > peak) peak = abs;
      const sq = sample * sample;
      frameSq += sq;
      sumSq += sq;
    }
    totalFrames += 1;
    const frameRms = Math.sqrt(frameSq / frameSize);
    if (frameRms >= minRms) {
      activeFrames += 1;
    }
  }

  // Xử lý phần mẫu lẻ cuối cùng nếu chuỗi ngắn hơn 1 frame
  if (totalFrames === 0 && totalSamples > 0) {
    for (let i = 0; i < totalSamples; i += 1) {
      const sample = pcm16Buffer.readInt16LE(i * 2);
      const abs = sample < 0 ? -sample : sample;
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
    }
  }

  const countedSamples = totalFrames > 0 ? totalFrames * frameSize : totalSamples;
  const rms = countedSamples > 0 ? Math.sqrt(sumSq / countedSamples) : 0;
  const activeFrameRatio = totalFrames > 0 ? activeFrames / totalFrames : (rms >= minRms ? 1 : 0);
  const activeSpeechMs = Math.round(durationMs * activeFrameRatio);

  const hasSpeech = (
    durationMs >= MIN_UTTERANCE_DURATION_MS
    && peak >= minRms * 2.2
    && (rms >= minRms || activeSpeechMs >= 450)
  );

  return {
    durationMs,
    rms: Math.round(rms),
    peak,
    activeFrameRatio: Number(activeFrameRatio.toFixed(3)),
    activeSpeechMs,
    hasSpeech,
  };
}

/**
 * Đóng gói PCM 16-bit Little Endian thành định dạng chuẩn RIFF WAVE (44-byte header)
 */
export function encodePcm16ToWav(pcm16Buffer, sampleRate = TARGET_STT_SAMPLE_RATE, numChannels = 1) {
  const pcmData = Buffer.isBuffer(pcm16Buffer) ? pcm16Buffer : Buffer.alloc(0);
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmData.length;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);             // Subchunk1Size (16 cho PCM)
  header.writeUInt16LE(1, 20);              // AudioFormat (1 = Linear PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmData], 44 + dataSize);
}

/**
 * Giải mã mảng các gói Opus của 1 lượt nói thành gói WAV 16kHz sạch sẵn sàng gửi STT
 */
export async function decodeOpusPacketsToSpeechWav(opusPackets = [], options = {}) {
  if (!Array.isArray(opusPackets) || opusPackets.length === 0) return null;
  const minRms = Number(options.minRms) || DEFAULT_MIN_RMS_ENERGY;

  let decoder = options.decoder || null;
  let createdDecoder = false;
  try {
    if (!decoder) {
      decoder = await createMonoOpusDecoder();
      createdDecoder = true;
    }

    const pcm16kChunks = [];
    let totalBytes = 0;
    const maxPcm16kBytes = Math.floor((MAX_UTTERANCE_DURATION_MS / 1000) * TARGET_STT_SAMPLE_RATE * 2);

    for (const pkt of opusPackets) {
      if (!pkt || pkt.length === 0) continue;
      try {
        const decoded48k = decoder.decode(pkt);
        if (decoded48k && decoded48k.length >= 6) {
          const buf48k = Buffer.isBuffer(decoded48k)
            ? decoded48k
            : Buffer.from(decoded48k.buffer, decoded48k.byteOffset, decoded48k.byteLength);
          const downsampled = downsample48kTo16kMono(buf48k);
          if (downsampled.length > 0) {
            pcm16kChunks.push(downsampled);
            totalBytes += downsampled.length;
            if (totalBytes >= maxPcm16kBytes) break;
          }
        }
      } catch {
        // Bỏ qua frame Opus bị rớt mạng (packet loss) đơn lẻ
      }
    }

    if (totalBytes === 0) return null;
    const mergedPcm16k = Buffer.concat(pcm16kChunks, totalBytes);
    const stats = analyzePcm16SpeechActivity(mergedPcm16k, TARGET_STT_SAMPLE_RATE, minRms);
    if (!stats.hasSpeech) return null;

    return {
      wavBuffer: encodePcm16ToWav(mergedPcm16k, TARGET_STT_SAMPLE_RATE, 1),
      durationMs: stats.durationMs,
      rms: stats.rms,
      activeSpeechMs: stats.activeSpeechMs,
    };
  } finally {
    if (createdDecoder && decoder && typeof decoder.delete === 'function') {
      try { decoder.delete(); } catch {}
    }
  }
}
