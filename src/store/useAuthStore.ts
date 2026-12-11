/**
 * Authentication Store (Renderer Process)
 *
 * Zustand store for managing authentication UI state.
 * IMPORTANT: This store does NOT store tokens - tokens are securely stored
 * in the main process using Electron's safeStorage API.
 *
 * This store only tracks:
 * - Whether user is logged in (for UI updates)
 * - Whether the server could not be reached (logged in, offline)
 * - User profile info (for display)
 * - Loading/error states (for UI feedback)
 */

import { create } from 'zustand';
import { getRestServerUrl } from '@/components/dialogs/PreferencesDialog';
import { couldNotReachText } from '@/utils/networkError';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

/**
 * Result of a token refresh:
 * - 'refreshed': new access token stored
 * - 'expired': the server rejected the refresh token; tokens were cleared, user is logged out
 * - 'unavailable': server unreachable or failing (tokens kept, user stays logged in)
 */
export type RefreshOutcome = 'refreshed' | 'expired' | 'unavailable';

export interface AuthUser {
  pkey: string;
  email: string;
  name: string;
}

interface AuthState {
  // ========== AUTH STATE (UI only, no tokens) ==========
  isAuthenticated: boolean;
  user: AuthUser | null;
  isLoading: boolean;
  error: string | null;
  /**
   * Logged in, but the last token refresh or sync request found no
   * connection (spec v3 16ar); cleared by the next one that reaches the
   * server. Server errors do not set it (16ba).
   */
  offline: boolean;
  /**
   * The server refused the refresh token, so the user was logged out without
   * logging out (the session ran out). The sync chip and the bottom-left
   * notice ask for a login; null after a login or a logout. dismissed: the
   * notice was closed (the chip still says so).
   */
  sessionEnded: { email: string | null; dismissed: boolean } | null;

  // ========== LOGIN PROMPT STATE ==========
  /** When true, the login dialog should be shown for re-authentication */
  loginPromptActive: boolean;
  /** Message to show in the login dialog (e.g. "Your session has expired") */
  loginPromptMessage: string | null;

  // ========== AUTH ACTIONS ==========
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  checkAuthStatus: () => Promise<void>;
  refreshToken: () => Promise<RefreshOutcome>;
  clearError: () => void;
  setOffline: (offline: boolean) => void;
  /** The session ended on its own (main cleared the login): logged out, and say so */
  sessionHasEnded: (email: string | null) => void;
  dismissSessionEnded: () => void;
  /** Called by App.tsx when the login prompt dialog is dismissed (cancel) */
  dismissLoginPrompt: () => void;
}

// ============================================================================
// STORE IMPLEMENTATION
// ============================================================================

// Pending login resolvers — when authenticatedFetch needs re-auth, it pushes
// a { resolve, reject } here and awaits. Login success resolves all; cancel rejects all.
let pendingLoginResolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

