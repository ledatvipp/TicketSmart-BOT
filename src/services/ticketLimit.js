export const DEFAULT_MAX_OPEN_TICKETS_PER_USER = 2;
export const MAX_OPEN_TICKETS_PER_USER = DEFAULT_MAX_OPEN_TICKETS_PER_USER;

/**
 * Tính toán giới hạn số ticket mở cho một người dùng.
 * Ưu tiên optionMax > 0 và fallback về globalMax || DEFAULT_MAX_OPEN_TICKETS_PER_USER (2).
 * Giới hạn của option không vượt quá giới hạn toàn cục đã cấu hình.
 */
export function getOpenTicketLimit(optionMax, globalMax) {
  const effectiveGlobal = Number(globalMax) > 0 ? Number(globalMax) : DEFAULT_MAX_OPEN_TICKETS_PER_USER;
  const requestedOption = Math.max(0, Number(optionMax || 0));
  return requestedOption > 0 ? Math.min(requestedOption, effectiveGlobal) : effectiveGlobal;
}
