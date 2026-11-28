import { supabase, hasValidCredentials } from './supabaseClient';
import posthog from 'posthog-js';
import { isAdminEmail } from './admin';

const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';

let isPostHogInitialized = false;

export function initPostHog() {
  if (typeof window === 'undefined' || isPostHogInitialized) return posthog;
  if (POSTHOG_KEY && POSTHOG_KEY !== 'phc_your_posthog_project_api_key' && POSTHOG_KEY.trim() !== '') {
    try {
      posthog.init(POSTHOG_KEY.trim(), {
        api_host: POSTHOG_HOST.trim(),
        autocapture: true,
        capture_pageview: false, // Programmatic SPA hash route tracking
        capture_pageleave: true, // Accurately measures dwell time, engagement, and fixes 75% bounce rate
        person_profiles: 'identified_only', // Accurate person profiles for students without wasting free tier quota
        disable_session_recording: false,
        session_recording: {
          maskAllInputs: false,
          maskInputOptions: {
            password: true,
          },
        },
        persistence: 'localStorage+cookie',
        cross_subdomain_cookie: false,
        sanitize_properties: (props) => {
          if (props && typeof props === 'object') {
            delete props.password;
            delete props.confirmPassword;
            delete props.accessToken;
          }
          return props;
        },
      });
      isPostHogInitialized = true;
    } catch (e) {
      console.warn('PostHog init notice:', e);
    }
  }
  return posthog;
}

export function identifyPostHogUser(user) {
  if (!user || !user.id || typeof window === 'undefined') return;
  try {
    initPostHog();
    const email = user.email || '';
    const isCbs = email.toLowerCase().endsWith('@sscbs.du.ac.in');
    const isAdmin = isAdminEmail(email);
    const fullName = user.user_metadata?.full_name || email.split('@')[0] || 'Student';
    const course = user.user_metadata?.course || 'Unset';
    const semester = user.user_metadata?.semester ? String(user.user_metadata.semester) : 'Unset';
    const section = user.user_metadata?.section || 'Unset';

    const personProps = {
      email,
      name: fullName,
      course,
      semester,
      section,
      is_cbs_email: isCbs,
      is_admin: isAdmin,
      user_role: isAdmin ? 'admin' : (isCbs ? 'cbs_student' : 'guest_student'),
      last_active: new Date().toISOString(),
    };

    posthog.identify(user.id, personProps);

    // Register super properties so subsequent events include key student attributes
    posthog.register({
      student_course: course,
      student_semester: semester,
      student_section: section,
      is_cbs_email: isCbs,
      user_role: isAdmin ? 'admin' : (isCbs ? 'cbs_student' : 'guest_student'),
    });
  } catch (e) {
    // Non-blocking
  }
}

let currentTrackedPage = null;

if (typeof window !== 'undefined' && !window.__sscbs_pageleave_bound) {
  window.__sscbs_pageleave_bound = true;
  const emitFinalPageleave = () => {
    if (currentTrackedPage) {
      try {
        const dwellSeconds = Math.max(1, Math.round((Date.now() - currentTrackedPage.startTime) / 1000));
        posthog.capture('$pageleave', {
          $current_url: currentTrackedPage.fullUrl,
          $pathname: currentTrackedPage.routePath,
          $title: `SSCBS OS — ${FEATURE_NAMES[currentTrackedPage.viewId] || currentTrackedPage.viewId}`,
          feature_id: currentTrackedPage.viewId,
          $prev_pageview_duration: dwellSeconds,
          $prev_pageview_pathname: currentTrackedPage.routePath,
          dwell_time_seconds: dwellSeconds,
          transport: 'sendBeacon',
        });
      } catch (e) {}
    }
  };
  window.addEventListener('beforeunload', emitFinalPageleave);
  window.addEventListener('pagehide', emitFinalPageleave);
}

export function resetPostHogUser() {
  if (typeof window === 'undefined') return;
  try {
    initPostHog();
    posthog.reset();
    currentTrackedPage = null;
  } catch (e) {
    // Non-blocking
  }
}

/**
 * Core safe event dispatcher for PostHog
 */
