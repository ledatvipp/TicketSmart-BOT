// Socket.IO realtime với cùng RBAC/object scope như REST.
import { Server } from 'socket.io';
import { prisma } from './db.js';
import { authenticateAccessToken } from '../api/middleware/auth.js';
import { canViewInternal, findAccessibleTicket, hasPermission, permissionsForStaff } from '../api/security/policy.js';
import { publicTicketPayload } from '../api/security/policyCore.js';

let io = null;

function joinPermissionRooms(socket) {
  socket.join('authenticated');
  socket.join(`staff:${socket.user.discordId}`);
  socket.join(`role:${socket.user.role}`);
  for (const permission of permissionsForStaff(socket.user)) {
    if (permission !== '*') socket.join(`perm:${permission}`);
  }
  if (hasPermission(socket.user, '*') || socket.user.allOptions) {
    socket.join('tickets:all');
  } else {
    for (const optionId of socket.user.allowedOptions || []) socket.join(`option:${optionId}`);
  }
}

const SOCKET_AUTH_WINDOW_MS = 5 * 60_000;
const SOCKET_AUTH_MAX_FAILURES = 30;
const SOCKET_MAX_CONNECTIONS_PER_IP = Math.max(1, Number(process.env.SOCKET_MAX_CONNECTIONS_PER_IP) || 20);

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/$/, '');
}

export function attachSocket(httpServer, { corsOrigins = [], resolveIp, onSecurityEvent } = {}) {
  const allowedOrigins = new Set(corsOrigins.map(normalizeOrigin).filter(Boolean));
  const allowAnyOrigin = allowedOrigins.has('*');
  const ipOf = (source) => (typeof resolveIp === 'function' ? resolveIp(source) : source?.socket?.remoteAddress) || 'unknown';
  const authFailures = new Map(); // ip -> { count, resetAt }
  const connectionsByIp = new Map(); // ip -> số socket đang mở
  const report = (event) => { try { onSecurityEvent?.(event); } catch { /* sự kiện bảo mật không được làm hỏng realtime */ } };

  io = new Server(httpServer, {
    cors: { origin: corsOrigins, credentials: true },
    path: '/socket.io',
    maxHttpBufferSize: 64 * 1024,
    connectTimeout: 10_000,
    transports: ['websocket', 'polling'],
    // CORS không áp dụng cho WebSocket upgrade, nên phải tự kiểm tra Origin để chặn Cross-Site WebSocket Hijacking.
    allowRequest(req, callback) {
      const origin = normalizeOrigin(req.headers.origin);
      if (origin && !allowAnyOrigin && !allowedOrigins.has(origin)) {
        report({ type: 'socket.origin_blocked', ip: ipOf(req), metadata: { origin } });
        return callback('Origin không được phép', false);
      }
      callback(null, true);
    },
  });

  io.use(async (socket, next) => {
    const ip = ipOf(socket.request);
    const now = Date.now();
    const failures = authFailures.get(ip);
    if (failures && failures.resetAt <= now) authFailures.delete(ip);
    if ((authFailures.get(ip)?.count || 0) >= SOCKET_AUTH_MAX_FAILURES) return next(new Error('Too many attempts'));

    const fail = (message, reason) => {
      const current = authFailures.get(ip) || { count: 0, resetAt: now + SOCKET_AUTH_WINDOW_MS };
      current.count += 1;
      authFailures.set(ip, current);
      report({ type: 'socket.denied', ip, metadata: { reason } });
      next(new Error(message));
    };

    try {
      const token = socket.handshake.auth?.token;
      if (!token) return fail('Missing access token', 'missing_token');
      socket.user = await authenticateAccessToken(token);
      if (!hasPermission(socket.user, 'ticket.view')) return fail('Forbidden', 'forbidden');
      if ((connectionsByIp.get(ip) || 0) >= SOCKET_MAX_CONNECTIONS_PER_IP) return next(new Error('Too many connections'));
      connectionsByIp.set(ip, (connectionsByIp.get(ip) || 0) + 1);
      socket.once('disconnect', () => {
        const remaining = (connectionsByIp.get(ip) || 1) - 1;
        if (remaining <= 0) connectionsByIp.delete(ip); else connectionsByIp.set(ip, remaining);
      });
      next();
    } catch (error) {
      const expired = error?.name === 'TokenExpiredError';
      if (expired) return next(new Error('Token expired'));
      fail('Unauthorized', 'invalid_token');
    }
  });

  // Dọn bộ đếm lỗi hết hạn để Map không phình vô hạn khi bị quét từ nhiều IP.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [ip, state] of authFailures) if (state.resetAt <= now) authFailures.delete(ip);
  }, SOCKET_AUTH_WINDOW_MS);
  sweeper.unref?.();
  httpServer.once('close', () => clearInterval(sweeper));


  io.on('connection', (socket) => {
    joinPermissionRooms(socket);
    const subscribed = new Set();
    let windowStartedAt = Date.now();
    let subscribeCount = 0;

    socket.on('ticket:subscribe', async (rawTicketId, ack = () => {}) => {
      try {
        if (Date.now() - windowStartedAt >= 60_000) {
          windowStartedAt = Date.now();
          subscribeCount = 0;
        }
        subscribeCount += 1;
        if (subscribeCount > 60) return ack({ ok: false, code: 'RATE_LIMITED' });
        const ticketId = String(rawTicketId || '').trim();
        if (!/^[A-Za-z0-9_-]{5,128}$/.test(ticketId)) return ack({ ok: false, code: 'INVALID_ID' });
        if (subscribed.size >= 25 && !subscribed.has(ticketId)) return ack({ ok: false, code: 'ROOM_LIMIT' });

        const ticket = await findAccessibleTicket({ id: ticketId, user: socket.user });
        if (!ticket) return ack({ ok: false, code: 'NOT_FOUND' });
        await socket.join(`ticket:${ticketId}`);
        if (canViewInternal(socket.user)) await socket.join(`ticket:${ticketId}:internal`);
        subscribed.add(ticketId);
        ack({ ok: true });
      } catch {
        ack({ ok: false, code: 'SUBSCRIBE_FAILED' });
      }
    });

    socket.on('ticket:unsubscribe', async (rawTicketId, ack = () => {}) => {
      const ticketId = String(rawTicketId || '').trim();
      await socket.leave(`ticket:${ticketId}`);
      await socket.leave(`ticket:${ticketId}:internal`);
      subscribed.delete(ticketId);
      ack({ ok: true });
    });
  });

  console.log('✅ Socket.IO ready with RBAC rooms');
  return io;
}

