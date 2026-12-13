import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../utils/api';
import type { NotificationItem, PushSubscriptionItem } from '../types';

export type PushPermissionStatus = NotificationPermission | 'unsupported';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function playNotificationChime() {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const playNote = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.07, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };
    playNote(659.25, now, 0.14);
    playNote(880, now + 0.11, 0.2);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // ignore Web Audio restriction if user hasn't interacted yet
  }
}

interface UsePushNotificationsOptions {
  userId: string | null;
  onNavigateUrl?: (url: string) => void;
}

export function usePushNotifications({ userId, onNavigateUrl }: UsePushNotificationsOptions) {
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [permission, setPermission] = useState<PushPermissionStatus>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [pushSupported] = useState(() => {
    return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  });
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionItem[]>([]);
  const [subscribing, setSubscribing] = useState(false);
  const [canInstall, setCanInstall] = useState(false);

  const installPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const onNavigateRef = useRef(onNavigateUrl);
  onNavigateRef.current = onNavigateUrl;

  const refreshSubscriptions = useCallback(async () => {
    if (!userId) {
      setSubscriptions([]);
      return;
    }
    try {
      const data = await apiFetch<{ subscriptions: PushSubscriptionItem[] }>('/api/notifications/subscriptions');
      setSubscriptions(data.subscriptions || []);
    } catch {
      // ignore transient error
    }
  }, [userId]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      installPromptRef.current = e as BeforeInstallPromptEvent;
      setCanInstall(true);
    };
    const onInstalled = () => {
      installPromptRef.current = null;
      setCanInstall(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);

    if ('caches' in window) {
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((k) => k === 'beru-ai-shell-v1').map((k) => caches.delete(k)))
        )
        .catch(() => {});
    }

    let onSwMsg: ((ev: MessageEvent) => void) | null = null;
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then(async (reg) => {
          swRegRef.current = reg;
          reg.update().catch(() => {});
          if ('PushManager' in window) {
            const sub = await reg.pushManager.getSubscription().catch(() => null);
            setIsSubscribed(Boolean(sub));
            setCurrentEndpoint(sub?.endpoint || null);
          }
        })
        .catch(() => {});

      onSwMsg = (ev: MessageEvent) => {
        if (ev.data?.type === 'NOTIFICATION_CLICKED' && typeof ev.data.url === 'string') {
          onNavigateRef.current?.(ev.data.url);
        }
      };
      navigator.serviceWorker.addEventListener('message', onSwMsg);
    }

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
      if (onSwMsg && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMsg);
      }
    };
  }, []);

  useEffect(() => {
    refreshSubscriptions();
  }, [refreshSubscriptions]);

  const enablePush = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!pushSupported) {
      return { ok: false, message: 'Push notifications are not supported in this browser.' };
    }
    setSubscribing(true);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        return {
          ok: false,
          message:
            perm === 'denied'
              ? 'Notification permission was blocked. Enable it in browser site settings.'
              : 'Notification permission was dismissed.',
        };
      }

      const { publicKey } = await apiFetch<{ publicKey: string }>('/api/notifications/vapid-public-key');
      const reg = swRegRef.current || (await navigator.serviceWorker.ready);
      swRegRef.current = reg;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const json = sub.toJSON();
      const res = await apiFetch<{ subscriptions: PushSubscriptionItem[] }>('/api/notifications/subscribe', {
        method: 'POST',
        body: JSON.stringify({ subscription: json }),
      });
      setSubscriptions(res.subscriptions || []);
      setIsSubscribed(true);
      setCurrentEndpoint(sub.endpoint);
      return { ok: true, message: 'Push notifications enabled for this device.' };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to subscribe to push notifications.',
      };
    } finally {
      setSubscribing(false);
    }
  }, [pushSupported]);

  const disablePush = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    setSubscribing(true);
    try {
      let endpoint = currentEndpoint || undefined;
      if ('serviceWorker' in navigator) {
        const reg = swRegRef.current || (await navigator.serviceWorker.getRegistration('/sw.js'));
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
        }
      }
      const res = await apiFetch<{ subscriptions: PushSubscriptionItem[] }>('/api/notifications/subscribe', {
        method: 'DELETE',
        body: JSON.stringify(endpoint ? { endpoint } : {}),
      });
      setSubscriptions(res.subscriptions || []);
      setIsSubscribed(false);
      setCurrentEndpoint(null);
      return { ok: true, message: 'Push notifications disabled for this device.' };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to disable push notifications.',
      };
    } finally {
      setSubscribing(false);
    }
  }, [currentEndpoint]);

  const removeDeviceSubscription = useCallback(async (endpoint: string) => {
    const res = await apiFetch<{ subscriptions: PushSubscriptionItem[] }>('/api/notifications/subscribe', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    });
    setSubscriptions(res.subscriptions || []);
    if (endpoint === currentEndpoint) {
      setIsSubscribed(false);
      setCurrentEndpoint(null);
    }
  }, [currentEndpoint]);

  const displayDesktopNotification = useCallback(
    async (notif: NotificationItem) => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;
      try {
        const reg = swRegRef.current || (await navigator.serviceWorker?.getRegistration('/sw.js'));
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(notif.title, {
            body: notif.body,
            icon: '/icons/beru-192.svg',
            badge: '/icons/beru-192.svg',
            tag: notif.id,
            data: { url: notif.url || '/' },
          });
          return;
        }
        const n = new Notification(notif.title, {
          body: notif.body,
          icon: '/icons/beru-192.svg',
          tag: notif.id,
        });
        n.onclick = () => {
          window.focus();
          onNavigateRef.current?.(notif.url || '/');
          n.close();
        };
      } catch {
        // ignore notification API errors in restricted embeds
      }
    },
    []
  );

  const promptInstall = useCallback(async () => {
    const evt = installPromptRef.current;
    if (!evt) return false;
    await evt.prompt();
    const choice = await evt.userChoice;
    installPromptRef.current = null;
    setCanInstall(false);
    return choice.outcome === 'accepted';
  }, []);

  return {
    isOnline,
    pushSupported,
    permission,
    isSubscribed,
    subscriptions,
    subscribing,
    canInstall,
    enablePush,
    disablePush,
    removeDeviceSubscription,
    refreshSubscriptions,
    displayDesktopNotification,
    promptInstall,
  };
}
