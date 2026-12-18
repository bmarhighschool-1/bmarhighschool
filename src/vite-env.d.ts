/// <reference types="vite/client" />

declare const __ENV_FIREBASE_CONFIG__: {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
} | null;

declare const __ENV_PUSH_CONFIG__: {
  apiKey?: string;
  projectId?: string;
  messagingSenderId?: string;
  appId?: string;
  vapidKey?: string;
} | null;

declare const __ENV_CLOUDINARY_PUBLIC__: {
  cloudName?: string;
  uploadPreset?: string;
} | null;
