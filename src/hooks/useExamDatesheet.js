import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { supabase, hasValidCredentials } from '../lib/supabaseClient';
import { trackTimetableEvent, trackException } from '../lib/analytics';
import {
  getProgramKey,
  getDefaultExams,
  buildEffectiveExams,
} from '../lib/examDatesheetUtils';

const STORAGE_PREFIX = 'sscbs_exam_datesheet_v1_';
export const EXAM_DATESHEET_EVENT = 'sscbs-exam-datesheet-updated';

export function getExamStorageKey(userId) {
  return `${STORAGE_PREFIX}${userId || 'guest'}`;
}

export function readLocalExamStore(userId) {
  if (typeof window === 'undefined') return { byProgram: {} };
  try {
    const raw =
      localStorage.getItem(getExamStorageKey(userId)) ||
      (userId ? localStorage.getItem(getExamStorageKey('guest')) : null);
    if (!raw) return { byProgram: {} };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.byProgram && typeof parsed.byProgram === 'object') {
      return parsed;
    }
  } catch (err) {
    console.warn('Error reading local exam datesheet store:', err);
  }
  return { byProgram: {} };
}

function writeLocalExamStore(userId, store) {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(store);
    localStorage.setItem(getExamStorageKey(userId), serialized);
    window.dispatchEvent(new CustomEvent(EXAM_DATESHEET_EVENT, { detail: { store } }));
  } catch (err) {
    console.warn('Error writing local exam datesheet store:', err);
  }
}

function mergeExamStores(localStore, cloudStore) {
  const mergedByProgram = { ...(localStore?.byProgram || {}) };
  const cloudPrograms = cloudStore?.byProgram || {};
  let localChanged = false;
  let cloudNeedsUpdate = false;

  for (const [k, cloudEntry] of Object.entries(cloudPrograms)) {
    if (!cloudEntry || typeof cloudEntry !== 'object') continue;
    const localEntry = mergedByProgram[k];
    const cloudTs = Date.parse(cloudEntry.updatedAt || '') || 0;
    const localTs = Date.parse(localEntry?.updatedAt || '') || 0;
    if (!localEntry || cloudTs > localTs) {
      mergedByProgram[k] = cloudEntry;
      localChanged = true;
    } else if (localTs > cloudTs) {
      cloudNeedsUpdate = true;
    }
  }

  for (const k of Object.keys(mergedByProgram)) {
    if (!cloudPrograms[k]) {
      cloudNeedsUpdate = true;
    }
  }

  return {
    mergedStore: { byProgram: mergedByProgram },
    localChanged,
    cloudNeedsUpdate,
  };
}

