import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import rawFirebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  oAuthClientId?: string;
  recaptchaSiteKey?: string;
  firestoreDatabaseId?: string;
}

export interface FirebaseConfigValidation {
  valid: boolean;
  initialized: boolean;
  projectId: string;
  authDomain: string;
  hasOAuthClientId: boolean;
  hasFirestoreDatabaseId: boolean;
  errors: string[];
}

export const firebaseConfig = rawFirebaseConfig as FirebaseAppletConfig;

export function validateFirebaseConfig(config: Partial<FirebaseAppletConfig> | null | undefined): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!config || typeof config !== 'object') {
    return { valid: false, errors: ['Missing firebase-applet-config.json object.'] };
  }
  const required: Array<keyof FirebaseAppletConfig> = ['projectId', 'appId', 'apiKey', 'authDomain'];
  for (const key of required) {
    const val = config[key];
    if (typeof val !== 'string' || !val.trim()) {
      errors.push(`Missing required Firebase config field: ${key}`);
    }
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedFirestore: Firestore | null = null;
let initError: string | null = null;

function ensureFirebaseInitialized(): FirebaseApp | null {
  if (cachedApp) return cachedApp;
  const validation = validateFirebaseConfig(firebaseConfig);
  if (!validation.valid) {
    initError = validation.errors.join('; ');
    return null;
  }
  try {
    cachedApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    cachedAuth = getAuth(cachedApp);
    if (firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId.trim()) {
      cachedFirestore = getFirestore(cachedApp, firebaseConfig.firestoreDatabaseId.trim());
    }
    initError = null;
    return cachedApp;
  } catch (err) {
    initError = err instanceof Error ? err.message : 'Firebase initialization failed';
    return null;
  }
}

export function getFirebaseApp(): FirebaseApp | null {
  return ensureFirebaseInitialized();
}

export function getFirebaseAuth(): Auth | null {
  ensureFirebaseInitialized();
  return cachedAuth;
}

export function getOptionalFirestore(): Firestore | null {
  ensureFirebaseInitialized();
  return cachedFirestore;
}

export function getFirebaseConfigStatus(): FirebaseConfigValidation {
  const validation = validateFirebaseConfig(firebaseConfig);
  const app = ensureFirebaseInitialized();
  const errors = [...validation.errors];
  if (initError && !errors.includes(initError)) {
    errors.push(initError);
  }
  return {
    valid: validation.valid && !initError,
    initialized: Boolean(app && cachedAuth),
    projectId: firebaseConfig.projectId || '',
    authDomain: firebaseConfig.authDomain || '',
    hasOAuthClientId: Boolean(firebaseConfig.oAuthClientId && firebaseConfig.oAuthClientId.trim()),
    hasFirestoreDatabaseId: Boolean(
      firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId.trim()
    ),
    errors,
  };
}

export const firebaseApp = getFirebaseApp();
export const firebaseAuth = getFirebaseAuth();
