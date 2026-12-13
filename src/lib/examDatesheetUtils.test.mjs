import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getAcademicPhase,
  isDatesheetActive,
  isSemesterBreak,
  isExamSeason,
} from './academicSeason.js';
import {
  getDefaultExams,
  buildEffectiveExams,
  resolveExamStatus,
  getProgramKey,
  formatExamDate,
  formatTime12h,
} from './examDatesheetUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const datesheetJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../data/examDatesheets.json'), 'utf8')
);

test('examDatesheets.json validates all 12 course/semester schedules cleanly', () => {
  const courses = ['BMS', 'BBA FIA', 'Bsc Comp Sci'];
  const sems = ['1', '3', '5', '7'];

  for (const c of courses) {
    assert.ok(datesheetJson.courses[c], `Missing course ${c}`);
    for (const s of sems) {
      const list = getDefaultExams(c, s);
      assert.ok(list.length >= 3, `${c} Sem ${s} should have at least 3 papers`);
      const seenIds = new Set();
      for (const item of list) {
        assert.ok(item.id && !seenIds.has(item.id), `Duplicate/missing id in ${c} ${s}: ${item.id}`);
        seenIds.add(item.id);
        assert.match(item.date, /^2026-12-\d{2}$/, `Invalid date ${item.date}`);
        assert.ok(item.date >= '2026-12-04' && item.date <= '2026-12-28', `Out of Dec 4-28 window: ${item.date}`);
        assert.match(item.startTime, /^\d{2}:\d{2}$/);
        assert.match(item.endTime, /^\d{2}:\d{2}$/);
        assert.ok(item.subject.length > 2);
      }
    }
  }
});

test('academicSeason transitions cleanly from exam (<= Dec 28) -> break (Dec 29+) -> classes', () => {
  assert.equal(getAcademicPhase('2026-12-13'), 'exam');
  assert.equal(getAcademicPhase('2026-12-28'), 'exam');
  assert.equal(isDatesheetActive('2026-12-28'), true);
  assert.equal(isSemesterBreak('2026-12-28'), false);
  assert.equal(isExamSeason('2026-12-28'), true);

  assert.equal(getAcademicPhase('2026-12-29'), 'break');
  assert.equal(isDatesheetActive('2026-12-29'), false);
  assert.equal(isSemesterBreak('2026-12-29'), true);
  // Old odd-semester classes stay paused on Dec 29+
  assert.equal(isExamSeason('2026-12-29'), true);

  assert.equal(getAcademicPhase('2027-01-10'), 'break');
  assert.equal(getAcademicPhase('2027-01-11'), 'classes');
  assert.equal(isExamSeason('2027-01-11'), false);
});

test('Next exam resolution on Dec 13 evening shows Dec 14 paper for BMS Sem 1', () => {
  const exams = buildEffectiveExams('BMS', '1', null);
  const status = resolveExamStatus(exams, '2026-12-13', 22 * 60 + 45);

  assert.equal(status.state, 'upcoming');
  assert.equal(status.countdownLabel, 'TOMORROW');
  assert.equal(status.nextSlot.date, '2026-12-14');
  assert.equal(status.nextSlot.exams.length, 1);
  assert.equal(status.nextSlot.exams[0].subject, 'Financial Accounting and Analysis');
  assert.equal(status.nextSlot.exams[0].upc, '2922061103');
  assert.equal(status.completedCount, 2);
  assert.equal(status.remainingCount, 7);
});

test('Removing an elective trims shared slot cleanly and adding custom exam re-sorts chronologically', () => {
  const defaults = getDefaultExams('BMS', '3');
  const before = resolveExamStatus(defaults, '2026-12-20', 10 * 60);
  assert.equal(before.nextSlot.date, '2026-12-21');
  assert.equal(before.nextSlot.exams.length, 2);
  assert.ok(before.slotOverlapKeys.has('2026-12-21|14:30'));

  // Remove "The Art of Being Happy" and add a custom paper on Dec 19
  const customized = buildEffectiveExams('BMS', '3', {
    removedIds: ['bms-3-6967000019'],
    addedExams: [
      {
        id: 'custom-er-1',
        subject: 'Back Paper — Financial Accounting',
        date: '2026-12-19',
        startTime: '09:30',
        paperType: 'ER',
        isCustom: true,
      },
    ],
  });

  const onDec19Eve = resolveExamStatus(customized, '2026-12-19', 18 * 60);
  assert.equal(onDec19Eve.nextSlot.date, '2026-12-21');
  assert.equal(onDec19Eve.nextSlot.exams.length, 1);
  assert.equal(onDec19Eve.nextSlot.exams[0].subject, 'Social and Emotional Learning');
  assert.equal(onDec19Eve.slotOverlapKeys.has('2026-12-21|14:30'), false);

  const onDec18Eve = resolveExamStatus(customized, '2026-12-18', 20 * 60);
  assert.equal(onDec18Eve.nextSlot.date, '2026-12-19');
  assert.equal(onDec18Eve.nextSlot.exams[0].subject, 'Back Paper — Financial Accounting');
});

