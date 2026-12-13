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

test('Formatting & key helpers behave deterministically', () => {
  assert.equal(getProgramKey('BBA FIA', '3'), 'BBA FIA::3::dec-2026');
  assert.equal(formatTime12h('09:30'), '9:30 AM');
  assert.equal(formatTime12h('14:30'), '2:30 PM');
  assert.equal(formatExamDate('2026-12-14').short, 'Mon, 14 Dec');
});
