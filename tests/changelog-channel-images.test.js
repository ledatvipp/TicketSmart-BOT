import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANGELOG_IMAGE_SOURCE_CHANNEL_ID,
  MAX_CHANGELOG_IMAGES,
  createStudioSession,
  clearStudioSessionsForTest,
  listChannelBannerImages,
  resolveChannelBannerImage,
} from '../src/bot/services/changelogStudioService.js';
import {
  buildChannelImagePickerPresentation,
  buildChangelogTestDmPayload,
} from '../src/bot/ui/changelog-presentation.js';
import { handleChangelogInteraction } from '../src/bot/handlers/changelogInteractionHandler.js';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function makeFakeFetch() {
  return async (url) => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => PNG_BYTES.buffer.slice(PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.byteLength),
    _url: url,
  });
}

function makeFakeClient(messages) {
  const map = new Map(messages.map((m) => [m.id, m]));
  const channel = {
    id: CHANGELOG_IMAGE_SOURCE_CHANNEL_ID,
    messages: {
      fetch: async (arg) => {
        if (typeof arg === 'string') return map.get(arg) || null;
        return new Map(messages.map((m) => [m.id, m]));
      },
    },
  };
  return {
    channels: {
      cache: new Map([[CHANGELOG_IMAGE_SOURCE_CHANNEL_ID, channel]]),
      fetch: async (id) => (id === CHANGELOG_IMAGE_SOURCE_CHANNEL_ID ? channel : null),
    },
    guilds: {
      cache: new Map([
        [
          '1390328557040828569',
          {
            id: '1390328557040828569',
            ownerId: '999999999999999999',
            channels: { cache: new Map() },
          },
        ],
      ]),
    },
  };
}

const SAMPLE_MESSAGES = [
  {
    id: '1400000000000000001',
    content: 'Banner cập nhật cũ',
    createdTimestamp: 1700000001000,
    author: { username: 'AdminA' },
    attachments: new Map([
      [
        '101',
        { id: '101', name: 'old.png', url: 'https://cdn.discordapp.com/attachments/1/old.png', contentType: 'image/png', size: 1200 },
      ],
      [
        '102',
        { id: '102', name: 'readme.txt', url: 'https://cdn.discordapp.com/attachments/1/readme.txt', contentType: 'text/plain', size: 100 },
      ],
    ]),
  },
  {
    id: '1400000000000000002',
    content: 'Banner AI Summary mới nhất',
    createdTimestamp: 1700000009000,
    author: { username: 'AdminB' },
    attachments: new Map([
      [
        '201',
        { id: '201', name: 'latest.jpg', url: 'https://cdn.discordapp.com/attachments/1/latest.jpg', contentType: 'image/jpeg', size: 2400 },
      ],
      [
        '202',
        { id: '202', name: 'huge.png', url: 'https://cdn.discordapp.com/attachments/1/huge.png', contentType: 'image/png', size: 9 * 1024 * 1024 },
      ],
    ]),
  },
];

test('CHANGELOG_IMAGE_SOURCE_CHANNEL_ID mặc định đúng kênh 1390995261177987086', () => {
  assert.equal(CHANGELOG_IMAGE_SOURCE_CHANNEL_ID, '1390995261177987086');
});

test('listChannelBannerImages lọc đúng ảnh hợp lệ, bỏ qua text và file >5MB, sắp xếp mới nhất trước', async () => {
  const client = makeFakeClient(SAMPLE_MESSAGES);
  const images = await listChannelBannerImages(client);
  assert.equal(images.length, 2);
  assert.equal(images[0].messageId, '1400000000000000002');
  assert.equal(images[0].fileName, 'latest.jpg');
  assert.equal(images[0].caption, 'Banner AI Summary mới nhất');
  assert.equal(images[1].messageId, '1400000000000000001');
  assert.equal(images[1].fileName, 'old.png');
});

test('resolveChannelBannerImage lấy được ảnh mới nhất, theo messageId và theo link tin nhắn Discord', async () => {
  const client = makeFakeClient(SAMPLE_MESSAGES);
  const fetchImpl = makeFakeFetch();

  const latest = await resolveChannelBannerImage(client, 'latest', { fetchImpl });
  assert.equal(latest.fileName, 'latest.jpg');
  assert.equal(latest.sourceMessageId, '1400000000000000002');
  assert.match(latest.imageFile, /^data:image\/jpeg;base64,/);

  const byId = await resolveChannelBannerImage(client, '1400000000000000001', { fetchImpl });
  assert.equal(byId.fileName, 'old.png');
  assert.match(byId.imageFile, /^data:image\/png;base64,/);

  const byLink = await resolveChannelBannerImage(
    client,
    `https://discord.com/channels/1390328557040828569/${CHANGELOG_IMAGE_SOURCE_CHANNEL_ID}/1400000000000000001`,
    { fetchImpl },
  );
  assert.equal(byLink.fileName, 'old.png');
});

test('buildChannelImagePickerPresentation tạo đúng SelectMenu và 3 nút thao tác', async () => {
  clearStudioSessionsForTest();
  const session = createStudioSession({ ownerId: '999999999999999999', drafts: [] });
  const client = makeFakeClient(SAMPLE_MESSAGES);
  const images = await listChannelBannerImages(client);
  const presentation = buildChannelImagePickerPresentation(session, images);

  assert.equal(presentation.embeds.length, 1);
  assert.equal(presentation.components.length, 2);
  const selectJson = presentation.components[0].toJSON();
  assert.equal(selectJson.components[0].custom_id, `changelog_studio_channel_img:${session.id}`);
  assert.equal(selectJson.components[0].options.length, 2);
  assert.equal(presentation.components[1].toJSON().components.length, 3);
});

test('Chọn nhiều ảnh (tối đa 5) từ SelectMenu changelog_studio_channel_img gắn vào session và DM xem thử', async () => {
  clearStudioSessionsForTest();
  const origFetch = globalThis.fetch;
  globalThis.fetch = makeFakeFetch();
  try {
    const session = createStudioSession({ ownerId: '999999999999999999', drafts: [] });
    session.content = 'Nội dung test';
    const client = makeFakeClient(SAMPLE_MESSAGES);
    let edited = null;
    const interaction = {
      customId: `changelog_studio_channel_img:${session.id}`,
      values: ['1400000000000000002_201', '1400000000000000001_101'],
      user: { id: '999999999999999999', username: 'Owner' },
      client,
      inGuild: () => true,
      isButton: () => false,
      isStringSelectMenu: () => true,
      isModalSubmit: () => false,
      deferUpdate: async () => {},
      editReply: async (payload) => { edited = payload; },
    };

    const handled = await handleChangelogInteraction(interaction);
    assert.equal(handled, true);
    assert.equal(MAX_CHANGELOG_IMAGES, 5);
    assert.equal(session.bannerFileName, 'latest.jpg');
    assert.equal(session.extraImageFiles.length, 1);
    assert.equal(session.extraImageNames[0], 'old.png');
    assert.equal(session.selectedChannelImageIds.length, 2);
    assert.equal(session.bannerAutoGenerated, false);
    assert.match(session.imageFile, /^data:image\/jpeg;base64,/);
    assert.match(session.extraImageFiles[0], /^data:image\/png;base64,/);
    assert.equal(edited?.files?.length, 2);

    const dmPayload = buildChangelogTestDmPayload(session, { editorName: 'Admin' });
    assert.equal(dmPayload.files.length, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});
