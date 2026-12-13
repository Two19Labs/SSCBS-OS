import React, { useState, useEffect, useMemo } from 'react';
import {
  buildEffectiveExams,
  getDefaultExams,
  formatExamDate,
  formatTime12h,
  minutesToTime24,
  parseTimeToMinutes,
  resolveExamStatus,
} from '../lib/examDatesheetUtils';
import './ExamDatesheetModal.css';

const SHIFT_PRESETS = [
  { id: 'morning', label: 'Morning · 9:30 AM', startTime: '09:30' },
  { id: 'afternoon', label: 'Afternoon · 2:30 PM', startTime: '14:30' },
  { id: 'custom', label: 'Custom time', startTime: '' },
];

const DURATION_PRESETS = [
  { minutes: 180, label: '3 hrs' },
  { minutes: 120, label: '2 hrs' },
  { minutes: 60, label: '1 hr' },
  { minutes: 105, label: '1h 45m' },
];

function getDefaultDurationForType(paperType) {
  if (paperType === 'VAC') return 60;
  if (paperType === 'AEC') return 120;
  return 180;
}

const PAPER_TYPES = ['DSC', 'DSE', 'GE', 'VAC', 'AEC', 'ER', 'CUSTOM'];

export default function ExamDatesheetModal({
  isOpen,
  onClose,
  course,
  semester,
  customization,
  todayStr,
  currentMinutes,
  onSave,
  onReset,
  onOpenProfile,
  isSyncing = false,
}) {
  const [draftRemovedIds, setDraftRemovedIds] = useState([]);
  const [draftAddedExams, setDraftAddedExams] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);

  // Add exam form fields
  const [newSubject, setNewSubject] = useState('');
  const [newDate, setNewDate] = useState('2026-12-16');
  const [shiftPreset, setShiftPreset] = useState('morning');
  const [customTime, setCustomTime] = useState('09:30');
  const [durationMinutes, setDurationMinutes] = useState(180);
  const [newType, setNewType] = useState('CUSTOM');
  const [newUpc, setNewUpc] = useState('');
  const [formError, setFormError] = useState('');
  const [saveFeedback, setSaveFeedback] = useState('');

  // Reset draft whenever modal opens or saved customization updates on open
  useEffect(() => {
    if (!isOpen) return;
    setDraftRemovedIds(Array.isArray(customization?.removedIds) ? [...customization.removedIds] : []);
    setDraftAddedExams(Array.isArray(customization?.addedExams) ? [...customization.addedExams] : []);
    setShowAddForm(false);
    setNewSubject('');
    setNewDate(todayStr && todayStr >= '2026-12-01' && todayStr <= '2026-12-31' ? todayStr : '2026-12-16');
    setShiftPreset('morning');
    setCustomTime('09:30');
    setDurationMinutes(180);
    setNewType('CUSTOM');
    setNewUpc('');
    setFormError('');
    setSaveFeedback('');
  }, [isOpen, customization, todayStr]);

  const defaults = useMemo(() => getDefaultExams(course, semester), [course, semester]);

  const draftCustomization = useMemo(
    () => ({ removedIds: draftRemovedIds, addedExams: draftAddedExams }),
    [draftRemovedIds, draftAddedExams]
  );

  const effectiveExams = useMemo(
    () => buildEffectiveExams(course, semester, draftCustomization),
    [course, semester, draftCustomization]
  );

  const statusInfo = useMemo(
    () => resolveExamStatus(effectiveExams, todayStr, currentMinutes),
    [effectiveExams, todayStr, currentMinutes]
  );

  const removedDefaultExams = useMemo(() => {
    const removedSet = new Set(draftRemovedIds);
    return defaults.filter((d) => removedSet.has(d.id));
  }, [defaults, draftRemovedIds]);

  const isDirty = useMemo(() => {
    const savedRem = JSON.stringify([...(customization?.removedIds || [])].sort());
    const draftRem = JSON.stringify([...draftRemovedIds].sort());
    const savedAdd = JSON.stringify(customization?.addedExams || []);
    const draftAdd = JSON.stringify(draftAddedExams);
    return savedRem !== draftRem || savedAdd !== draftAdd;
  }, [customization, draftRemovedIds, draftAddedExams]);

  const hasDraftOrSavedEdits = draftRemovedIds.length > 0 || draftAddedExams.length > 0;

  const resolvedFormWindow = useMemo(() => {
    const startTime =
      shiftPreset === 'afternoon'
        ? '14:30'
        : shiftPreset === 'custom'
          ? (/^\d{2}:\d{2}$/.test(customTime) ? customTime : '09:30')
          : '09:30';
    const endTime = minutesToTime24(parseTimeToMinutes(startTime) + durationMinutes);
    return {
      startTime,
      endTime,
      label: `${formatTime12h(startTime)} – ${formatTime12h(endTime)}`,
    };
  }, [shiftPreset, customTime, durationMinutes]);

  // Escape key handling
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleRemoveExam = (exam) => {
    if (exam.isCustom) {
      setDraftAddedExams((prev) => prev.filter((item) => item.id !== exam.id));
    } else {
      setDraftRemovedIds((prev) => (prev.includes(exam.id) ? prev : [...prev, exam.id]));
    }
    setSaveFeedback('');
  };

  const handleRestoreDefault = (defaultId) => {
    setDraftRemovedIds((prev) => prev.filter((id) => id !== defaultId));
    setSaveFeedback('');
  };

  const handleAddExam = (e) => {
    e.preventDefault();
    const cleanSubject = newSubject.trim();
    if (!cleanSubject) {
      setFormError('Please enter a subject name.');
      return;
    }
    if (!newDate || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
      setFormError('Please select a valid exam date.');
      return;
    }

    if (shiftPreset === 'custom' && !/^\d{2}:\d{2}$/.test(customTime)) {
      setFormError('Please choose a valid start time.');
      return;
    }

    const customEntry = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      subject: cleanSubject,
      date: newDate,
      startTime: resolvedFormWindow.startTime,
      endTime: resolvedFormWindow.endTime,
      paperType: newType,
      upc: newUpc.trim(),
      isCustom: true,
    };

    setDraftAddedExams((prev) => [...prev, customEntry]);
    setNewSubject('');
    setNewUpc('');
    setFormError('');
    setShowAddForm(false);
    setSaveFeedback('');
  };

  const handleCommitSave = async () => {
    const res = await onSave({ removedIds: draftRemovedIds, addedExams: draftAddedExams });
    if (res?.ok) {
      onClose();
    } else {
      setSaveFeedback(res?.error || 'Could not save changes.');
    }
  };

  const handleResetAll = async () => {
    setDraftRemovedIds([]);
    setDraftAddedExams([]);
    if (onReset) {
      await onReset();
    }
    setSaveFeedback('Restored default datesheet.');
  };

  const hasCourseSem = Boolean(course && semester);

  return (
    <div className="weekly-modal-overlay" onClick={onClose}>
      <div className="weekly-modal-card exam-modal-card" onClick={(e) => e.stopPropagation()}>
        <header className="weekly-modal-header">
          <div className="header-meta-group">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h3>My Exam Datesheet</h3>
              {hasDraftOrSavedEdits && (
                <span className="exam-header-edited-pill">CUSTOMIZED</span>
              )}
            </div>
            <p>
              {hasCourseSem
                ? `${course} · Sem ${semester} · Dec 2026 Theory`
                : 'Profile course & semester required'}
            </p>
          </div>
          <div className="weekly-modal-right-actions">
            {hasCourseSem && (
              <button
                type="button"
                className="exam-header-add-btn"
                onClick={() => setShowAddForm((v) => !v)}
              >
                {showAddForm ? 'Close Form' : '+ Add Exam'}
              </button>
            )}
            <button type="button" className="close-btn" onClick={onClose} title="Close">×</button>
          </div>
        </header>

        <div className="weekly-modal-body exam-modal-body">
          {!hasCourseSem ? (
            <div className="exam-empty-profile-box">
              <h4>Set your Course &amp; Semester first</h4>
              <p>
                We need your Course (BMS, BBA FIA, or B.Sc. Hons CS) and Semester (1, 3, 5, or 7) to load your default December 2026 datesheet.
              </p>
              {onOpenProfile && (
                <button
                  type="button"
                  className="btn-ink"
                  onClick={() => {
                    onClose();
                    onOpenProfile();
                  }}
                >
                  Open Profile Settings
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Stats & Guidance Strip */}
              <div className="exam-summary-strip">
                <div className="exam-summary-counts">
                  <span className="exam-count-pill strong">
                    {statusInfo.remainingCount} Upcoming
                  </span>
                  <span className="exam-count-pill">
                    {statusInfo.completedCount} Completed
                  </span>
                  <span className="exam-count-pill">
                    {statusInfo.totalCount} Total
                  </span>
                </div>
                {statusInfo.overlapCount > 0 ? (
                  <div className="exam-overlap-hint">
                    Remove extra electives on shared time slots so your Home card shows only your paper.
                  </div>
                ) : (
                  <div className="exam-clean-hint">
                    Datesheet trimmed! Remove or add any exam anytime and click Save.
                  </div>
                )}
              </div>

              {/* Add Exam Collapsible Form */}
              {showAddForm && (
                <form className="exam-add-form" onSubmit={handleAddExam}>
                  <div className="exam-add-form-title">Add an exam to your datesheet</div>
                  <div className="exam-add-grid">
                    <div className="exam-field exam-field-wide">
                      <label htmlFor="examAddSubject">Subject Name *</label>
                      <input
                        id="examAddSubject"
                        type="text"
                        value={newSubject}
                        onChange={(e) => {
                          setNewSubject(e.target.value);
                          if (formError) setFormError('');
                        }}
                        placeholder="e.g., International Trade and Documentation or Back Paper"
                        maxLength={120}
                      />
                    </div>
                    <div className="exam-field">
                      <label htmlFor="examAddDate">Date *</label>
                      <input
                        id="examAddDate"
                        type="date"
                        value={newDate}
                        onChange={(e) => {
                          setNewDate(e.target.value);
                          if (formError) setFormError('');
                        }}
                      />
                    </div>
                    <div className="exam-field">
                      <label htmlFor="examAddType">Paper Type</label>
                      <select
                        id="examAddType"
                        value={newType}
                        onChange={(e) => {
                          const nextType = e.target.value;
                          setNewType(nextType);
                          setDurationMinutes(getDefaultDurationForType(nextType));
                        }}
                      >
                        {PAPER_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <div className="exam-field exam-field-wide">
                      <label>Shift / Start Time *</label>
                      <div className="exam-shift-pills">
                        {SHIFT_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            className={`exam-shift-chip ${shiftPreset === preset.id ? 'active' : ''}`}
                            onClick={() => setShiftPreset(preset.id)}
                          >
                            {preset.label}
                          </button>
                        ))}
                        {shiftPreset === 'custom' && (
                          <input
                            type="time"
                            aria-label="Custom start time"
                            className="exam-custom-time-input"
                            value={customTime}
                            onChange={(e) => setCustomTime(e.target.value)}
                          />
                        )}
                      </div>
                    </div>
                    <div className="exam-field exam-field-wide">
                      <label>
                        Duration
                        <span className="exam-duration-preview">({resolvedFormWindow.label})</span>
                      </label>
                      <div className="exam-shift-pills">
                        {DURATION_PRESETS.map((dur) => (
                          <button
                            key={dur.minutes}
                            type="button"
                            className={`exam-shift-chip ${durationMinutes === dur.minutes ? 'active' : ''}`}
                            onClick={() => setDurationMinutes(dur.minutes)}
                          >
                            {dur.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="exam-field exam-field-wide">
                      <label htmlFor="examAddUpc">UPC Code (optional)</label>
                      <input
                        id="examAddUpc"
                        type="text"
                        value={newUpc}
                        onChange={(e) => setNewUpc(e.target.value)}
                        placeholder="e.g., 2923062010"
                        maxLength={24}
                      />
                    </div>
                  </div>
                  {formError && <div className="exam-form-error">{formError}</div>}
                  <div className="exam-add-form-actions">
                    <button
                      type="button"
                      className="home-tt-btn-xs"
                      onClick={() => {
                        setShowAddForm(false);
                        setFormError('');
                      }}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="home-tt-btn primary">
                      Add to Datesheet
                    </button>
                  </div>
                </form>
              )}

              {/* Chronological Exam List */}
              {effectiveExams.length === 0 ? (
                <div className="exam-empty-list-box">
                  <p>No exams in your list right now.</p>
                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button type="button" className="home-tt-btn primary" onClick={() => setShowAddForm(true)}>
                      + Add an Exam
                    </button>
                    {defaults.length > 0 && (
                      <button type="button" className="home-tt-btn" onClick={handleResetAll}>
                        Restore Default List
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="exam-list-stack">
                  {effectiveExams.map((exam) => {
                    const fmt = formatExamDate(exam.date);
                    const slotKey = `${exam.date}|${exam.startTime}`;
                    const isLive = statusInfo.liveSlot?.key === slotKey;
                    const isNext = statusInfo.nextSlot?.key === slotKey;
                    const isDone =
                      exam.date < todayStr ||
                      (exam.date === todayStr && currentMinutes >= parseTimeToMinutes(exam.endTime));
                    const isSameSlotMulti = statusInfo.slotOverlapKeys.has(slotKey);

                    return (
                      <div
                        key={exam.id}
                        className={`exam-row-card ${isLive ? 'is-live' : ''} ${isNext && !isLive ? 'is-next' : ''} ${isDone ? 'is-done' : ''}`}
                      >
                        <div className="exam-row-datetime">
                          <div className="exam-row-date">{fmt.short}</div>
                          <div className="exam-row-time">
                            {exam.timeRangeLabel || `${formatTime12h(exam.startTime)} – ${formatTime12h(exam.endTime)}`}
                          </div>
                        </div>

                        <div className="exam-row-main">
                          <div className="exam-row-badges">
                            {isLive && <span className="exam-status-badge live">LIVE NOW</span>}
                            {!isLive && isNext && (
                              <span className="exam-status-badge next">
                                {exam.date === todayStr ? 'TODAY' : 'NEXT UP'}
                              </span>
                            )}
                            {isDone && <span className="exam-status-badge done">DONE</span>}
                            <span className="exam-type-badge">{exam.paperType}</span>
                            {exam.durationLabel && (
                              <span className="exam-duration-badge">{exam.durationLabel}</span>
                            )}
                            {exam.isCustom && <span className="exam-type-badge custom">CUSTOM</span>}
                            {exam.upc && <span className="exam-upc-tag">{exam.upc}</span>}
                            {isSameSlotMulti && !isDone && (
                              <span className="exam-slot-warning" title="Multiple options in this time slot — delete what you didn't opt for">
                                Shared slot
                              </span>
                            )}
                          </div>
                          <div className="exam-row-subject">{exam.subject}</div>
                          {exam.note && <div className="exam-row-note">{exam.note}</div>}
                        </div>

                        <button
                          type="button"
                          className="exam-row-delete-btn"
                          onClick={() => handleRemoveExam(exam)}
                          title={`Remove ${exam.subject}`}
                          aria-label={`Remove ${exam.subject}`}
                        >
                          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 6 5 6 21 6" />
                            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                            <path d="M10 11v6" />
                            <path d="M14 11v6" />
                            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                          </svg>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Quick Restore Strip for Deleted Defaults */}
              {removedDefaultExams.length > 0 && (
                <div className="exam-restore-tray">
                  <span className="exam-restore-label">Removed defaults (click to restore):</span>
                  <div className="exam-restore-chips">
                    {removedDefaultExams.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        className="exam-restore-chip"
                        onClick={() => handleRestoreDefault(ex.id)}
                      >
                        + {ex.subject} ({formatExamDate(ex.date).compact})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="weekly-modal-footer exam-modal-footer">
          <div className="exam-footer-left">
            {hasCourseSem && hasDraftOrSavedEdits ? (
              <button
                type="button"
                className="home-tt-btn-xs"
                onClick={handleResetAll}
                disabled={isSyncing}
              >
                Reset to Default
              </button>
            ) : (
              <span className="break-info-note">
                SEC, Fit India &amp; Sem 7 Project/Dissertation have no written theory exam.
              </span>
            )}
          </div>
          <div className="exam-footer-right">
            {saveFeedback && <span className="exam-save-feedback">{saveFeedback}</span>}
            {isDirty && <span className="exam-dirty-dot">Unsaved edits</span>}
            <button type="button" className="home-tt-btn" onClick={onClose}>
              {isDirty ? 'Cancel' : 'Close'}
            </button>
            {hasCourseSem && (
              <button
                type="button"
                className="btn-close-modal exam-save-primary-btn"
                onClick={handleCommitSave}
                disabled={isSyncing}
              >
                {isSyncing ? 'Saving...' : isDirty ? 'Save Changes' : 'Done'}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
