// ============================================================================
// Unit & Integration Tests: Auto Voice Check-in & AI Voice Secretary (Hướng 1 + 2)
// ============================================================================

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  downsample48kTo16kMono,
  analyzePcm16SpeechActivity,
  encodePcm16ToWav,
  decodeOpusPacketsToSpeechWav,
  createMonoOpusDecoder,
} from '../src/bot/services/voiceAudioCodec.js';
import {
  cleanTranscriptSnippet,
  transcribeMeetingAudioWav,
  formatTranscriptLine,
  formatTranscriptDocument,
  buildFallbackMeetingMinutes,
  extractActionItemMentions,
} from '../src/intelligence/meetingVoiceAiService.js';
import {
  execute as executeVoiceStateUpdate,
  invalidateVoiceMeetingsCache,
} from '../src/bot/events/voiceStateUpdate.js';
import {
  evaluateSessionOccupancy,
  countHumansInVoiceChannel,
} from '../src/bot/services/meetingVoiceRecorder.js';
import { handleMeetingButton } from '../src/bot/handlers/meetingInteractionHandler.js';
import {
  buildStage2Presentation,
  buildMeetingMinutesPresentation,
  buildCancelledMeetingPresentation,
} from '../src/bot/ui/meeting-presentation.js';
import { parseBangkokScheduleInput, data as hopCommandData } from '../src/bot/commands/hop.js';
import apiClient from '../src/bot/utils/api.js';

function makeSineWavePcm(sampleRate, durationMs, amplitude = 5000, freqHz = 440) {
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const val = Math.round(amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    buf.writeInt16LE(val, i * 2);
  }
  return buf;
}

