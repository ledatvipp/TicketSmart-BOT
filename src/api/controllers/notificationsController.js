import {
  listNotifications, countUnread, markRead, markAllRead, dismissNotification,
} from '../../lib/notifications.js';
import { cleanInteger, cleanString } from '../security/validation.js';

export async function getNotifications(req, res, next) {
  try {
    const data = await listNotifications(req.user, {
      limit: cleanInteger(req.query.limit, { min: 1, max: 100, fallback: 30 }),
      offset: cleanInteger(req.query.offset, { min: 0, max: 10_000, fallback: 0 }),
      unreadOnly: req.query.unreadOnly === 'true',
      category: req.query.category ? cleanString(req.query.category, { min: 1, max: 40, allowEmpty: false }) : null,
    });
    res.json({ success: true, data });
  } catch (error) { next(error); }
}

export async function getUnreadCount(req, res, next) {
  try {
    res.json({ success: true, data: { unread: await countUnread(req.user) } });
  } catch (error) { next(error); }
}

export async function postMarkRead(req, res, next) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    if (!ids || ids.length === 0 || ids.length > 200 || ids.some((id) => typeof id !== 'string')) {
      return res.status(400).json({ success: false, message: 'Danh sách thông báo không hợp lệ' });
    }
    const marked = await markRead(req.user, ids);
    res.json({ success: true, data: { marked, unread: await countUnread(req.user) } });
  } catch (error) { next(error); }
}

export async function postMarkAllRead(req, res, next) {
  try {
    const marked = await markAllRead(req.user);
    res.json({ success: true, data: { marked, unread: await countUnread(req.user) } });
  } catch (error) { next(error); }
}

export async function deleteNotification(req, res, next) {
  try {
    const ok = await dismissNotification(req.user, req.params.id);
    if (!ok) return res.status(404).json({ success: false, message: 'Không tìm thấy thông báo' });
    res.json({ success: true, data: { unread: await countUnread(req.user) } });
  } catch (error) { next(error); }
}
