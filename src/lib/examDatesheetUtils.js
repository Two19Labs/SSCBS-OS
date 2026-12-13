import examDatesheets from '../data/examDatesheets.json' with { type: 'json' };

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function getProgramKey(course, semester) {
  if (!course || !semester) return '';
  return `${String(course).trim()}::${String(semester).trim()}::${examDatesheets.sessionId || 'dec-2026'}`;
}

export function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string' || !timeStr.includes(':')) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

export function minutesToTime24(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTime12h(timeStr) {
  const mins = parseTimeToMinutes(timeStr);
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function parseISODateUTC(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatExamDate(isoDate) {
  const dt = parseISODateUTC(isoDate);
  if (!dt) return { short: isoDate || '', dayShort: '', dayFull: '', compact: isoDate || '' };
  const dayIdx = dt.getUTCDay();
  const dd = dt.getUTCDate();
  const mon = MONTHS_SHORT[dt.getUTCMonth()];
  return {
    dayShort: DAYS_SHORT[dayIdx],
    dayFull: DAYS_FULL[dayIdx],
    compact: `${dd} ${mon}`,
    short: `${DAYS_SHORT[dayIdx]}, ${dd} ${mon}`,
  };
}

export function diffDaysISO(fromIso, toIso) {
  const a = parseISODateUTC(fromIso);
  const b = parseISODateUTC(toIso);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function formatDurationCompact(totalMinutes) {
  const m = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h > 0 && rem > 0) return `${h}h ${rem}m`;
  if (h > 0) return `${h}h`;
  return `${rem}m`;
}

export function getDefaultExams(course, semester) {
  if (!course || !semester) return [];
  const courseMap = examDatesheets.courses?.[String(course).trim()];
  const list = courseMap?.[String(semester).trim()];
  if (!Array.isArray(list)) return [];
  return list.map((item) => normalizeExamEntry(item, false));
}

export function normalizeExamEntry(raw, isCustom = Boolean(raw?.isCustom)) {
  const startTime = /^\d{2}:\d{2}$/.test(raw?.startTime || '') ? raw.startTime : '09:30';
  const startMin = parseTimeToMinutes(startTime);
  const hasExplicitEnd = /^\d{2}:\d{2}$/.test(raw?.endTime || '') && parseTimeToMinutes(raw.endTime) > startMin;
  const endTime = hasExplicitEnd ? raw.endTime : minutesToTime24(startMin + 180);
  const endMin = parseTimeToMinutes(endTime);
  const durationMinutes = Math.max(0, endMin - startMin);
  const startLabel = formatTime12h(startTime);
  const endLabel = formatTime12h(endTime);

  return {
    id: String(raw?.id || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    subject: String(raw?.subject || '').trim(),
    date: String(raw?.date || '').trim(),
    startTime,
    endTime,
    startLabel,
    endLabel,
    durationMinutes,
    durationLabel: formatDurationCompact(durationMinutes),
    timeRangeLabel: `${startLabel} – ${endLabel}`,
    paperType: String(raw?.paperType || (isCustom ? 'CUSTOM' : 'DSC')).trim().toUpperCase(),
    upc: String(raw?.upc || '').trim(),
    isElective: Boolean(raw?.isElective),
    isCustom,
    note: raw?.note || null,
  };
}

export function sortExamsChronologically(exams) {
  return [...exams].sort((a, b) => {
    const dateCmp = String(a.date).localeCompare(String(b.date));
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = parseTimeToMinutes(a.startTime) - parseTimeToMinutes(b.startTime);
    if (timeCmp !== 0) return timeCmp;
    const typeOrder = { DSC: 0, CORE: 0, DSE: 1, GE: 2, VAC: 3, AEC: 4, ER: 5, CUSTOM: 6 };
    const tA = typeOrder[a.paperType] ?? 9;
    const tB = typeOrder[b.paperType] ?? 9;
    if (tA !== tB) return tA - tB;
    return String(a.subject).localeCompare(String(b.subject));
  });
}

/**
 * Merges default exams for (course, semester) with user's overlay customization ({ removedIds, addedExams }).
 */
export function buildEffectiveExams(course, semester, customization = null) {
  const defaults = getDefaultExams(course, semester);
  const removedSet = new Set(Array.isArray(customization?.removedIds) ? customization.removedIds : []);
  const added = Array.isArray(customization?.addedExams)
    ? customization.addedExams.map((e) => normalizeExamEntry(e, true)).filter((e) => e.subject && /^\d{4}-\d{2}-\d{2}$/.test(e.date))
    : [];

  const keptDefaults = defaults.filter((d) => !removedSet.has(d.id));
  const merged = [...keptDefaults, ...added];
  return sortExamsChronologically(merged);
}

/**
 * Returns a Map<slotKey, exams[]> identifying slots (`date|startTime`) with 1 or more papers.
 */
export function groupExamsBySlot(exams) {
  const slotsMap = new Map();
  for (const exam of sortExamsChronologically(exams)) {
    const key = `${exam.date}|${exam.startTime}`;
    if (!slotsMap.has(key)) {
      slotsMap.set(key, {
        key,
        date: exam.date,
        startTime: exam.startTime,
        endTime: exam.endTime,
        startLabel: exam.startLabel,
        endLabel: exam.endLabel,
        durationLabel: exam.durationLabel,
        timeRangeLabel: exam.timeRangeLabel,
        hasMixedDurations: false,
        exams: [],
      });
    }
    const slot = slotsMap.get(key);
    slot.exams.push(exam);
    // Use longest window if different papers share same start time
    if (parseTimeToMinutes(exam.endTime) > parseTimeToMinutes(slot.endTime)) {
      slot.endTime = exam.endTime;
      slot.endLabel = exam.endLabel;
      slot.durationLabel = formatDurationCompact(
        parseTimeToMinutes(slot.endTime) - parseTimeToMinutes(slot.startTime)
      );
      slot.timeRangeLabel = `${slot.startLabel} – ${slot.endLabel}`;
    }
    if (slot.exams.some((item) => item.endTime !== slot.endTime)) {
      slot.hasMixedDurations = true;
    }
  }
  return Array.from(slotsMap.values());
}

/**
 * Computes full status for HomeDashboard Hero Card and Datesheet Modal given current IST date & minutes.
 */
export function resolveExamStatus(exams, todayStr, currentMinutes, currentSeconds = 0) {
  const sorted = sortExamsChronologically(exams);
  const slots = groupExamsBySlot(sorted);
  const totalCount = sorted.length;

  const isSlotFinished = (slot) => {
    if (slot.date < todayStr) return true;
    if (slot.date > todayStr) return false;
    return currentMinutes >= parseTimeToMinutes(slot.endTime);
  };

  const isSlotLive = (slot) => {
    if (slot.date !== todayStr) return false;
    const startMin = parseTimeToMinutes(slot.startTime);
    const endMin = parseTimeToMinutes(slot.endTime);
    return currentMinutes >= startMin && currentMinutes < endMin;
  };

  const completedCount = sorted.filter((ex) => {
    if (ex.date < todayStr) return true;
    if (ex.date > todayStr) return false;
    return currentMinutes >= parseTimeToMinutes(ex.endTime);
  }).length;

  const remainingCount = totalCount - completedCount;
  const liveSlot = slots.find(isSlotLive) || null;
  const upcomingSlots = slots.filter((s) => !isSlotFinished(s) && s !== liveSlot);
  const nextSlot = upcomingSlots[0] || null;
  const overlapCount = slots.filter((s) => s.exams.length > 1).length;

  let liveProgress = 0;
  let liveRemainingLabel = '';
  if (liveSlot) {
    const startSec = parseTimeToMinutes(liveSlot.startTime) * 60;
    const endSec = parseTimeToMinutes(liveSlot.endTime) * 60;
    const nowSec = currentMinutes * 60 + currentSeconds;
    const leftSec = Math.max(0, endSec - nowSec);
    liveProgress = Math.max(0, Math.min(100, ((nowSec - startSec) / Math.max(1, endSec - startSec)) * 100));
    const leftH = Math.floor(leftSec / 3600);
    const leftM = Math.floor((leftSec % 3600) / 60);
    liveRemainingLabel = leftH > 0 ? `${leftH}h ${leftM}m left` : `${Math.max(1, leftM)}m left`;
  }

  let state = 'none'; // 'empty' | 'live' | 'today' | 'upcoming' | 'all_done'
  if (totalCount === 0) {
    state = 'empty';
  } else if (liveSlot) {
    state = 'live';
  } else if (nextSlot && nextSlot.date === todayStr) {
    state = 'today';
  } else if (nextSlot) {
    state = 'upcoming';
  } else {
    state = 'all_done';
  }

  let countdownLabel = '';
  if (state === 'today' && nextSlot) {
    const diffMins = Math.max(1, parseTimeToMinutes(nextSlot.startTime) - currentMinutes);
    countdownLabel = `IN ${formatDurationCompact(diffMins).toUpperCase()}`;
  } else if (state === 'upcoming' && nextSlot) {
    const days = diffDaysISO(todayStr, nextSlot.date);
    if (days === 1) countdownLabel = 'TOMORROW';
    else if (days > 1) countdownLabel = `IN ${days} DAYS`;
  }

  const slotOverlapKeys = new Set(slots.filter((s) => s.exams.length > 1).map((s) => s.key));

  return {
    state,
    sorted,
    slots,
    totalCount,
    completedCount,
    remainingCount,
    liveSlot,
    nextSlot,
    upcomingSlots,
    overlapCount,
    slotOverlapKeys,
    liveProgress,
    liveRemainingLabel,
    countdownLabel,
  };
}