describe('Auto Voice Attendance & AI Voice Secretary (Hướng 1 + 2)', () => {
  // ==========================================================================
  // 1. PURE-JS VOICE AUDIO CODEC (ZERO-FFMPEG)
  // ==========================================================================
  describe('Pure-JS Voice Audio Codec (voiceAudioCodec.js)', () => {
    it('TC-CODEC-01: downsample48kTo16kMono hạ mẫu tỷ lệ chính xác 3:1 và tạo RIFF WAV 44-byte hợp lệ', () => {
      const pcm48k = makeSineWavePcm(48_000, 1000, 6000, 440); // 48000 samples = 96000 bytes
      const pcm16k = downsample48kTo16kMono(pcm48k);
      assert.equal(pcm16k.length, 16_000 * 2);

      const wav = encodePcm16ToWav(pcm16k, 16_000, 1);
      assert.equal(wav.length, 44 + pcm16k.length);
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
      assert.equal(wav.readUInt16LE(20), 1);       // Linear PCM
      assert.equal(wav.readUInt16LE(22), 1);       // Mono
      assert.equal(wav.readUInt32LE(24), 16_000);  // 16kHz
      assert.equal(wav.readUInt16LE(34), 16);      // 16-bit
    });

    it('TC-CODEC-02: analyzePcm16SpeechActivity lọc bỏ nhiễu mic/im lặng và nhận diện đúng giọng nói thật', () => {
      const silence = Buffer.alloc(16_000 * 2, 0);
      const lowNoise = makeSineWavePcm(16_000, 1500, 35, 120);
      const speech = makeSineWavePcm(16_000, 1500, 4500, 300);

      assert.equal(analyzePcm16SpeechActivity(silence).hasSpeech, false);
      assert.equal(analyzePcm16SpeechActivity(lowNoise).hasSpeech, false);

      const speechStats = analyzePcm16SpeechActivity(speech);
      assert.equal(speechStats.hasSpeech, true);
      assert.ok(speechStats.durationMs >= 1450);
      assert.ok(speechStats.rms > 2500);
    });

    it('TC-CODEC-03: Mã hóa & giải mã gói Opus 48kHz thực tế sang WAV 16kHz không cần FFmpeg', async () => {
      const codec = await createMonoOpusDecoder();
      try {
        const frameSamples = 960; // 20ms ở 48kHz
        const opusPackets = [];
        const pcm48k = makeSineWavePcm(48_000, 1200, 7000, 350); // 1.2 giây = 60 gói 20ms
        for (let offset = 0; offset + frameSamples * 2 <= pcm48k.length; offset += frameSamples * 2) {
          const frame = pcm48k.subarray(offset, offset + frameSamples * 2);
          opusPackets.push(codec.encode(frame, frameSamples));
        }

        const decoded = await decodeOpusPacketsToSpeechWav(opusPackets);
        assert.ok(decoded, 'Phải giải mã thành công chuỗi gói Opus sang WAV');
        assert.equal(decoded.wavBuffer.toString('ascii', 0, 4), 'RIFF');
        assert.ok(decoded.durationMs >= 1100);
      } finally {
        if (typeof codec.delete === 'function') codec.delete();
      }
    });
  });

  // ==========================================================================
  // 2. AI SPEECH-TO-TEXT & MEETING MINUTES
  // ==========================================================================
  describe('AI Speech-to-Text & Meeting Minutes (meetingVoiceAiService.js)', () => {
    it('TC-AI-01: cleanTranscriptSnippet chặn sạch các câu ảo giác Whisper/STT và thẻ <think>', () => {
      assert.equal(cleanTranscriptSnippet('Hãy subscribe cho kênh Ghiền Mì Gõ để không bỏ lỡ video'), '');
      assert.equal(cleanTranscriptSnippet('Cảm ơn các bạn đã xem video hẹn gặp lại'), '');
      assert.equal(cleanTranscriptSnippet('[Im lặng]'), '');
      assert.equal(cleanTranscriptSnippet('...'), '');
      assert.equal(
        cleanTranscriptSnippet('<think>chép lời</think> "[AdminA]: Tối thứ 7 tuần này mở sự kiện đua top Skyblock nhé"', 'AdminA'),
        'Tối thứ 7 tuần này mở sự kiện đua top Skyblock nhé'
      );
    });

    it('TC-AI-02: transcribeMeetingAudioWav gửi đúng định dạng input_audio base64 WAV lên OpenRouter', async () => {
      const wav = encodePcm16ToWav(makeSineWavePcm(16_000, 1000, 4000, 400));
      let capturedUrl = '';
      let capturedBody = null;

      const mockFetch = async (url, init) => {
        capturedUrl = url;
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          json: async () => ({
            choices: [
              { message: { content: 'Anh em chốt cập nhật анти-cheat cụm Survival vào 9 giờ sáng mai.' } },
            ],
          }),
        };
      };

      const res = await transcribeMeetingAudioWav(wav, {
        speakerName: 'OwnerIS7',
        meetingTitle: 'Họp Vận Hành',
        openRouterApiKey: 'sk-or-v1-test-mock-key-12345678901234567890',
        fetchImpl: mockFetch,
      });

      assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/chat/completions');
      const audioPart = capturedBody.messages[0].content.find((p) => p.type === 'input_audio');
      assert.ok(audioPart, 'Payload OpenRouter phải đính kèm input_audio');
      assert.equal(audioPart.input_audio.format, 'wav');
      assert.ok(audioPart.input_audio.data.length > 100);
      assert.equal(res.provider, 'openrouter');
      assert.equal(res.text, 'Anh em chốt cập nhật анти-cheat cụm Survival vào 9 giờ sáng mai.');
    });

    it('TC-AI-03: formatTranscriptDocument & buildFallbackMeetingMinutes tạo biên bản 5 phần chuẩn xác', () => {
      const meeting = {
        id: 'cm_meet_voice_01',
        title: 'Họp Ban Quản Trị Tuần 2',
        scheduledAt: '2026-11-11T14:00:00.000Z', // 21:00 Bangkok
        endedAt: '2026-11-11T14:45:00.000Z',
        defaultPenalty: 100000,
      };
      const segments = [
        { discordId: '101', discordName: 'Owner', content: 'Tuần này mình mở thêm boss mới cụm Survival.', startedAt: '2026-11-11T14:02:15.000Z' },
        { discordId: '102', discordName: 'DevLead', content: 'Em sẽ hoàn thiện config plugin trước tối thứ Sáu.', startedAt: '2026-11-11T14:03:05.000Z' },
      ];
      const attendees = [
        { discordId: '101', discordName: 'Owner', status: 'ATTENDED', penaltyAmount: 0 },
        { discordId: '102', discordName: 'DevLead', status: 'ATTENDED', penaltyAmount: 0 },
        { discordId: '103', discordName: 'ModC', status: 'ABSENT', penaltyAmount: 100000, penaltyReason: 'Vắng lần 1' },
      ];

      const line = formatTranscriptLine(segments[0]);
      assert.equal(line, '[21:02:15] Owner: Tuần này mình mở thêm boss mới cụm Survival.');

      const doc = formatTranscriptDocument(meeting, segments);
      assert.ok(doc.includes('BIÊN BẢN LỜI THOẠI CUỘC HỌP: Họp Ban Quản Trị Tuần 2'));
      assert.ok(doc.includes('[21:03:05] DevLead: Em sẽ hoàn thiện config plugin trước tối thứ Sáu.'));

      const minutes = buildFallbackMeetingMinutes(meeting, attendees, segments);
      assert.ok(minutes.includes('### 📌 1. Tổng quan & Điểm danh'));
      assert.ok(minutes.includes('### 💬 2. Nội dung thảo luận chính'));
      assert.ok(minutes.includes('### ⚠️ 5. Tổng hợp vắng mặt & Xử phạt'));
      assert.ok(minutes.includes('100.000đ'));
    });
  });

  // ==========================================================================
  // 3. AUTO VOICE CHECK-IN, EXACT ROOM LOCK & 3-MIN EMPTY ROOM AUTO-END
  // ==========================================================================
  describe('Voice Auto-Checkin & 3-Minute Empty Room Timer', () => {
    let originalGet;
    let originalPost;

    beforeEach(() => {
      originalGet = apiClient.get;
      originalPost = apiClient.post;
      invalidateVoiceMeetingsCache();
    });

    afterEach(() => {
      apiClient.get = originalGet;
      apiClient.post = originalPost;
      invalidateVoiceMeetingsCache();
    });

    it('TC-VOICE-01: Thành viên bước vào đúng kênh Voice cuộc họp tự động được điểm danh ngay', async () => {
      const now = new Date();
      let checkinPayload = null;

      apiClient.get = async () => ({
        data: {
          data: [
            {
              id: 'meet-auto-1',
              title: 'Họp Auto Checkin',
              status: 'IN_PROGRESS',
              scheduledAt: new Date(now.getTime() - 60_000).toISOString(),
              attendanceDeadline: new Date(now.getTime() + 4 * 60_000).toISOString(),
              voiceChannelId: '1390328557040829999',
              penaltiesFinalized: false,
            },
          ],
        },
      });

      apiClient.post = async (url, body) => {
        if (url === '/api/meetings/bot/checkin') {
          checkinPayload = body;
          return { data: { success: true, alreadyAttended: false, skipped: false } };
        }
        return { data: { success: true } };
      };

      const oldState = { channelId: null, guild: { id: 'g1' } };
      const newState = {
        channelId: '1390328557040829999',
        guild: { id: 'g1' },
        client: null,
        member: {
          displayName: 'ModVanh',
          user: { id: '998877665544332211', username: 'vanh', bot: false },
        },
      };

      await executeVoiceStateUpdate(oldState, newState);

      assert.ok(checkinPayload, 'Phải tự động gọi /api/meetings/bot/checkin khi vào đúng phòng Voice');
      assert.equal(checkinPayload.meetingId, 'meet-auto-1');
      assert.equal(checkinPayload.discordId, '998877665544332211');
      assert.equal(checkinPayload.onlyRequired, true);
    });

    it('TC-VOICE-02: Bấm nút Điểm danh khi đang ở SAI kênh Voice bị từ chối rõ ràng', async () => {
      apiClient.get = async () => ({
        data: {
          data: {
            id: 'meet-lock-1',
            title: 'Họp Khóa Phòng',
            voiceChannelId: '111111111111111111',
            penaltiesFinalized: false,
          },
        },
      });

      let postCalled = false;
      apiClient.post = async () => {
        postCalled = true;
        return { data: { success: true } };
      };

      let replyText = '';
      const interaction = {
        customId: 'meeting_checkin:meet-lock-1',
        user: { id: 'u1', username: 'Staff1' },
        member: { voice: { channelId: '222222222222222222' } }, // Ở phòng khác!
        deferReply: async () => {},
        editReply: async ({ content }) => { replyText = content; },
      };

      await handleMeetingButton(interaction);
      assert.equal(postCalled, false, 'Không được cho điểm danh khi ở sai kênh thoại');
      assert.ok(replyText.includes('sai kênh thoại'));
      assert.ok(replyText.includes('<#111111111111111111>'));
    });

    it('TC-VOICE-03: Bộ đếm 3 phút tự động kích hoạt khi phòng còn 0 người thật và tự hủy khi có người vào lại', () => {
      const membersMap = new Map([
        ['bot-1', { user: { id: 'bot-1', bot: true } }],
      ]);

      const mockChannel = { id: 'vc-1', members: membersMap };
      assert.equal(countHumansInVoiceChannel(mockChannel), 0);

      const session = {
        meetingId: 'm-empty-test',
        meetingTitle: 'Họp Test Phòng Trống',
        guildId: 'g-1',
        voiceChannelId: 'vc-1',
        voiceChannel: mockChannel,
        client: null,
        stopping: false,
        emptyRoomTimer: null,
      };

      evaluateSessionOccupancy(session, { emptyTimeoutMs: 180_000 });
      assert.ok(session.emptyRoomTimer, 'Phải bật hẹn giờ 3 phút khi phòng chỉ còn Bot');

      // Có 1 thành viên thật vào lại phòng
      membersMap.set('human-1', { user: { id: 'human-1', bot: false } });
      evaluateSessionOccupancy(session, { emptyTimeoutMs: 180_000 });
      assert.equal(session.emptyRoomTimer, null, 'Phải hủy ngay hẹn giờ khi có người vào lại phòng');
    });

    it('TC-VOICE-04: /hop parseBangkokScheduleInput và UI Stage 2 + Biên bản AI hoạt động chính xác', () => {
      assert.equal(hopCommandData.name, 'hop');
      const now = new Date('2026-11-11T10:00:00.000Z'); // 17:00 Bangkok

      const immediate = parseBangkokScheduleInput('ngay', now);
      assert.equal(immediate.getTime(), now.getTime());

      const plus15 = parseBangkokScheduleInput('+15p', now);
      assert.equal(plus15.getTime(), now.getTime() + 15 * 60_000);

      const tonight = parseBangkokScheduleInput('21:30', now); // 21:30 Bangkok = 14:30 UTC cùng ngày
      assert.equal(tonight.toISOString(), '2026-11-11T14:30:00.000Z');

      const stage2 = buildStage2Presentation({
        id: 'm-ui-voice',
        title: 'Họp Tối',
        scheduledAt: now.toISOString(),
        voiceUrl: 'https://discord.com/channels/1390328557040828569/1390328557040828570',
        voiceChannelId: '1390328557040828570',
        recordVoice: true,
        status: 'IN_PROGRESS',
        attendees: [],
      });
      const buttonIds = stage2.components[0].components.map((b) => b.data.custom_id || b.data.url);
      assert.ok(buttonIds.includes('meeting_checkin:m-ui-voice'));
      assert.ok(buttonIds.includes('meeting_end:m-ui-voice'), 'Phải hiển thị nút Kết thúc họp & Xuất Biên Bản AI');

      const minutesUi = buildMeetingMinutesPresentation(
        { id: 'm-ui-voice', title: 'Họp Tối', attendees: [] },
        { aiSummary: '### 📌 Tóm tắt cuộc họp', segmentsCount: 14, endedReason: 'Kết thúc bởi Owner' }
      );
      assert.ok(minutesUi.embeds[0].data.title.includes('Biên Bản Cuộc Họp AI'));
    });

    it('TC-VOICE-05: /hop đủ 6 subcommand, Live Speech Counter, Cancelled Embed và extractActionItemMentions', () => {
      // 1. /hop phải có đủ 6 subcommands (thêm huy & diem-danh)
      const subcommandNames = hopCommandData.options.map((o) => o.name);
      assert.deepEqual(
        subcommandNames,
        ['tao', 'ket-thuc', 'huy', 'diem-danh', 'danh-sach', 'thong-ke']
      );

      // 2. extractActionItemMentions lọc đúng allowedDiscordIds và loại bỏ trùng lặp
      const id1 = '111111111111111111';
      const id2 = '222222222222222222';
      const idFake = '999999999999999999';
      const mentions = extractActionItemMentions(
        `### ✅ 4. Phân công công việc (Action Items)\n- <@${id1}> kiểm tra TPS\n- <@${idFake}> (không trong danh sách)\n- <@${id2}> và <@${id1}> chốt config`,
        [id1, id2]
      );
      assert.deepEqual(mentions, [`<@${id1}>`, `<@${id2}>`]);

      // 3. Stage 2 Embed: giữ nguyên khi segmentsCount === 0 và hiện bộ đếm live khi segmentsCount > 0
      const baseMeeting = {
        id: 'm-live-counter',
        title: 'Họp Kỹ Thuật',
        scheduledAt: '2026-11-11T14:00:00.000Z',
        voiceUrl: 'https://discord.com/channels/1390328557040828569/1390328557040828570',
        voiceChannelId: '1390328557040828570',
        recordVoice: true,
        status: 'IN_PROGRESS',
        attendees: [],
      };
      const noSegmentsUi = buildStage2Presentation(baseMeeting, { segmentsCount: 0 });
      const noSegmentsText = JSON.stringify(noSegmentsUi.embeds[0].data);
      assert.equal(noSegmentsText.includes('Đã chép lời'), false);

      const withSegmentsUi = buildStage2Presentation(baseMeeting, {
        segmentsCount: 5,
        lastSpeakerName: 'OwnerIS7',
      });
      const withSegmentsText = JSON.stringify(withSegmentsUi.embeds[0].data);
      assert.ok(withSegmentsText.includes('**5** lượt nói') && withSegmentsText.includes('OwnerIS7'));

      // 4. buildCancelledMeetingPresentation hiển thị rõ thông tin hủy họp & người hủy
      const cancelledUi = buildCancelledMeetingPresentation(
        { id: 'm-cancel-1', title: 'Họp Dời Lịch' },
        { reason: 'Hủy để dời sang cuối tuần', cancelledBy: 'OwnerIS7' }
      );
      const cancelledJson = JSON.stringify(cancelledUi.embeds[0].data);
      assert.ok(cancelledUi.embeds[0].data.title.includes('Đã Hủy'));
      assert.ok(cancelledJson.includes('Hủy để dời sang cuối tuần'));
      assert.ok(cancelledJson.includes('OwnerIS7'));
      assert.equal(cancelledUi.components.length, 0);
    });
  });
});
