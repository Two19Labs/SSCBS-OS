// Shared IST academic season bounds (inclusive YYYY-MM-DD strings).
// Automatically reverts to normal schedules after EXAM_SEASON_END.
export const EXAM_SEASON_START = '2026-11-29';
export const EXAM_SEASON_END = '2027-01-02';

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

export function isExamSeason(istDateStr = getISTDateString()) {
  if (!istDateStr) return false;
  return istDateStr >= EXAM_SEASON_START && istDateStr <= EXAM_SEASON_END;
}
