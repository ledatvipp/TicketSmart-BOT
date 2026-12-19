import assert from 'node:assert/strict';
import test from 'node:test';
import { seasonalIcon } from '../src/bot/jobs/seasonalIconCalendar.js';

const atNoon = (date) => seasonalIcon(new Date(date + 'T12:00:00+07:00'));

test('uses local midnight and includes the last configured Vietnamese day', () => {
  assert.equal(seasonalIcon(new Date('2026-11-19T16:59:59.999Z')), 'logo');
  assert.equal(seasonalIcon(new Date('2026-11-19T17:00:00Z')), 'nha-giao-vn');
  assert.equal(seasonalIcon(new Date('2026-11-21T16:59:59.999Z')), 'nha-giao-vn');
  assert.equal(seasonalIcon(new Date('2026-11-21T17:00:00Z')), 'logo');
});

test('selects the configured solar icon, including early major holidays and single-day events', () => {
  for (const [day, icon] of [
    ['2026-12-09', 'logo'],
    ['2026-12-10', 'giang-sinh'], // Noel sớm 15 ngày (từ 10/12).
    ['2026-12-26', 'giang-sinh'],
    ['2026-12-27', 'giang-sinh'],
    ['2026-12-28', 'tet-duong-lich'],
    ['2026-12-31', 'tet-duong-lich'],
    ['2027-01-02', 'tet-duong-lich'],
    ['2027-01-05', 'tet-duong-lich'],
    ['2027-01-06', 'logo'], // Sau Tết Dương lịch trở lại logo thường.
    ['2027-02-14', 'valentine'],
    ['2026-03-08', 'phu-nu-8-3'],
    ['2026-04-01', 'ca-thang-tu'],
    ['2026-04-02', 'logo'],
    ['2026-04-15', 'logo'],
    ['2026-04-16', 'giai-phong-30-4'], // 30/4 - 1/5 sớm ~14-15 ngày.
    ['2026-05-02', 'giai-phong-30-4'],
    ['2026-05-03', 'giai-phong-30-4'],
    ['2026-05-04', 'logo'],
    ['2026-06-01', 'thieu-nhi-1-6'],
    ['2026-08-17', 'logo'],
    ['2026-08-18', 'quoc-khanh-2-9'], // Quốc Khánh 2/9 sớm 15 ngày.
    ['2026-09-02', 'quoc-khanh-2-9'],
    ['2026-10-15', 'logo'],
    ['2026-10-16', 'halloween'], // Halloween sớm 15 ngày.
    ['2026-10-20', 'phu-nu-20-10'], // Vẫn ưu tiên 20/10 khi trùng trong khoảng Halloween.
    ['2026-10-22', 'halloween'],
    ['2026-11-01', 'halloween'],
    ['2026-11-02', 'halloween'],
    ['2026-11-03', 'logo'],
  ]) assert.equal(atNoon(day), icon, day);
});

test('matches lunar windows and gives higher-priority events precedence on overlaps', () => {
  for (const [day, icon] of [
    ['2026-02-01', 'logo'],
    ['2026-02-02', 'tet-nguyen-dan'], // 15 tháng Chạp (sớm 15 ngày trước Mùng 1 Tết).
    ['2026-02-14', 'tet-nguyen-dan'], // Beats Valentine.
    ['2026-02-23', 'tet-nguyen-dan'], // Mùng 7 Tết ÂL.
    ['2026-02-24', 'logo'],
    ['2026-04-26', 'gio-to-hung-vuong'], // Ưu tiên Giỗ Tổ 10/3 ÂL khi trùng khoảng 30/4.
    ['2026-08-26', 'quoc-khanh-2-9'], // Quốc Khánh (sớm từ 18/8) ưu tiên hơn Vu Lan.
    ['2027-08-16', 'vu-lan'],
    ['2026-09-10', 'logo'],
    ['2026-09-11', 'trung-thu'], // 1/8 ÂL (sớm 14 ngày trước Rằm Trung Thu).
    ['2026-09-22', 'trung-thu'],
    ['2026-09-27', 'trung-thu'], // 17/8 ÂL.
    ['2026-09-28', 'logo'],
    ['2028-09-03', 'quoc-khanh-2-9'], // Beats Vu Lan.
    ['2028-09-04', 'vu-lan'],
    ['2006-08-08', 'vu-lan'],
    ['2006-09-07', 'logo'], // Vu Lan does not repeat in the leap seventh month.
  ]) assert.equal(atNoon(day), icon, day);
});
