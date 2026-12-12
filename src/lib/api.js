import axios from 'axios';
import { getToken, clearToken } from './auth';

// Base URL for the Express API. In production on Vercel this is the same
// origin (rewrites route /api/* to the serverless function), so '' works.
// Locally it points at the Express dev server.
export const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  timeout: 30000
});

// Attach the app JWT to every request.
api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Normalize API errors for callers. Drop the token on 401 so the app
// falls back to signed-out state on the next loadProfile.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const isAuthAttempt = /\/auth\/(login|register)/.test(error.config?.url || '');
    if (error.response?.status === 401 && getToken() && !isAuthAttempt) {
      clearToken();
    }
    const apiError = new Error(
      error.response?.data?.message || error.message || 'Request failed'
    );
    apiError.status = error.response?.status;
    apiError.code = error.response?.data?.code || error.response?.data?.error;
    apiError.data = error.response?.data;
    return Promise.reject(apiError);
  }
);

export default api;