export const useAuthStore = create<AuthState>()((set, get) => ({
  // ========== INITIAL STATE ==========
  isAuthenticated: false,
  user: null,
  isLoading: false,
  error: null,
  offline: false,
  sessionEnded: null,
  loginPromptActive: false,
  loginPromptMessage: null,

  // ========== AUTH ACTIONS ==========

  /**
   * Login to StraboSpot server
   * Tokens are stored securely in main process
   */
  login: async (email: string, password: string): Promise<boolean> => {
    if (!window.api?.auth) {
      set({ error: 'Authentication API not available' });
      return false;
    }

    set({ isLoading: true, error: null });

    try {
      const restServer = getRestServerUrl();
      const result = await window.api.auth.login(email, password, restServer);

      if (result.success) {
        set({
          isAuthenticated: true,
          user: result.user,
          isLoading: false,
          error: null,
          offline: false,
          sessionEnded: null,
          loginPromptActive: false,
          loginPromptMessage: null,
        });
        // Notify main process to update menu
        window.api.auth.notifyStateChanged(true, getRestServerUrl());
        console.log('[AuthStore] Login successful for:', result.user?.email);
        // Resolve any pending auth requests that were waiting for re-login
        const resolvers = pendingLoginResolvers;
        pendingLoginResolvers = [];
        resolvers.forEach(({ resolve }) => resolve());
        return true;
      } else {
        set({
          isLoading: false,
          error: result.error || 'Login failed',
        });
        return false;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Login failed';
      console.error('[AuthStore] Login error:', error);
      set({
        isLoading: false,
        error: message,
      });
      return false;
    }
  },

  /**
   * Logout from StraboSpot server
   * Clears tokens from secure storage in main process
   */
  logout: async (): Promise<void> => {
    if (!window.api?.auth) {
      set({
        isAuthenticated: false,
        user: null,
        error: null,
      });
      return;
    }

    set({ isLoading: true });

    try {
      const restServer = getRestServerUrl();
      await window.api.auth.logout(restServer);
    } catch (error) {
      console.error('[AuthStore] Logout error:', error);
      // Continue with local state clear even if server logout fails
    }

    set({
      isAuthenticated: false,
      user: null,
      isLoading: false,
      error: null,
      offline: false,
      sessionEnded: null,
    });

    // Notify main process to update menu
    window.api?.auth?.notifyStateChanged(false, getRestServerUrl());
    console.log('[AuthStore] Logged out');
  },

  /**
   * Check current authentication status
   * Should be called on app startup to restore auth state
   */
  checkAuthStatus: async (): Promise<void> => {
    if (!window.api?.auth) {
      return;
    }

    try {
      // Tokens of another server count as logged out (main clears them)
      const result = await window.api.auth.check(getRestServerUrl());

      if (result.isLoggedIn) {
        set({
          isAuthenticated: true,
          user: result.user,
        });
        window.api.auth.notifyStateChanged(true, getRestServerUrl());
        console.log('[AuthStore] User is logged in:', result.user?.email);
      } else if (result.needsRefresh) {
        // Token expired but we have refresh token - try to refresh
        console.log('[AuthStore] Token expired, attempting refresh...');
        const outcome = await get().refreshToken();
        if (outcome !== 'expired') {
          // 'unavailable' (offline or server trouble): the tokens are kept, so the
          // user is still logged in; the next authenticated request retries the refresh
          set({
            isAuthenticated: true,
            user: result.user ?? null,
          });
          window.api.auth.notifyStateChanged(true, getRestServerUrl());
        } else {
          set({
            isAuthenticated: false,
            user: null,
          });
          window.api.auth.notifyStateChanged(false, getRestServerUrl());
          // The session ran out while the app was closed: say so like a running one
          get().sessionHasEnded(result.user?.email ?? null);
        }
      } else {
        set({
          isAuthenticated: false,
          user: null,
        });
        window.api.auth.notifyStateChanged(false, getRestServerUrl());
      }
    } catch (error) {
      console.error('[AuthStore] Auth check error:', error);
      set({
        isAuthenticated: false,
        user: null,
      });
      window.api?.auth?.notifyStateChanged(false, getRestServerUrl());
    }
  },

  /**
   * Refresh the access token
   * Called automatically when token is about to expire
   */
  refreshToken: async (): Promise<RefreshOutcome> => {
    if (!window.api?.auth) {
      return 'unavailable';
    }

    try {
      const restServer = getRestServerUrl();
      const result = await window.api.auth.refresh(restServer);

      if (result.success) {
        console.log('[AuthStore] Token refreshed successfully');
        set({ offline: false });
        return 'refreshed';
      }
      if (result.sessionExpired) {
        console.warn('[AuthStore] Session expired:', result.error);
        get().sessionHasEnded(get().user?.email ?? null);
        set({ error: result.error ?? null });
        return 'expired';
      }
      // Offline or server trouble: tokens were kept, stay logged in
      console.warn('[AuthStore] Token refresh not possible right now:', result.error);
      set({ offline: result.offline === true });
      return 'unavailable';
    } catch (error) {
      console.error('[AuthStore] Token refresh error:', error);
      return 'unavailable';
    }
  },

  /**
   * Clear error state
   */
  clearError: () => set({ error: null }),

  setOffline: (offline: boolean) => {
    if (get().offline !== offline) set({ offline });
  },

  sessionHasEnded: (email: string | null) => {
    const { isAuthenticated, user, sessionEnded } = get();
    // Already logged out (a logout, or this was heard already): nothing changes
    if (!isAuthenticated && !user) {
      if (sessionEnded === null && email !== null) set({ sessionEnded: { email, dismissed: false } });
      return;
    }
    set({
      isAuthenticated: false,
      user: null,
      offline: false,
      sessionEnded: { email: email ?? user?.email ?? null, dismissed: false },
    });
    window.api?.auth?.notifyStateChanged(false, getRestServerUrl());
    console.warn('[AuthStore] Logged out: the session ended');
  },

  dismissSessionEnded: () => {
    const { sessionEnded } = get();
    if (sessionEnded && !sessionEnded.dismissed) set({ sessionEnded: { ...sessionEnded, dismissed: true } });
  },

  /**
   * Dismiss the login prompt (user cancelled)
   * Rejects all pending auth requests so callers get an error
   */
  dismissLoginPrompt: () => {
    set({ loginPromptActive: false, loginPromptMessage: null });
    const resolvers = pendingLoginResolvers;
    pendingLoginResolvers = [];
    resolvers.forEach(({ reject }) => reject(new Error('Login cancelled')));
  },
}));

// The connection is back: if the header says offline, check with the server
// (a refresh) so it clears without waiting for the next sync. Main says when
// the server refused the refresh token (a sync or the live channel found it).
if (typeof window !== 'undefined') {
  window.api?.auth?.onSessionEnded?.((info) => useAuthStore.getState().sessionHasEnded(info.email));
  window.addEventListener('online', () => {
    const { isAuthenticated, offline, refreshToken } = useAuthStore.getState();
    if (isAuthenticated && offline) void refreshToken();
  });
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Request re-authentication from the user.
 * Shows the login dialog and returns a promise that resolves when login succeeds
 * or rejects if the user cancels.
 */
function requestLogin(message: string): Promise<void> {
  return new Promise((resolve, reject) => {
    pendingLoginResolvers.push({ resolve, reject });
    // Only activate the prompt once (multiple concurrent callers share the same dialog)
    const { loginPromptActive } = useAuthStore.getState();
    if (!loginPromptActive) {
      useAuthStore.setState({ loginPromptActive: true, loginPromptMessage: message });
    }
  });
}

/**
 * Show the login dialog with a message; true once logged in, false if the
 * user cancelled. Used by user actions that need a login (e.g. Sync Now).
 */
export async function promptLogin(message: string): Promise<boolean> {
  try {
    await requestLogin(message);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get the current access token, refreshing it if it has expired.
 * unavailable is true when the refresh could not reach the server (or the
 * server failed); the user is still logged in, so callers should report a
 * connection problem rather than ask for a new login.
 */
async function getAccessTokenWithStatus(): Promise<{ token: string | null; unavailable: boolean }> {
  if (!window.api?.auth) {
    return { token: null, unavailable: false };
  }

  try {
    const result = await window.api.auth.getToken();

    if (result.token) {
      return { token: result.token, unavailable: false };
    }

    // Token expired - try to refresh
    if (result.expired) {
      const outcome = await useAuthStore.getState().refreshToken();

      if (outcome === 'refreshed') {
        // Get fresh token after refresh
        const freshResult = await window.api.auth.getToken();
        return { token: freshResult.token || null, unavailable: false };
      }
      return { token: null, unavailable: outcome === 'unavailable' };
    }

    return { token: null, unavailable: false };
  } catch (error) {
    console.error('[Auth] Error getting access token:', error);
    return { token: null, unavailable: false };
  }
}

/**
 * Get the current access token for making authenticated API calls
 * Returns null if not logged in, or if the token expired and cannot be refreshed
 */
export async function getAccessToken(): Promise<string | null> {
  return (await getAccessTokenWithStatus()).token;
}

/**
 * Make an authenticated fetch request
 * Automatically includes Bearer token and handles token refresh.
 * If no valid token is available, prompts the user to re-login and retries.
 */
export async function authenticatedFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  console.log('[authenticatedFetch] Fetching:', url);

  const status = await getAccessTokenWithStatus();
  let token = status.token;
  console.log('[authenticatedFetch] Token retrieved:', token ? `${token.substring(0, 20)}...` : 'null');

  if (!token && status.unavailable) {
    // Still logged in, but the server cannot be reached right now: a login prompt would not help
    throw new Error(couldNotReachText(url));
  }

  if (!token) {
    console.warn('[authenticatedFetch] No token available — prompting user to log in');
    // Show login dialog and wait for the user to authenticate (or cancel)
    await requestLogin('Your session has expired. Please sign in again to continue.');
    // After successful re-login, get the fresh token
    token = await getAccessToken();
    if (!token) {
      throw new Error('Not authenticated');
    }
  }

  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);

  console.log('[authenticatedFetch] Making request with Authorization header');
  return fetch(url, {
    ...options,
    headers,
  });
}
