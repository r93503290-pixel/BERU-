import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import { getFirebaseAuth, getFirebaseConfigStatus } from './firebase';

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

export { getFirebaseConfigStatus };

const provider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  provider.addScope(scope);
}

let isSigningIn = false;
// In-memory only: never persisted to localStorage or sessionStorage.
let cachedAccessToken: string | null = null;
let cachedWorkspaceUser: User | null = null;

export function getInMemoryWorkspaceAccessToken(): string {
  return cachedAccessToken || '';
}

export function getWorkspaceUser(): User | null {
  return cachedWorkspaceUser;
}

export function initWorkspaceAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  const auth = getFirebaseAuth();
  if (!auth) {
    cachedWorkspaceUser = null;
    cachedAccessToken = null;
    onAuthFailure?.();
    return () => {};
  }
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      cachedWorkspaceUser = user;
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedWorkspaceUser = null;
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

export async function googleWorkspaceSignIn(): Promise<{ user: User; accessToken: string }> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase Auth is not initialized. Check firebase-applet-config.json.');
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get access token from Google Sign-In');
    }
    cachedAccessToken = credential.accessToken;
    cachedWorkspaceUser = result.user;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function googleWorkspaceSignOut(): Promise<void> {
  const auth = getFirebaseAuth();
  if (auth) {
    await auth.signOut();
  }
  cachedAccessToken = null;
  cachedWorkspaceUser = null;
}
