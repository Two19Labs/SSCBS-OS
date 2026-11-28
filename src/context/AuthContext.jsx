import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase, hasValidCredentials } from '../lib/supabaseClient';
import { touchUserActivity, identifyPostHogUser, resetPostHogUser, trackAuthEvent, trackException } from '../lib/analytics';

const AuthContext = createContext({
  user: null,
  session: null,
  loading: true,
  signUp: async () => {},
  signIn: async () => {},
  signOut: async () => {},
  updateProfile: async () => {},
  isConfigured: false,
});

const checkIsRecovery = () => {
  if (typeof window === 'undefined') return false;
  try {
    const href = window.location.href;
    const hash = window.location.hash;
    const search = window.location.search;
    return (
      hash.includes('type=recovery') ||
      search.includes('type=recovery') ||
      href.includes('type=recovery')
    );
  } catch (e) {}
  return false;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  const [isPasswordRecovery, setIsPasswordRecovery] = useState(checkIsRecovery);

  useEffect(() => {
    let isMounted = true;
    let sessionResolved = false;

    if (checkIsRecovery()) {
      setIsPasswordRecovery(true);
    }

    // Hard fallback timeout (2 seconds max) so the app NEVER hangs on loading screen
    const fallbackTimeout = setTimeout(() => {
      if (isMounted && !sessionResolved) {
        setLoading(false);
      }
    }, 2000);

    if (!hasValidCredentials) {
      if (isMounted) setLoading(false);
      clearTimeout(fallbackTimeout);
      return;
    }

    let subscription = null;

    try {
      // Get initial auth session from Supabase
      supabase.auth.getSession()
        .then(({ data: { session } = {} }) => {
          if (!isMounted) return;
          sessionResolved = true;
          clearTimeout(fallbackTimeout);
          setSession(session ?? null);
          setUser(session?.user ?? null);
          setLoading(false);
          if (session?.user) {
            touchUserActivity(session.user);
            identifyPostHogUser(session.user);
          }
        })
        .catch((err) => {
          console.warn('Auth getSession notice:', err);
          if (!isMounted) return;
          sessionResolved = true;
          clearTimeout(fallbackTimeout);
          setLoading(false);
        });

      // Listen for real-time auth state changes (sign in, sign out, token refresh, password recovery)
      const res = supabase.auth.onAuthStateChange((event, session) => {
        if (!isMounted) return;
        sessionResolved = true;
        clearTimeout(fallbackTimeout);
        if (event === 'PASSWORD_RECOVERY') {
          setIsPasswordRecovery(true);
        }
        if (event === 'SIGNED_OUT') {
          resetPostHogUser();
        }
        setSession(session ?? null);
        setUser(session?.user ?? null);
        setLoading(false);
        if (session?.user) {
          touchUserActivity(session.user);
          identifyPostHogUser(session.user);
        }
      });
      subscription = res?.data?.subscription;
    } catch (err) {
      console.warn('Auth initialization non-blocking notice:', err);
      if (isMounted) {
        sessionResolved = true;
        setLoading(false);
      }
    }

    return () => {
      isMounted = false;
      clearTimeout(fallbackTimeout);
      if (subscription && typeof subscription.unsubscribe === 'function') {
        try { subscription.unsubscribe(); } catch (e) {}
      }
    };
  }, []);

  const signUp = async (email, password, metadata = {}) => {
    trackAuthEvent('signup_attempt', { email_domain: email.split('@')[1] || 'unknown' });
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: metadata,
        },
      });
      if (error) throw error;
      if (data?.user) {
        identifyPostHogUser(data.user);
      }
      trackAuthEvent('signup_success', { email_domain: email.split('@')[1] || 'unknown' });
      return data;
    } catch (error) {
      trackAuthEvent('signup_failure', { error_message: error.message });
      throw error;
    }
  };

  const signIn = async (email, password) => {
    trackAuthEvent('login_attempt', { email_domain: email.split('@')[1] || 'unknown' });
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) throw error;
      if (data?.user) {
        identifyPostHogUser(data.user);
      }
      trackAuthEvent('login_success', { email_domain: email.split('@')[1] || 'unknown' });
      return data;
    } catch (error) {
      trackAuthEvent('login_failure', { error_message: error.message });
      throw error;
    }
  };

  const resetPassword = async (email) => {
    trackAuthEvent('password_reset_request', { email_domain: email.split('@')[1] || 'unknown' });
    const redirectUrl = window.location.origin;
    const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: redirectUrl,
    });
    if (error) throw error;
    return data;
  };

  const updatePassword = async (newPassword) => {
    trackAuthEvent('password_update_attempt');
    if (!hasValidCredentials) {
      setIsPasswordRecovery(false);
      return { message: 'Password updated successfully (Sandbox mode).' };
    }

    const { data: { session: activeSession } } = await supabase.auth.getSession();
    if (!activeSession) {
      setIsPasswordRecovery(false);
      throw new Error('Your password reset link has expired or is invalid. Please request a new password reset email.');
    }

    const { data, error } = await supabase.auth.updateUser({
      password: newPassword,
    });
    if (error) {
      trackAuthEvent('password_update_failure', { error_message: error.message });
      if (error.message && (error.message.toLowerCase().includes('session') || error.status === 401)) {
        setIsPasswordRecovery(false);
        throw new Error('Your password reset link has expired or is invalid. Please request a new password reset email.');
      }
      throw error;
    }
    trackAuthEvent('password_update_success');
    setIsPasswordRecovery(false);
    return data;
  };

  const signOut = async () => {
    trackAuthEvent('logout');
    resetPostHogUser();
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  };

  const updateProfile = async (profileData) => {
    // Supabase auth metadata update
    const { data, error } = await supabase.auth.updateUser({
      data: profileData
    });
    if (error) throw error;

    // Supabase user_progress table settings update
    try {
      // Query settings column in user_progress
      const { data: progressData, error: selectError } = await supabase
        .from('user_progress')
        .select('settings')
        .eq('user_id', data.user.id)
        .maybeSingle();

      if (selectError) throw selectError;

      const existingSettings = progressData?.settings || {};
      const newSettings = { ...existingSettings, ...profileData, email: data.user.email };

      // Upsert: a missing row (e.g. the sign-up trigger didn't run) is created, not skipped
      const { error: saveError } = await supabase
        .from('user_progress')
        .upsert({ user_id: data.user.id, settings: newSettings }, { onConflict: 'user_id' });
      if (saveError) throw saveError;
    } catch (e) {
      // The login profile above is already saved, so the student isn't blocked;
      // report it so a failing sync is visible instead of silent.
      console.error('Error updating user_progress profile settings:', e);
      trackException(e, { context: 'updateProfile:user_progress_sync' });
    }

    setUser(data.user);
    identifyPostHogUser(data.user);
    trackAuthEvent('profile_updated', {
      has_course: Boolean(profileData.course),
      has_semester: Boolean(profileData.semester),
      has_section: Boolean(profileData.section),
    });
    return data.user;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        signUp,
        signIn,
        signOut,
        resetPassword,
        updatePassword,
        isPasswordRecovery,
        setIsPasswordRecovery,
        updateProfile,
        isConfigured: hasValidCredentials,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

