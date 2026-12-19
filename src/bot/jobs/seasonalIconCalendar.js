// The live MiniMOTD events.conf uses whole local days, including the final day.
// Enabled entries in descending priority, then ascending event ID. Values are MMDD.
// Major holidays start early (~14-15 days ahead, or immediately after Noel for New Year) so the server showcases seasonal avatars longer.
const events = [
  ['tet-nguyen-dan', 1215, 107, true],
  ['tet-duong-lich', 1228, 105],
  ['giang-sinh', 1210, 1227],
  ['quoc-khanh-2-9', 818, 903],
  ['gio-to-hung-vuong', 310, 311, true],
  ['giai-phong-30-4', 416, 503],
  ['trung-thu', 801, 817, true],
  ['phu-nu-20-10', 1020, 1021],
  ['halloween', 1016, 1102],
  ['nha-giao-vn', 1120, 1121],
  ['vu-lan', 715, 716, true],
  ['phu-nu-8-3', 308, 309],
  ['thieu-nhi-1-6', 601, 602],
  ['valentine', 214, 215],
  ['ca-thang-tu', 401, 401],
];

const dayMs = 86_400_000;
const offsetHours = 7;
const epochJulianDay = 2440588;
const synodicMonth = 29.530588853;
const lunarEpoch = 2415021.076998695;
const sinDeg = (degrees) => Math.sin(degrees * Math.PI / 180);

/*
 * Astronomy adapted from MiniMOTD's VietnameseLunarCalendar (Ho Ngoc Duc algorithm).
 * Copyright (c) 2020-2025 Jason Penilla
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
function newMoonDay(k) {
  const t = k / 1236.85;
  const t2 = t * t;
  const t3 = t2 * t;
  const jd = 2415020.75933 + 29.53058868 * k + 0.0001178 * t2 - 0.000000155 * t3
    + 0.00033 * sinDeg(166.56 + 132.87 * t - 0.009173 * t2);
  const m = 359.2242 + 29.10535608 * k - 0.0000333 * t2 - 0.00000347 * t3;
  const moon = 306.0253 + 385.81691806 * k + 0.0107306 * t2 + 0.00001236 * t3;
  const f = 21.2964 + 390.67050646 * k - 0.0016528 * t2 - 0.00000239 * t3;
  const correction = (0.1734 - 0.000393 * t) * sinDeg(m) + 0.0021 * sinDeg(2 * m)
    - 0.4068 * sinDeg(moon) - 0.0161 * sinDeg(2 * moon) - 0.0004 * sinDeg(3 * moon)
    + 0.0104 * sinDeg(2 * f) - 0.0051 * sinDeg(m + moon) - 0.0074 * sinDeg(m - moon)
    - 0.0004 * sinDeg(2 * f + m) - 0.0004 * sinDeg(2 * f - m)
    + 0.0006 * sinDeg(2 * f + moon) + 0.0010 * sinDeg(2 * f - moon)
    + 0.0005 * sinDeg(2 * moon + m);
  const deltaT = t < -11
    ? 0.001 + 0.000839 * t + 0.0002261 * t2 - 0.00000845 * t3 - 0.000000081 * t * t3
    : -0.000278 + 0.000265 * t + 0.000262 * t2;
  return Math.floor(jd + correction - deltaT + 0.5 + offsetHours / 24);
}

function sunSector(day) {
  const t = (day - 0.5 - offsetHours / 24 - 2451545) / 36525;
  const m = 357.52910 + 35999.05030 * t - 0.0001559 * t * t - 0.00000048 * t ** 3;
  const longitude = 280.46645 + 36000.76983 * t + 0.0003032 * t * t
    + (1.914600 - 0.004817 * t - 0.000014 * t * t) * sinDeg(m)
    + (0.019993 - 0.000101 * t) * sinDeg(2 * m) + 0.000290 * sinDeg(3 * m);
  return Math.floor((longitude - 360 * Math.floor(longitude / 360)) / 30);
}

function lunarMonth11(year) {
  const december31 = Date.UTC(year, 11, 31) / dayMs + epochJulianDay;
  const k = Math.floor((december31 - 2415021) / synodicMonth);
  const moon = newMoonDay(k);
  return sunSector(moon) >= 9 ? newMoonDay(k - 1) : moon;
}

function lunarDay(year, monthDay) {
  const month = Math.floor(monthDay / 100);
  const anchorYear = month < 11 ? year - 1 : year;
  const anchor = lunarMonth11(anchorYear);
  const k = Math.round((anchor - lunarEpoch) / synodicMonth);
  let offset = (month + 1) % 12;
  if (lunarMonth11(anchorYear + 1) - anchor > 365) {
    // The leap month is the first lunation whose end stays in the same solar sector.
    let leap = 1;
    while (leap < 13 && sunSector(newMoonDay(k + leap)) !== sunSector(newMoonDay(k + leap + 1))) leap++;
    if (offset >= leap) offset++;
  }
  return newMoonDay(k + offset) + (monthDay % 100) - 1;
}

/** Returns the MiniMOTD icon basename for an instant in Vietnam. */
export function seasonalIcon(date) {
  const local = new Date(date.getTime() + offsetHours * 3_600_000);
  if (!Number.isFinite(local.getTime())) throw new RangeError('Invalid seasonal icon date');
  const today = Math.floor(local.getTime() / dayMs) + epochJulianDay;
  const year = local.getUTCFullYear();
  const monthDay = (local.getUTCMonth() + 1) * 100 + local.getUTCDate();
  for (const [icon, start, end, lunar] of events) {
    if (lunar) {
      // January can still be in the previous lunar year, including a Tết window.
      for (const anchor of [year - 1, year]) {
        if (today >= lunarDay(anchor, start) && today <= lunarDay(anchor + Number(start > end), end)) return icon;
      }
    } else if (start <= end ? monthDay >= start && monthDay <= end : monthDay >= start || monthDay <= end) {
      return icon;
    }
  }
  return 'logo';
}