export function trackPostHogEvent(eventName, properties = {}) {
  if (typeof window === 'undefined') return;
  try {
    initPostHog();
    const isMobile = window.innerWidth <= 768;
    const currentHash = window.location.hash.replace(/^#\/?/, '').trim() || 'home';
    const payload = {
      $current_url: window.location.href,
      current_view: currentHash,
      platform: isMobile ? 'mobile' : 'desktop',
      timestamp: new Date().toISOString(),
      ...properties,
    };
    posthog.capture(eventName, payload);
  } catch (err) {
    console.debug('PostHog event capture notice:', err);
  }
}

/**
 * Dedicated PageView tracker for SPA routes with paired $pageleave for accurate dwell time & bounce rates
 */
export function trackPostHogPageView(viewId = 'home', properties = {}) {
  if (typeof window === 'undefined') return;
  try {
    initPostHog();
    const normalizedView = viewId || 'home';
    const routePath = normalizedView === 'home' ? '/' : `/${normalizedView}`;
    const fullUrl = window.location.origin + (normalizedView === 'home' ? '/' : `/#${normalizedView}`);
    const viewTitle = FEATURE_NAMES[normalizedView] || normalizedView;
    const isMobile = window.innerWidth <= 768;

    // 1. If transitioning from an existing active view, emit paired $pageleave to record dwell time
    if (currentTrackedPage && currentTrackedPage.viewId !== normalizedView) {
      try {
        const dwellSeconds = Math.max(1, Math.round((Date.now() - currentTrackedPage.startTime) / 1000));
        posthog.capture('$pageleave', {
          $current_url: currentTrackedPage.fullUrl,
          $pathname: currentTrackedPage.routePath,
          $title: `SSCBS OS — ${FEATURE_NAMES[currentTrackedPage.viewId] || currentTrackedPage.viewId}`,
          feature_id: currentTrackedPage.viewId,
          $prev_pageview_duration: dwellSeconds,
          $prev_pageview_pathname: currentTrackedPage.routePath,
          dwell_time_seconds: dwellSeconds,
        });
      } catch (e) {
        // Non-blocking
      }
    }

    currentTrackedPage = {
      viewId: normalizedView,
      fullUrl,
      routePath,
      startTime: Date.now(),
    };

    // Update browser tab title dynamically
    try {
      document.title = `SSCBS OS — ${viewTitle}`;
    } catch (e) {}

    const payload = {
      $current_url: fullUrl,
      $pathname: routePath,
      $title: `SSCBS OS — ${viewTitle}`,
      feature_id: normalizedView,
      feature_name: viewTitle,
      path: routePath,
      platform: isMobile ? 'mobile' : 'desktop',
      ...properties,
    };

    // 2. Standard $pageview for PostHog Web Analytics
    posthog.capture('$pageview', payload);

    // 3. feature_view event for funnel and conversion tracking
    posthog.capture('feature_view', payload);
  } catch (e) {
    // Non-blocking
  }
}

// ─────────────────────────────────────────────────────────────
// Granular Domain-Specific Trackers
// ─────────────────────────────────────────────────────────────

export const trackAuthEvent = (action, meta = {}) => {
  trackPostHogEvent(`auth_${action}`, meta);
};

export const trackNavigationEvent = (source, targetView, meta = {}) => {
  trackPostHogEvent('navigation_clicked', {
    source,
    target_view: targetView,
    target_name: FEATURE_NAMES[targetView] || targetView,
    ...meta,
  });
};

export const trackTimetableEvent = (action, meta = {}) => {
  trackPostHogEvent(`timetable_${action}`, meta);
};

export const trackProfessorEvent = (action, meta = {}) => {
  trackPostHogEvent(`professor_${action}`, meta);
};

export const trackEmptyRoomEvent = (action, meta = {}) => {
  trackPostHogEvent(`empty_room_${action}`, meta);
};

export const trackCaseCompsEvent = (action, meta = {}) => {
  trackPostHogEvent(`case_comp_${action}`, meta);
};

export const trackTeamFinderEvent = (action, meta = {}) => {
  trackPostHogEvent(`team_finder_${action}`, meta);
};

export const trackWaiverEvent = (action, meta = {}) => {
  trackPostHogEvent(`waiver_${action}`, meta);
};

export const trackGpaEvent = (action, meta = {}) => {
  trackPostHogEvent(`gpa_${action}`, meta);
};

export const trackSocietyEvent = (action, meta = {}) => {
  trackPostHogEvent(`society_${action}`, meta);
};

export const trackFacultyEvent = (action, meta = {}) => {
  trackPostHogEvent(`faculty_${action}`, meta);
};

export const trackNoticeEvent = (action, meta = {}) => {
  trackPostHogEvent(`notice_${action}`, meta);
};

export const trackPwaEvent = (action, meta = {}) => {
  trackPostHogEvent(`pwa_${action}`, meta);
};

export const trackAdminEvent = (action, meta = {}) => {
  trackPostHogEvent(`admin_${action}`, meta);
};

export const trackException = (error, context = {}) => {
  if (typeof window === 'undefined') return;
  try {
    initPostHog();
    const errorMsg = error?.message || String(error);
    const errorStack = error?.stack || '';
    if (typeof posthog.captureException === 'function') {
      posthog.captureException(error, { extra: context });
    } else {
      posthog.capture('$exception', {
        $exception_message: errorMsg,
        $exception_type: error?.name || 'Error',
        $exception_stack_trace_raw: errorStack,
        ...context,
      });
    }
  } catch (e) {}
};



export const FEATURE_NAMES = {
  home: 'Home Dashboard',
  'society-tracker': 'Societies Database',
  'case-comps': 'Case Competitions Alerts',
  timetable: 'Timetable',
  'find-prof': 'Find My Professor',
  'team-finder': 'Team Finder & Compete Hub',
  'empty-room': 'Classroom Radar',
  waiver: 'Attendance Tool',
  gpa: 'GPA Calculator',
  buzz: 'Campus Buzz',
  profile: 'Profile Page',
  admin: 'Admin Console',
  'faculty-db': 'Faculty Directory',
  contact: 'Contact Us',
  tools: 'Tools Hub',
  pyqs: 'PYQs & Resources'
};

const LOCAL_ANALYTICS_KEY = 'sscbs_analytics_daily_v5';

function getLocalAnalyticsMap() {
  try {
    const raw = localStorage.getItem(LOCAL_ANALYTICS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveLocalAnalyticsMap(map) {
  try {
    localStorage.setItem(LOCAL_ANALYTICS_KEY, JSON.stringify(map));
  } catch (e) {
    // ignore local storage errors
  }
}

let lastTouchTimeMap = new Map();

export async function touchUserActivity(user) {
  if (!user || !user.id) return;
  identifyPostHogUser(user);

  if (!hasValidCredentials) return;

  const now = Date.now();

  const lastTouch = lastTouchTimeMap.get(user.id) || 0;
  // Throttle to at most once per 5 minutes (300,000 ms) per user session
  if (now - lastTouch < 300000) return;
  lastTouchTimeMap.set(user.id, now);

  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('user_progress')
      .update({ updated_at: nowIso })
      .eq('user_id', user.id)
      .select('id');

    if (!error && (!data || data.length === 0)) {
      // Row didn't exist yet, insert profile
      const profileData = {
        email: user.email,
        full_name: user.user_metadata?.full_name || user.email.split('@')[0] || 'Student',
        course: user.user_metadata?.course || 'Unset',
        semester: user.user_metadata?.semester ? String(user.user_metadata.semester) : 'Unset',
        section: user.user_metadata?.section || 'Unset'
      };
      await supabase
        .from('user_progress')
        .insert([{
          user_id: user.id,
          settings: profileData,
          updated_at: nowIso,
          created_at: nowIso
        }]);
    }
  } catch (e) {
    // Non-blocking
  }
}

let lastLoggedFeature = null;
let lastLoggedTime = 0;

export async function logFeatureView(featureId, user) {
  if (user && user.id) {
    touchUserActivity(user);
  }
  if (!featureId) return;

  const now = Date.now();
  // Debounce consecutive duplicate triggers for the exact same active screen
  // (e.g. React StrictMode mount or state re-renders) while immediately allowing route changes
  if (lastLoggedFeature === featureId && (now - lastLoggedTime) < 2500) {
    return;
  }
  lastLoggedFeature = featureId;
  lastLoggedTime = now;

  // 1. Record in client LocalStorage and Supabase (skipping admin from internal student totals)
  if (featureId !== 'admin' && FEATURE_NAMES[featureId]) {
    const nowDate = new Date();
    const dateStr = nowDate.toISOString().split('T')[0];
    const hourKey = `${dateStr}-${nowDate.getHours().toString().padStart(2, '0')}`;

    try {
      const localMap = getLocalAnalyticsMap();
      if (!localMap[dateStr]) {
        localMap[dateStr] = { visits: {}, hourly: {} };
      }
      if (!localMap[dateStr].visits) localMap[dateStr].visits = {};
      if (!localMap[dateStr].hourly) localMap[dateStr].hourly = {};
      if (!localMap[dateStr].hourly[hourKey]) localMap[dateStr].hourly[hourKey] = {};

      localMap[dateStr].visits[featureId] = (localMap[dateStr].visits[featureId] || 0) + 1;
      localMap[dateStr].visits.total = (localMap[dateStr].visits.total || 0) + 1;

      localMap[dateStr].hourly[hourKey][featureId] = (localMap[dateStr].hourly[hourKey][featureId] || 0) + 1;
      localMap[dateStr].hourly[hourKey].total = (localMap[dateStr].hourly[hourKey].total || 0) + 1;

      saveLocalAnalyticsMap(localMap);
    } catch (e) {
      // Non-blocking
    }

    if (hasValidCredentials) {
      try {
        supabase
          .from('analytics_events')
          .insert([{
            user_id: user?.id || null,
            feature_id: featureId,
            event_type: 'visit',
            created_at: new Date().toISOString()
          }])
          .then(() => {})
          .catch(() => {});
      } catch (e) {
        // Completely non-blocking
      }
    }
  }

  // 2. Send real-time pageview and custom event to PostHog Analytics
  try {
    if (user) {
      identifyPostHogUser(user);
    }
    trackPostHogPageView(featureId, {
      user_id: user?.id || null,
      is_authenticated: Boolean(user && user.id),
    });
  } catch (e) {
    // Non-blocking for PostHog analytics
  }
}

/**
 * Log a feature action - mapped to logFeatureView for visit-only tracking
 */
export async function logFeatureClick(featureId, user) {
  if (featureId === 'admin') return;
  return logFeatureView(featureId, user);
}

/**
 * 📈 Fetch REAL analytics data combining Supabase DB events, system_configs, and local logs.
 * Supports hourly breakdown for daysCount = 1 (Last 24 Hours) as well as daily breakdown for 7, 30, 90 days.
 */
export async function fetchAnalyticsData(daysCount = 7) {
  const emptyFeatureSet = () => ({ home: 0, 'society-tracker': 0, timetable: 0, 'find-prof': 0, 'team-finder': 0, waiver: 0, gpa: 0, buzz: 0, profile: 0, total: 0 });

  if (daysCount === 1) {
    // ----------------------------------------------------
    // HOURLY BREAKDOWN FOR LAST 24 HOURS (24 hourly slots)
    // ----------------------------------------------------
    const slots = [];
    const now = new Date();

    for (let i = 23; i >= 0; i--) {
      const slotDate = new Date(now.getTime() - i * 3600 * 1000);
      const dateStr = slotDate.toISOString().split('T')[0];
      const hourNum = slotDate.getHours();
      const hourKey = `${dateStr}-${hourNum.toString().padStart(2, '0')}`;
      const timeLabel = slotDate.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true });
      const fullLabel = `${slotDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${timeLabel}`;

      const dFloor = new Date(slotDate);
      dFloor.setMinutes(0, 0, 0);
      const startMs = dFloor.getTime();
      const endMs = startMs + 3600000;

      slots.push({
        key: hourKey,
        dateStr,
        hourNum,
        startMs,
        endMs,
        label: timeLabel,
        fullLabel
      });
    }

    const slotMapVisits = slots.map(() => emptyFeatureSet());
    const localCounts = slots.map(() => emptyFeatureSet());
    const configCounts = slots.map(() => emptyFeatureSet());
    const dbCounts = slots.map(() => emptyFeatureSet());

    // A. Load from LocalStorage
    const localMap = getLocalAnalyticsMap();
    slots.forEach((slot, idx) => {
      const day = localMap[slot.dateStr];
      if (day) {
        if (day.hourly && day.hourly[slot.key]) {
          const h = day.hourly[slot.key];
          Object.keys(localCounts[idx]).forEach(feat => {
            if (feat !== 'admin' && feat !== 'total') {
              localCounts[idx][feat] = Number(h[feat]) || 0;
            }
          });
        } else if (day.visits || typeof day === 'object') {
          // Fallback for daily summaries without hourly tags: allocate to current hour slot if match date
          const v = day.visits || day;
          const isLatestSlotForDay = (idx === slots.length - 1) || (idx < slots.length - 1 && slots[idx + 1].dateStr !== slot.dateStr);
          if (isLatestSlotForDay) {
            Object.keys(localCounts[idx]).forEach(feat => {
              if (feat !== 'admin' && feat !== 'total') {
                localCounts[idx][feat] = Number(v[feat]) || 0;
              }
            });
          }
        }
      }
    });

    // B. Load from Supabase system_configs & analytics_events
    if (hasValidCredentials) {
      try {
        const { data: configData } = await supabase
          .from('system_configs')
          .select('value')
          .eq('key', 'analytics_events_v2')
          .maybeSingle();

        if (configData?.value && typeof configData.value === 'object') {
          const eventsMap = configData.value;
          slots.forEach((slot, idx) => {
            const day = eventsMap[slot.dateStr];
            if (day) {
              if (day.hourly && day.hourly[slot.key]) {
                const h = day.hourly[slot.key];
                Object.keys(configCounts[idx]).forEach(feat => {
                  if (feat !== 'admin' && feat !== 'total') {
                    configCounts[idx][feat] = Number(h[feat]) || 0;
                  }
                });
              } else if (day.visits || typeof day === 'object') {
                const v = day.visits || day;
                const isLatestSlotForDay = (idx === slots.length - 1) || (idx < slots.length - 1 && slots[idx + 1].dateStr !== slot.dateStr);
                if (isLatestSlotForDay) {
                  Object.keys(configCounts[idx]).forEach(feat => {
                    if (feat !== 'admin' && feat !== 'total') {
                      configCounts[idx][feat] = Number(v[feat]) || 0;
                    }
                  });
                }
              }
            }
          });
        }

        // Query analytics_events: Try RPC aggregation first (saves >99% egress), fallback to capped limit query
        const startIso = new Date(slots[0].startMs).toISOString();
        let rpcSuccess = false;
        try {
          const { data: rpcSummary, error: rpcErr } = await supabase
            .rpc('get_analytics_summary', { start_date: startIso });
          if (!rpcErr && Array.isArray(rpcSummary)) {
            rpcSuccess = true;
            rpcSummary.forEach(row => {
              const dateStr = row.date_str;
              const feat = row.feature_id;
              const count = Number(row.visit_count) || 0;
              slots.forEach((s, targetSlotIdx) => {
                if (s.dateStr === dateStr && dbCounts[targetSlotIdx][feat] !== undefined) {
                  dbCounts[targetSlotIdx][feat] += count;
                }
              });
            });
          }
        } catch (e) {}

        if (!rpcSuccess) {
          const { data: dbEvents } = await supabase
            .from('analytics_events')
            .select('feature_id, created_at')
            .gte('created_at', startIso)
            .order('created_at', { ascending: false })
            .limit(2000);

          if (Array.isArray(dbEvents) && dbEvents.length > 0) {
            dbEvents.forEach(evt => {
              if (!evt.created_at || !evt.feature_id || evt.feature_id === 'admin') return;
              const evtMs = new Date(evt.created_at).getTime();
              const targetSlotIdx = slots.findIndex(s => evtMs >= s.startMs && evtMs < s.endMs);
              if (targetSlotIdx >= 0 && dbCounts[targetSlotIdx][evt.feature_id] !== undefined) {
                dbCounts[targetSlotIdx][evt.feature_id] += 1;
              }
            });
          }
        }
      } catch (e) {
        console.warn('Analytics fetch notice (hourly):', e);
      }
    }

    // Aggregate single accurate visit count per slot/feature using Math.max(db, local, config)
    slots.forEach((slot, idx) => {
      const slotVisits = slotMapVisits[idx];
      let slotTotal = 0;
      Object.keys(slotVisits).forEach(feat => {
        if (feat !== 'total') {
          const dbVal = dbCounts[idx][feat] || 0;
          const localVal = localCounts[idx][feat] || 0;
          const configVal = configCounts[idx][feat] || 0;
          const finalVal = Math.max(dbVal, localVal, configVal);
          slotVisits[feat] = finalVal;
          slotTotal += finalVal;
        }
      });
      slotVisits.total = slotTotal;
    });

    const totalsVisits = emptyFeatureSet();
    slots.forEach((slot, idx) => {
      const vSlot = slotMapVisits[idx];
      Object.keys(totalsVisits).forEach(feat => {
        if (feat !== 'total') {
          totalsVisits[feat] += vSlot[feat];
        }
      });
      totalsVisits.total += vSlot.total;
    });

    const buildSeries = () => ({
      home: slots.map((s, idx) => slotMapVisits[idx].home),
      'society-tracker': slots.map((s, idx) => slotMapVisits[idx]['society-tracker']),
      timetable: slots.map((s, idx) => slotMapVisits[idx].timetable),
      'find-prof': slots.map((s, idx) => slotMapVisits[idx]['find-prof']),
      'team-finder': slots.map((s, idx) => slotMapVisits[idx]['team-finder']),
      waiver: slots.map((s, idx) => slotMapVisits[idx].waiver),
      gpa: slots.map((s, idx) => slotMapVisits[idx].gpa),
      buzz: slots.map((s, idx) => slotMapVisits[idx].buzz),
      profile: slots.map((s, idx) => slotMapVisits[idx].profile)
    });

    const visits = {
      totals: { ...totalsVisits, grandTotal: totalsVisits.total },
      series: buildSeries()
    };

    const topKey = Object.keys(totalsVisits)
      .filter(k => k !== 'total' && k !== 'admin' && k !== 'home')
      .sort((a, b) => totalsVisits[b] - totalsVisits[a])[0] || 'timetable';

    return {
      dateLabels: slots.map(s => s.label),
      fullLabels: slots.map(s => s.fullLabel),
      visits,
      clicks: visits,
      combined: visits,
      series: visits.series,
      totals: visits.totals,
      topFeatureName: FEATURE_NAMES[topKey] || 'Timetable',
      topFeatureCount: totalsVisits[topKey] || 0
    };
  }

  // ----------------------------------------------------
  // DAILY BREAKDOWN FOR 7, 30, 90 DAYS
  // ----------------------------------------------------
  const dateList = [];
  const dateMapVisits = {};
  const localCounts = {};
  const configCounts = {};
  const dbCounts = {};
  const now = new Date();

  for (let i = daysCount - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().split('T')[0];
    const monthDay = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    dateList.push({ dateStr, label: monthDay });
    dateMapVisits[dateStr] = emptyFeatureSet();
    localCounts[dateStr] = emptyFeatureSet();
    configCounts[dateStr] = emptyFeatureSet();
    dbCounts[dateStr] = emptyFeatureSet();
  }

  // A. Load from LocalStorage
  const localMap = getLocalAnalyticsMap();
  dateList.forEach(({ dateStr }) => {
    if (localMap[dateStr]) {
      const day = localMap[dateStr];
      const v = day.visits || day;
      Object.keys(localCounts[dateStr]).forEach(feat => {
        if (feat !== 'admin' && feat !== 'total') {
          localCounts[dateStr][feat] = Number(v[feat]) || 0;
        }
      });
    }
  });

  // B. Load from Supabase system_configs & analytics_events
  if (hasValidCredentials) {
    try {
      const { data: configData } = await supabase
        .from('system_configs')
        .select('value')
        .eq('key', 'analytics_events_v2')
        .maybeSingle();

      if (configData?.value && typeof configData.value === 'object') {
        const eventsMap = configData.value;
        dateList.forEach(({ dateStr }) => {
          if (eventsMap[dateStr]) {
            const day = eventsMap[dateStr];
            const v = day.visits || day;
            Object.keys(configCounts[dateStr]).forEach(feat => {
              if (feat !== 'admin' && feat !== 'total') {
                configCounts[dateStr][feat] = Number(v[feat]) || 0;
              }
            });
          }
        });
      }

      // Query analytics_events table using RPC aggregation first, fallback to capped select query
      const startDateStr = dateList[0]?.dateStr;
      if (startDateStr) {
        const startIso = `${startDateStr}T00:00:00.000Z`;
        let rpcSuccess = false;
        try {
          const { data: rpcSummary, error: rpcErr } = await supabase
            .rpc('get_analytics_summary', { start_date: startIso });
          if (!rpcErr && Array.isArray(rpcSummary)) {
            rpcSuccess = true;
            rpcSummary.forEach(row => {
              const dateStr = row.date_str;
              const feat = row.feature_id;
              const count = Number(row.visit_count) || 0;
              if (dbCounts[dateStr] && feat && feat !== 'admin' && dbCounts[dateStr][feat] !== undefined) {
                dbCounts[dateStr][feat] += count;
              }
            });
          }
        } catch (e) {}

        if (!rpcSuccess) {
          const { data: dbEvents } = await supabase
            .from('analytics_events')
            .select('feature_id, created_at')
            .gte('created_at', startIso)
            .order('created_at', { ascending: false })
            .limit(2000);

          if (Array.isArray(dbEvents) && dbEvents.length > 0) {
            dbEvents.forEach(evt => {
              const evtDate = evt.created_at?.split('T')[0];
              const feat = evt.feature_id;
              if (evtDate && dbCounts[evtDate] && feat && feat !== 'admin' && dbCounts[evtDate][feat] !== undefined) {
                dbCounts[evtDate][feat] += 1;
              }
            });
          }
        }
      }
    } catch (e) {
      console.warn('Analytics fetch notice:', e);
    }
  }

  // Aggregate single accurate visit count using Math.max(db, local, config) per date/feature
  dateList.forEach(({ dateStr }) => {
    const dayVisits = dateMapVisits[dateStr];
    let dayTotal = 0;
    Object.keys(dayVisits).forEach(feat => {
      if (feat !== 'total') {
        const dbVal = dbCounts[dateStr]?.[feat] || 0;
        const localVal = localCounts[dateStr]?.[feat] || 0;
        const configVal = configCounts[dateStr]?.[feat] || 0;
        const finalVal = Math.max(dbVal, localVal, configVal);
        dayVisits[feat] = finalVal;
        dayTotal += finalVal;
      }
    });
    dayVisits.total = dayTotal;
  });

  const totalsVisits = emptyFeatureSet();
  dateList.forEach(({ dateStr }) => {
    const vDay = dateMapVisits[dateStr];
    Object.keys(totalsVisits).forEach(feat => {
      if (feat !== 'total') {
        totalsVisits[feat] += vDay[feat];
      }
    });
    totalsVisits.total += vDay.total;
  });

  const buildSeries = (dMap) => ({
    home: dateList.map(d => dMap[d.dateStr].home),
    'society-tracker': dateList.map(d => dMap[d.dateStr]['society-tracker']),
    timetable: dateList.map(d => dMap[d.dateStr].timetable),
    'find-prof': dateList.map(d => dMap[d.dateStr]['find-prof']),
    'team-finder': dateList.map(d => dMap[d.dateStr]['team-finder']),
    waiver: dateList.map(d => dMap[d.dateStr].waiver),
    gpa: dateList.map(d => dMap[d.dateStr].gpa),
    buzz: dateList.map(d => dMap[d.dateStr].buzz),
    profile: dateList.map(d => dMap[d.dateStr].profile)
  });

  const visits = {
    totals: { ...totalsVisits, grandTotal: totalsVisits.total },
    series: buildSeries(dateMapVisits)
  };

  const topKey = Object.keys(totalsVisits)
    .filter(k => k !== 'total' && k !== 'admin' && k !== 'home')
    .sort((a, b) => totalsVisits[b] - totalsVisits[a])[0] || 'timetable';

  return {
    dateLabels: dateList.map(d => d.label),
    fullLabels: dateList.map(d => d.label),
    visits,
    clicks: visits,
    combined: visits,
    series: visits.series,
    totals: visits.totals,
    topFeatureName: FEATURE_NAMES[topKey] || 'Timetable',
    topFeatureCount: totalsVisits[topKey] || 0
  };
}
