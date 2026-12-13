// Shared IST academic season bounds (inclusive YYYY-MM-DD strings).
// Exams run through EXAM_DATESHEET_END (Dec 28, 2026).
// From Dec 29 onward through EXAM_SEASON_END, the dashboard holds in semester break ("Next semester is yet to start")
// until the upcoming semester schedule is published.
export const EXAM_SEASON_START = '2026-11-29';
export const EXAM_DATESHEET_END = '2026-12-28';
export const EXAM_SEASON_END = '2027-01-10';

export function getISTDateString(date = new Date()) {
  const utc = date.getTime() + date.getTimezoneOffset() * 60000;
  const ist = new Date(utc + 3600000 * 5.5);
  return (
    ist.getFullYear() +
    '-' +
    String(ist.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(ist.getDate()).padStart(2, '0')
  );
}

/**
 * Returns 'exam' | 'break' | 'classes' for the supplied IST YYYY-MM-DD string.
 */
export function getAcademicPhase(istDateStr = getISTDateString()) {
  if (!istDateStr) return 'classes';
  if (istDateStr >= EXAM_SEASON_START && istDateStr <= EXAM_DATESHEET_END) {
    return 'exam';
  }
  if (istDateStr > EXAM_DATESHEET_END && istDateStr <= EXAM_SEASON_END) {
    return 'break';
  }
  return 'classes';
}

export function isDatesheetActive(istDateStr = getISTDateString()) {
  return getAcademicPhase(istDateStr) === 'exam';
}

export function isSemesterBreak(istDateStr = getISTDateString()) {
  return getAcademicPhase(istDateStr) === 'break';
}

// True whenever regular classes and daily class alerts are paused (exams OR post-exam semester break).
export function isExamSeason(istDateStr = getISTDateString()) {
  return getAcademicPhase(istDateStr) !== 'classes';
}
