/**
 * GoRoute Application Configuration
 * Connected to the Express + Socket.IO backend (/api) and Firebase (Auth + Firestore).
 */
export const APP_CONFIG = {
  APP_NAME: 'GoRoute',
  APP_TAGLINE: 'Smart Bus Tracking & Passenger Assistance',
  MODE: 'api', // 'api' | 'demo'
  API_BASE_URL: '/api',
  STORAGE_KEY: 'goroute_demo_state_v1',
  SESSION_KEY: 'goroute_demo_session_v1',
  SUPPORT_EMAIL: 'support@goroute-transit.example',
  SUPPORT_PHONE: '+91 44 2810 4400',
  SUPPORT_HOURS: 'Monday – Saturday, 06:00 – 22:00 IST',
};
