'use strict';
/** 時間工具：提問額度以台北時間（UTC+8，無日光節約）換日 */
const TPE_OFFSET_MS = 8 * 3600 * 1000;

function taipeiDayStart(date = new Date()) {
  const t = new Date(date.getTime() + TPE_OFFSET_MS);
  const utcMidnight = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  return new Date(utcMidnight - TPE_OFFSET_MS);
}

function taipeiWeekStart(date = new Date()) {
  const dayStart = taipeiDayStart(date);
  const t = new Date(dayStart.getTime() + TPE_OFFSET_MS);
  const dow = (t.getUTCDay() + 6) % 7; // 週一為 0
  return new Date(dayStart.getTime() - dow * 86400000);
}

function taipeiMonthStart(date = new Date()) {
  const t = new Date(date.getTime() + TPE_OFFSET_MS);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1) - TPE_OFFSET_MS);
}

function taipeiMonthKey(date = new Date()) {
  const t = new Date(date.getTime() + TPE_OFFSET_MS);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { taipeiDayStart, taipeiWeekStart, taipeiMonthStart, taipeiMonthKey, formatSec, sleep };
