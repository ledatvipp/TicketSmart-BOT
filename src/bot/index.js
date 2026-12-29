// ========================
// Entry Point - Discord Ticket Bot
// discord.js v14, ES Modules
// ========================

import 'dotenv/config';
import { Client, GatewayIntentBits, Collection, Partials, Options } from 'discord.js';
import { readdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import logger from './utils/logger.js';
import { createEventHandler, loadCommandModules, logRuntimeError } from './utils/runtime.js';
import { stopChatGamesScheduler } from './jobs/chatGames.js';
import { stopModerationScheduler } from './jobs/moderation.js';
import { stopAiSupportRuntime } from './handlers/ai-support-handler.js';
import { startMeetingScheduler, stopMeetingScheduler } from './jobs/meetingScheduler.js';
import { stopAllMeetingRecordings } from './services/meetingVoiceRecorder.js';
import { startChangelogScheduler, stopChangelogScheduler } from './jobs/changelogScheduler.js';
import { startGiveawayScheduler, stopGiveawayScheduler } from './jobs/giveawayScheduler.js';
import { startHeartbeat, stopHeartbeat } from './jobs/heartbeat.js';
import { registerMeetingHandlers } from './handlers/meetingInteractionHandler.js';
import { registerChangelogHandlers } from './handlers/changelogInteractionHandler.js';
import { registerCommunityHandlers } from './handlers/communityInteractionHandler.js';
import { registerControlHandlers } from './handlers/controlInteractionHandler.js';
import { registerFaqHandlers } from './commands/faq.js';
import { registerTempVoiceHandlers } from './handlers/tempVoiceInteractionHandler.js';
import { validateEnv } from '../lib/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ========================
// Kiểm tra biến môi trường bắt buộc
// ========================
try {
  validateEnv('bot');
} catch (error) {
  logger.error(error.message);
  logger.error('Copy .env.example thành .env và điền đầy đủ thông tin.');
  process.exit(1);
}

// ========================
// Khởi tạo Discord Client (Giới hạn Cache & Auto-Sweeper chống tràn RAM khi chạy lâu dài)
// ========================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,           // Xem thông tin guild
    GatewayIntentBits.GuildMessages,    // Đọc tin nhắn
    GatewayIntentBits.MessageContent,   // Đọc nội dung tin nhắn (cần enable trong Developer Portal)
    GatewayIntentBits.GuildMembers,     // Xem danh sách members
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildVoiceStates, // Xem trạng thái voice phục vụ điểm danh
  ],
  partials: [
    Partials.Channel,   // Xử lý DM channels
    Partials.Message,   // Xử lý partial messages
  ],
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 50,                 // Chỉ giữ tối đa 50 tin nhắn gần nhất mỗi kênh trong RAM
    ReactionManager: 0,
    ReactionUserManager: 0,
    StageInstanceManager: 0,
    GuildScheduledEventManager: 0,
    AutoModerationRuleManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: {
      interval: 300,                    // Dọn cache tin nhắn mỗi 5 phút
      lifetime: 600,                    // Xóa tin nhắn khỏi RAM sau 10 phút
    },
    threads: {
      interval: 900,                    // Dọn thread đã lưu trữ mỗi 15 phút
      lifetime: 3600,
    },
  },
});

// Bắt lỗi Discord Gateway / Shard để tránh Uncaught Exception làm sập Bot khi mạng chập chờn
client.on('error', (error) => {
  logRuntimeError(logger, 'Discord Client Error:', error);
});
client.on('shardError', (error, shardId) => {
  logRuntimeError(logger, `Discord Shard #${shardId} Error:`, error);
});
client.on('shardDisconnect', (event, shardId) => {
  logger.warn(`Discord Shard #${shardId} bị ngắt kết nối (code=${event?.code ?? 'unknown'}). Đang chờ tự kết nối lại...`);
});
client.on('shardReconnecting', (shardId) => {
  logger.info(`Discord Shard #${shardId} đang kết nối lại...`);
});