async function resolveTicketRouting(ticketId, payload) {
  const optionId = payload?.optionId
    || payload?.option?.id
    || (await prisma.ticket.findUnique({ where: { id: ticketId }, select: { optionId: true } }).catch(() => null))?.optionId
    || null;
  return { ticketId, optionId };
}

function emitScopedTicketEvent(event, payload, { ticketId, optionId, internal = false }) {
  if (!io) return;
  if (ticketId) {
    const specificName = event.match(/^ticket:[^:]+:(.+)$/)?.[1] || event;
    io.to(internal ? `ticket:${ticketId}:internal` : `ticket:${ticketId}`).emit(specificName, internal ? payload : publicTicketPayload(payload));
    const fields = payload?.ticket || payload || {};
    if (!internal && (Object.hasOwn(fields, 'aiSummary') || Object.hasOwn(fields, 'note'))) io.to(`ticket:${ticketId}:internal`).emit(specificName, payload);
  }
  if (internal) return;
  io.to('tickets:all').emit(event, publicTicketPayload(payload));
  io.to(optionId ? `option:${optionId}` : 'option:none').emit(event, publicTicketPayload(payload));
}

/**
 * API tương thích sync: tác vụ lookup routing chạy async và tự log lỗi.
 * Không còn broadcast toàn bộ ticket vào room dashboard global.
 */
export function emit(event, payload) {
  if (!io) return;

  const specific = event.match(/^ticket:([^:]+):(.+)$/);
  if (specific) {
    const ticketId = specific[1];
    resolveTicketRouting(ticketId, payload)
      .then((route) => emitScopedTicketEvent(event, payload, { ...route, internal: Boolean(payload?.isInternal) || specific[2] === 'audit' }))
      .catch((error) => console.warn('[SOCKET ROUTE]', error.message));
    return;
  }

  if (event.startsWith('ticket:')) {
    const ticketId = String(payload?.id || payload?.ticketId || '');
    if (!ticketId) return;
    resolveTicketRouting(ticketId, payload)
      .then((route) => emitScopedTicketEvent(event, payload, { ...route, internal: Boolean(payload?.isInternal) }))
      .catch((error) => console.warn('[SOCKET ROUTE]', error.message));
    return;
  }

  const roomByPrefix = [
    ['audit:', 'perm:audit.view'],
    ['rating:', 'perm:analytics.view'],
    ['canned:', 'perm:canned.view'],
    ['knowledge:', 'perm:knowledge.view'],
    ['smartlearn:', 'perm:smartlearn.view'],
    ['staff:', 'role:ADMIN'],
    ['config:', 'role:ADMIN'],
    ['security:', 'role:ADMIN'],
    ['system:', 'role:ADMIN'],
  ];
  const target = roomByPrefix.find(([prefix]) => event.startsWith(prefix))?.[1] || 'authenticated';
  io.to(target).emit(event, payload);
}

/** Gửi event tới hợp của nhiều room; mỗi socket chỉ nhận một lần dù thuộc nhiều room. */
export function emitToRooms(rooms, event, payload) {
  if (!io || !Array.isArray(rooms) || rooms.length === 0) return;
  let target = io;
  for (const room of rooms) target = target.to(room);
  target.emit(event, payload);
}

export function disconnectStaff(discordId, reason = 'permissions_changed') {
  if (!io) return;
  io.in(`staff:${discordId}`).disconnectSockets(true);
  console.log(`[socket] disconnected staff ${discordId}: ${reason}`);
}

export function getIo() {
  return io;
}
