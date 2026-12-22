import axios from 'axios';

// Same-origin via Vite proxy by default; set VITE_API_URL for a separate API host.
const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
    // Sent with every state-changing request as part of CSRF protection.
    'X-Requested-With': 'XMLHttpRequest',
  },
});

export function getErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  return error?.response?.data?.error?.message || error?.message || fallback;
}

export default api;