export function useExamDatesheet(course, semester) {
  const { user } = useAuth();
  const userId = user?.id || null;
  const programKey = getProgramKey(course, semester);

  const [store, setStore] = useState(() => readLocalExamStore(userId));
  const [isSyncing, setIsSyncing] = useState(false);

  // Reload local store when authenticated user changes or when another instance updates storage
  useEffect(() => {
    setStore(readLocalExamStore(userId));

    const handleLocalUpdate = (e) => {
      if (e?.detail?.store) {
        setStore(e.detail.store);
      } else {
        setStore(readLocalExamStore(userId));
      }
    };
    window.addEventListener(EXAM_DATESHEET_EVENT, handleLocalUpdate);
    return () => window.removeEventListener(EXAM_DATESHEET_EVENT, handleLocalUpdate);
  }, [userId]);

  const syncToCloud = useCallback(async (nextStore) => {
    if (!userId || !hasValidCredentials) return { savedCloud: false };
    try {
      const { data: progressData, error: selectError } = await supabase
        .from('user_progress')
        .select('settings')
        .eq('user_id', userId)
        .maybeSingle();

      if (selectError) throw selectError;

      const existingSettings = progressData?.settings || {};
      const newSettings = {
        ...existingSettings,
        exam_datesheet_v1: nextStore,
        email: user?.email || existingSettings.email,
      };

      const { error: saveError } = await supabase
        .from('user_progress')
        .upsert(
          { user_id: userId, settings: newSettings },
          { onConflict: 'user_id' }
        );

      if (saveError) throw saveError;
      return { savedCloud: true };
    } catch (err) {
      console.warn('Exam datesheet cloud sync warning:', err);
      trackException(err, { context: 'useExamDatesheet:syncToCloud' });
      return { savedCloud: false, error: err?.message || 'Cloud sync failed' };
    }
  }, [userId, user?.email]);

  // Hydrate & reconcile with Supabase user_progress.settings.exam_datesheet_v1 once on login
  useEffect(() => {
    if (!userId || !hasValidCredentials) return;
    let cancelled = false;

    const hydrateFromCloud = async () => {
      try {
        const { data, error } = await supabase
          .from('user_progress')
          .select('settings')
          .eq('user_id', userId)
          .maybeSingle();

        if (cancelled || error) return;

        const cloudStore = data?.settings?.exam_datesheet_v1;
        const localNow = readLocalExamStore(userId);
        const { mergedStore, localChanged, cloudNeedsUpdate } = mergeExamStores(localNow, cloudStore);

        if (localChanged) {
          setStore(mergedStore);
          writeLocalExamStore(userId, mergedStore);
        }
        if (cloudNeedsUpdate && Object.keys(mergedStore.byProgram).length > 0) {
          await syncToCloud(mergedStore);
        }
      } catch (err) {
        console.warn('Exam datesheet cloud hydrate warning:', err);
      }
    };

    hydrateFromCloud();
    return () => {
      cancelled = true;
    };
  }, [userId, syncToCloud]);

  const customization = useMemo(() => {
    if (!programKey) return { removedIds: [], addedExams: [] };
    const entry = store?.byProgram?.[programKey];
    return {
      removedIds: Array.isArray(entry?.removedIds) ? entry.removedIds : [],
      addedExams: Array.isArray(entry?.addedExams) ? entry.addedExams : [],
      updatedAt: entry?.updatedAt || null,
    };
  }, [store, programKey]);

  const defaultExams = useMemo(() => getDefaultExams(course, semester), [course, semester]);

  const exams = useMemo(
    () => buildEffectiveExams(course, semester, customization),
    [course, semester, customization]
  );

  const isCustomized = customization.removedIds.length > 0 || customization.addedExams.length > 0;

  const saveCustomization = useCallback(
    async ({ removedIds = [], addedExams = [] }, targetCourse = course, targetSemester = semester) => {
      const key = getProgramKey(targetCourse, targetSemester);
      if (!key) return { ok: false, error: 'Course and semester are required' };

      setIsSyncing(true);
      const latest = readLocalExamStore(userId);
      const nextStore = {
        byProgram: {
          ...(latest.byProgram || {}),
          [key]: {
            removedIds: [...new Set(removedIds)],
            addedExams: [...addedExams],
            updatedAt: new Date().toISOString(),
          },
        },
      };

      setStore(nextStore);
      writeLocalExamStore(userId, nextStore);

      trackTimetableEvent('exam_datesheet_saved', {
        course: targetCourse,
        semester: targetSemester,
        removed_count: removedIds.length,
        added_count: addedExams.length,
      });

      const cloudRes = await syncToCloud(nextStore);
      setIsSyncing(false);
      return { ok: true, ...cloudRes };
    },
    [course, semester, userId, syncToCloud]
  );

  const resetCustomization = useCallback(
    async (targetCourse = course, targetSemester = semester) => {
      trackTimetableEvent('exam_datesheet_reset', {
        course: targetCourse,
        semester: targetSemester,
      });
      return saveCustomization({ removedIds: [], addedExams: [] }, targetCourse, targetSemester);
    },
    [course, semester, saveCustomization]
  );

  return {
    exams,
    defaultExams,
    customization,
    isCustomized,
    isSyncing,
    programKey,
    saveCustomization,
    resetCustomization,
  };
}
