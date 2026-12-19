import { onBeforeUnmount } from 'vue';

/**
 * Chống kết quả request cũ ghi đè request mới:
 *   const token = guard.next();  ...await...  if (!guard.isCurrent(token)) return;
 * `invalidate()` huỷ mọi request đang bay (dùng khi unmount).
 */
export function useRequestGuard() {
  let seq = 0;
  const guard = {
    next: () => ++seq,
    isCurrent: (token) => token === seq,
    invalidate: () => { seq += 1; },
  };
  onBeforeUnmount(guard.invalidate);
  return guard;
}

/** Debounce có `cancel()`; tự huỷ timer khi component unmount. */
export function useDebouncedFn(fn, delay = 300) {
  let timer = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const debounced = (...args) => {
    cancel();
    timer = setTimeout(() => { timer = null; fn(...args); }, delay);
  };
  debounced.cancel = cancel;
  onBeforeUnmount(cancel);
  return debounced;
}

/** Lấy thông điệp lỗi hiển thị cho người dùng từ lỗi axios. */
export function errorMessage(error, fallback = 'Đã xảy ra lỗi') {
  return error?.response?.data?.message || error?.message || fallback;
}