test('Live exam window, VAC 1h window, and early all_done state resolve accurately', () => {
  const bsc1 = buildEffectiveExams('Bsc Comp Sci', '1', null);
  const liveStatus = resolveExamStatus(bsc1, '2026-12-14', 11 * 60, 0);
  assert.equal(liveStatus.state, 'live');
  assert.equal(liveStatus.liveProgress, 50);
  assert.equal(liveStatus.liveRemainingLabel, '1h 30m left');

  // Regular Sem 1 VAC ends at 10:30 AM (1 hr duration)
  const afterVac = resolveExamStatus(bsc1, '2026-12-21', 10 * 60 + 35);
  assert.equal(afterVac.nextSlot.date, '2026-12-23');

  // B.Sc. CS Sem 7 ends Dec 14 at 17:30 -> all_done on Dec 15 before Dec 29 break
  const cs7 = buildEffectiveExams('Bsc Comp Sci', '7', null);
  const doneEarly = resolveExamStatus(cs7, '2026-12-15', 10 * 60);
  assert.equal(doneEarly.state, 'all_done');
  assert.equal(doneEarly.completedCount, 3);
  assert.equal(doneEarly.remainingCount, 0);
});

test('Verified DU exam durations apply across VAC, AEC (EVS/Hindi/MIL), GE (DSSEED/Analytics), and DSC/DSE', () => {
  const bms1 = buildEffectiveExams('BMS', '1', null);
  const byUpc1 = new Map(bms1.map((e) => [e.upc, e]));

  // DSC (3h)
  assert.equal(byUpc1.get('2922061101').endTime, '12:30');
  assert.equal(byUpc1.get('2922061101').durationMinutes, 180);
  assert.equal(byUpc1.get('2922061101').timeRangeLabel, '9:30 AM – 12:30 PM');

  // VAC (1h)
  assert.equal(byUpc1.get('6967000002').endTime, '10:30');
  assert.equal(byUpc1.get('6967000002').durationLabel, '1h');
  assert.equal(byUpc1.get('6967000002').timeRangeLabel, '9:30 AM – 10:30 AM');

  // GE DSSEED (2L+2P = 2h) vs Analytics/Commerce GE (3L = 3h)
  assert.equal(byUpc1.get('6904000001').endTime, '11:30');
  assert.equal(byUpc1.get('6904000001').durationLabel, '2h');
  assert.equal(byUpc1.get('6904000001').timeRangeLabel, '9:30 AM – 11:30 AM');
  assert.equal(byUpc1.get('6914000001').endTime, '12:30');
  assert.equal(byUpc1.get('2414001002').endTime, '12:30');

  // AEC EVS-I (1h regular Part A)
  assert.equal(byUpc1.get('2181001001').endTime, '10:30');
  assert.equal(byUpc1.get('2181001001').durationLabel, '1h');

  // BMS Sem 3 & BBA FIA Sem 3 (EVS-II = 1h, Hindi = 2h, Tamil = 2h afternoon, DSC/DSE = 3h)
  const bms3 = buildEffectiveExams('BMS', '3', null);
  const byUpc3 = new Map(bms3.map((e) => [e.upc, e]));
  assert.equal(byUpc3.get('2181002001').endTime, '10:30');
  assert.equal(byUpc3.get('2051002001').endTime, '11:30');
  assert.equal(byUpc3.get('2081002017').startTime, '14:30');
  assert.equal(byUpc3.get('2081002017').endTime, '16:30');
  assert.equal(byUpc3.get('2081002017').timeRangeLabel, '2:30 PM – 4:30 PM');

  // Shared Dec 28 morning slot mixes 1h EVS-II and 2h Hindi until trimmed
  const dec28Status = resolveExamStatus(bms3, '2026-12-27', 20 * 60);
  assert.equal(dec28Status.nextSlot.date, '2026-12-28');
  assert.equal(dec28Status.nextSlot.hasMixedDurations, true);

  // Removing Hindi leaves only 1h EVS-II with exact 9:30 AM – 10:30 AM window
  const evsOnly = buildEffectiveExams('BMS', '3', {
    removedIds: ['bms-3-2051002001', 'bms-3-2051002002', 'bms-3-2051002003', 'bms-3-2051002004'],
  });
  const evsOnlyStatus = resolveExamStatus(evsOnly, '2026-12-27', 20 * 60);
  assert.equal(evsOnlyStatus.nextSlot.hasMixedDurations, false);
  assert.equal(evsOnlyStatus.nextSlot.timeRangeLabel, '9:30 AM – 10:30 AM');
});

test('Formatting & key helpers behave deterministically', () => {
  assert.equal(getProgramKey('BBA FIA', '3'), 'BBA FIA::3::dec-2026');
  assert.equal(formatTime12h('09:30'), '9:30 AM');
  assert.equal(formatTime12h('14:30'), '2:30 PM');
  assert.equal(formatExamDate('2026-12-14').short, 'Mon, 14 Dec');
});