// Đăng ký router xử lý tương tác cuộc họp, changelog, góp ý, giftcode, control center & faq (Buttons & Modals)
registerMeetingHandlers(client);
registerChangelogHandlers(client);
registerCommunityHandlers(client);
registerControlHandlers(client);
registerFaqHandlers(client);
registerTempVoiceHandlers(client);

// Khởi chạy Schedulers khi bot sẵn sàng
client.once('ready', () => {
  startMeetingScheduler(client);
  startChangelogScheduler(client);
  startGiveawayScheduler();
  startHeartbeat(client);
});

// Collection để lưu commands
client.commands = new Collection();

// ========================
// Tải Commands vào Collection
// ========================
async function loadCommands() {
  const commandsPath = join(__dirname, 'commands');
  const commands = await loadCommandModules(commandsPath);
  client.commands = new Collection(commands);
  for (const name of commands.keys()) logger.info(`  ✓ Command: /${name}`);
  logger.success('Tất cả commands đã được tải!');
}

// ========================
// Tải và đăng ký Events
// ========================
async function loadEvents() {
  const eventsPath = join(__dirname, 'events');

  try {
    const eventFiles = await readdir(eventsPath);
    const jsFiles = eventFiles.filter((f) => f.endsWith('.js'));

    logger.info(`Đang tải ${jsFiles.length} event(s)...`);

    for (const file of jsFiles) {
      const filePath = join(eventsPath, file);
      const fileUrl = pathToFileURL(filePath).href;

      const event = await import(fileUrl);

      if (!event.name || typeof event.execute !== 'function') {
        throw new Error(`Event file ${file} thiếu 'name' hoặc 'execute'`);
      }

      const handler = createEventHandler(event, logger);
      if (event.once) {
        // Chạy 1 lần
        client.once(event.name, handler);
      } else {
        // Chạy mỗi khi event xảy ra
        client.on(event.name, handler);
      }

      logger.info(`  ✓ Event: ${event.name} (${event.once ? 'once' : 'on'})`);
    }

    logger.success('Tất cả events đã được tải!');
  } catch (error) {
    logRuntimeError(logger, 'Lỗi khi tải events:', error);
    throw error;
  }
}

// ========================
// Xử lý lỗi không bắt được
// ========================
process.on('unhandledRejection', (error) => {
  logRuntimeError(logger, 'Unhandled Promise Rejection:', error);
});

process.on('uncaughtException', (error) => {
  console.error('[BOT UNCAUGHT EXCEPTION]', error?.stack || error?.message || error);
  logRuntimeError(logger, 'Uncaught Exception:', error);
  setTimeout(() => process.exit(1), 250).unref();
});

// Xử lý khi process bị kill (Ctrl+C)
process.on('SIGINT', () => {
  logger.info('Bot đang tắt...');
  stopHeartbeat();
  stopMeetingScheduler();
  stopAllMeetingRecordings();
  stopChangelogScheduler();
  stopGiveawayScheduler();
  stopChatGamesScheduler();
  stopModerationScheduler();
  stopAiSupportRuntime();
  client.destroy();
  process.exit(0);
});

process.on('SIGTERM', () => {
  logger.info('Bot đang tắt (SIGTERM)...');
  stopHeartbeat();
  stopMeetingScheduler();
  stopAllMeetingRecordings();
  stopChangelogScheduler();
  stopGiveawayScheduler();
  stopChatGamesScheduler();
  stopModerationScheduler();
  stopAiSupportRuntime();
  client.destroy();
  process.exit(0);
});

// ========================
// Khởi động Bot
// ========================
async function start() {
  logger.info('========================================');
  logger.info('     Discord Ticket Bot đang khởi động   ');
  logger.info('========================================');

  try {
    // Tải commands vào Collection
    await loadCommands();

    // Tải events
    await loadEvents();

    // Đăng nhập vào Discord
    logger.info('Đang kết nối với Discord...');
    await client.login(process.env.BOT_TOKEN);
  } catch (error) {
    logRuntimeError(logger, 'Lỗi khi khởi động bot:', error);

    if (error?.code === 'TokenInvalid') {
      logger.error('BOT_TOKEN không hợp lệ! Kiểm tra lại trong .env');
    }

    process.exit(1);
  }
}

// Chạy bot
start();
