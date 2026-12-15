'use client';

import { useState, useEffect, useCallback } from 'react';

export function useAuth() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    setIsLoading(true);
    try {
      // Remove legacy insecure localStorage token if present
      if (typeof window !== 'undefined') {
        localStorage.removeItem('admin_auth_token');
      }

      const res = await fetch('/api/admin', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      setIsAuthenticated(res.ok);
    } catch (error) {
      console.error('Failed to verify auth session:', error);
      setIsAuthenticated(false);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Login verifies credentials against MongoDB and receives an HttpOnly signed session cookie
  const login = async (email?: string, password?: string): Promise<boolean> => {
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        setIsAuthenticated(true);
        return true;
      }
      return false;
    } catch (error) {
      console.error('Login failed:', error);
      return false;
    }
  };

  const logout = async () => {
    try {
      await fetch('/api/admin', {
        method: 'DELETE',
        credentials: 'include',
      });
    } catch (error) {
      console.error('Logout failed:', error);
    } finally {
      setIsAuthenticated(false);
    }
  };

  return { isAuthenticated, isLoading, login, logout };
}
