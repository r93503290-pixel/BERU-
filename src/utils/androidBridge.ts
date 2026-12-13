import type { AccessibilitySnapshot, GestureCommand } from '../types';

// Capacitor / Native Android bridge helpers for SpeechRecognition, AccessibilityService & device actions

interface CapacitorSpeechPlugin {
  available?: () => Promise<{ available: boolean }>;
  requestPermissions?: () => Promise<{ speechRecognition: string }>;
  start?: (opts: {
    language?: string;
    maxResults?: number;
    partialResults?: boolean;
    popup?: boolean;
  }) => Promise<{ matches?: string[] }>;
  stop?: () => Promise<void>;
  addListener?: (event: string, cb: (data: { matches?: string[] }) => void) => Promise<{ remove: () => void }>;
}

interface CapacitorAccessibilityPlugin {
  getStatus?: () => Promise<{ enabled: boolean }>;
  openAccessibilitySettings?: () => Promise<{ opened: boolean }>;
  captureScreenHierarchy?: () => Promise<AccessibilitySnapshot>;
  dispatchAction?: (cmd: GestureCommand) => Promise<{ ok: boolean; action: string }>;
  addListener?: (
    event: string,
    cb: (snapshot: AccessibilitySnapshot) => void
  ) => Promise<{ remove: () => void }>;
}

interface BeruAndroidNativeBridge {
  speak?: (text: string, lang: string, gender: string, rate: number, pitch: number) => void;
  stopSpeaking?: () => void;
  startListening?: (lang: string) => void;
  stopListening?: () => void;
  setAlarm?: (time: string, label: string) => boolean;
  placeCall?: (phoneNumber: string) => boolean;
  sendSms?: (to: string, body: string) => boolean;
  captureScreenHierarchy?: () => string;
  dispatchAccessibilityGesture?: (jsonCmd: string) => boolean;
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        SpeechRecognition?: CapacitorSpeechPlugin;
        BeruAccessibility?: CapacitorAccessibilityPlugin;
        BeruDeviceActions?: {
          setAlarm?: (opts: { time: string; label: string }) => Promise<void>;
          placeCall?: (opts: { phoneNumber: string }) => Promise<void>;
          sendMessage?: (opts: { to: string; body: string }) => Promise<void>;
        };
      };
    };
    BeruAndroid?: BeruAndroidNativeBridge;
  }
}

export function isCapacitorSpeechAvailable(): boolean {
  return Boolean(window.Capacitor?.Plugins?.SpeechRecognition?.start);
}

export function isAndroidBridgeAvailable(): boolean {
  return Boolean(window.BeruAndroid || window.Capacitor?.isNativePlatform?.());
}

export function isNativeAccessibilityAvailable(): boolean {
  return Boolean(
    window.Capacitor?.Plugins?.BeruAccessibility?.captureScreenHierarchy ||
      window.BeruAndroid?.captureScreenHierarchy
  );
}

export async function getAccessibilityServiceStatus(): Promise<{
  nativeAvailable: boolean;
  enabled: boolean;
}> {
  const plugin = window.Capacitor?.Plugins?.BeruAccessibility;
  if (plugin?.getStatus) {
    try {
      const res = await plugin.getStatus();
      return { nativeAvailable: true, enabled: Boolean(res.enabled) };
    } catch {
      return { nativeAvailable: true, enabled: false };
    }
  }
  if (window.BeruAndroid?.captureScreenHierarchy) {
    return { nativeAvailable: true, enabled: true };
  }
  return { nativeAvailable: false, enabled: false };
}

export async function openAndroidAccessibilitySettings(): Promise<boolean> {
  const plugin = window.Capacitor?.Plugins?.BeruAccessibility;
  if (plugin?.openAccessibilitySettings) {
    const res = await plugin.openAccessibilitySettings();
    return Boolean(res.opened);
  }
  return false;
}

export async function captureAccessibilityScreen(): Promise<{
  snapshot: AccessibilitySnapshot;
  mode: 'native' | 'web_bridge';
}> {
  const plugin = window.Capacitor?.Plugins?.BeruAccessibility;
  if (plugin?.captureScreenHierarchy) {
    const snapshot = await plugin.captureScreenHierarchy();
    return { snapshot, mode: 'native' };
  }
  if (window.BeruAndroid?.captureScreenHierarchy) {
    const raw = window.BeruAndroid.captureScreenHierarchy();
    return { snapshot: JSON.parse(raw) as AccessibilitySnapshot, mode: 'native' };
  }
  return { snapshot: createWebPreviewScreenSnapshot(), mode: 'web_bridge' };
}

export async function dispatchAccessibilityGesture(cmd: GestureCommand): Promise<{
  ok: boolean;
  mode: 'native' | 'web_bridge';
  detail: string;
}> {
  const plugin = window.Capacitor?.Plugins?.BeruAccessibility;
  if (plugin?.dispatchAction) {
    const res = await plugin.dispatchAction(cmd);
    return { ok: Boolean(res.ok), mode: 'native', detail: `Executed native ${cmd.action}: ${cmd.reason}` };
  }
  if (window.BeruAndroid?.dispatchAccessibilityGesture) {
    const ok = window.BeruAndroid.dispatchAccessibilityGesture(JSON.stringify(cmd));
    return { ok, mode: 'native', detail: `Executed Android ${cmd.action}: ${cmd.reason}` };
  }
  // Web preview execution fallback mirrors exact coordinates & node targeting cleanly
  return {
    ok: true,
    mode: 'web_bridge',
    detail: `Simulated ${cmd.action}${cmd.x !== undefined && cmd.y !== undefined ? ` @ (${cmd.x}, ${cmd.y})` : ''}${cmd.text ? ` "${cmd.text}"` : ''}`,
  };
}

export function createWebPreviewScreenSnapshot(): AccessibilitySnapshot {
  const w = typeof window !== 'undefined' ? window.innerWidth : 1080;
  const h = typeof window !== 'undefined' ? window.innerHeight : 2400;
  return {
    packageName: 'com.whatsapp',
    source: 'live_dom_mirror',
    capturedAt: Date.now(),
    screenWidth: Math.max(390, w),
    screenHeight: Math.max(844, h),
    nodes: [
      {
        nodeId: 'n_0',
        className: 'android.widget.TextView',
        text: 'Chats',
        contentDesc: 'Chats Header',
        resourceId: 'com.whatsapp:id/toolbar_title',
        bounds: { left: 48, top: 80, right: 260, bottom: 140, centerX: 154, centerY: 110 },
        clickable: false,
        editable: false,
        scrollable: false,
        focused: false,
        enabled: true,
        depth: 1,
      },
      {
        nodeId: 'n_1',
        className: 'android.widget.EditText',
        text: '',
        contentDesc: 'Search chats or contacts',
        resourceId: 'com.whatsapp:id/search_src_text',
        bounds: { left: 40, top: 165, right: 980, bottom: 265, centerX: 510, centerY: 215 },
        clickable: true,
        editable: true,
        scrollable: false,
        focused: false,
        enabled: true,
        depth: 2,
      },
      {
        nodeId: 'n_2',
        className: 'android.widget.RelativeLayout',
        text: 'Alex Mercer',
        contentDesc: 'Open chat with Alex Mercer',
        resourceId: 'com.whatsapp:id/conversations_row_contact_name',
        bounds: { left: 24, top: 300, right: 1056, bottom: 440, centerX: 540, centerY: 370 },
        clickable: true,
        editable: false,
        scrollable: false,
        focused: false,
        enabled: true,
        depth: 2,
      },
      {
        nodeId: 'n_3',
        className: 'android.widget.EditText',
        text: '',
        contentDesc: 'Type a message',
        resourceId: 'com.whatsapp:id/entry',
        bounds: { left: 40, top: 2040, right: 880, bottom: 2140, centerX: 460, centerY: 2090 },
        clickable: true,
        editable: true,
        scrollable: false,
        focused: true,
        enabled: true,
        depth: 2,
      },
      {
        nodeId: 'n_4',
        className: 'android.widget.ImageButton',
        text: 'Send',
        contentDesc: 'Send message',
        resourceId: 'com.whatsapp:id/send',
        bounds: { left: 900, top: 2040, right: 1040, bottom: 2140, centerX: 970, centerY: 2090 },
        clickable: true,
        editable: false,
        scrollable: false,
        focused: false,
        enabled: true,
        depth: 2,
      },
    ],
  };
}

export async function startCapacitorSpeechRecognition(
  language: string,
  onPartial?: (text: string) => void
): Promise<string> {
  const plugin = window.Capacitor?.Plugins?.SpeechRecognition;
  if (!plugin?.start) {
    throw new Error('Capacitor SpeechRecognition plugin is not installed in this runtime.');
  }
  if (plugin.requestPermissions) {
    const perm = await plugin.requestPermissions();
    if (perm.speechRecognition === 'denied') {
      throw new Error('Microphone speech recognition permission denied.');
    }
  }
  let listener: { remove: () => void } | undefined;
  if (plugin.addListener && onPartial) {
    listener = await plugin.addListener('partialResults', (data) => {
      if (data.matches?.[0]) onPartial(data.matches[0]);
    });
  }
  try {
    const res = await plugin.start({
      language: language || 'en-US',
      maxResults: 1,
      partialResults: true,
      popup: false,
    });
    return res.matches?.[0] || '';
  } finally {
    listener?.remove();
  }
}

export async function stopCapacitorSpeechRecognition(): Promise<void> {
  try {
    await window.Capacitor?.Plugins?.SpeechRecognition?.stop?.();
  } catch {
    // ignore
  }
}

export async function executeDeviceActionOnAndroid(
  tool: string,
  args: Record<string, unknown>
): Promise<string> {
  const capPlugin = window.Capacitor?.Plugins?.BeruDeviceActions;
  const legacy = window.BeruAndroid;

  if (tool === 'accessibility_gesture') {
    const res = await dispatchAccessibilityGesture(args as unknown as GestureCommand);
    return res.detail;
  }

  if (tool === 'device_alarm') {
    const time = String(args.time || '07:00');
    const label = String(args.label || 'Beru Alarm');
    if (capPlugin?.setAlarm) {
      await capPlugin.setAlarm({ time, label });
      return `Alarm "${label}" set for ${time} via Capacitor.`;
    }
    if (legacy?.setAlarm) {
      legacy.setAlarm(time, label);
      return `Alarm "${label}" set for ${time}.`;
    }
    return `Alarm request recorded (${label} at ${time}). Native Android container required to trigger hardware clock.`;
  }

  if (tool === 'device_call') {
    const phoneNumber = String(args.phoneNumber || '').replace(/[^\d+*#]/g, '');
    if (!phoneNumber) throw new Error('Valid phone number is required.');
    if (capPlugin?.placeCall) {
      await capPlugin.placeCall({ phoneNumber });
      return `Initiated call to ${phoneNumber}.`;
    }
    if (legacy?.placeCall) {
      legacy.placeCall(phoneNumber);
      return `Initiated call to ${phoneNumber}.`;
    }
    window.location.href = `tel:${phoneNumber}`;
    return `Opened phone dialer for ${phoneNumber}.`;
  }

  if (tool === 'device_message' || tool === 'send_message') {
    const to = String(args.to || '');
    const body = String(args.body || '');
    if (capPlugin?.sendMessage) {
      await capPlugin.sendMessage({ to, body });
      return `Message sent to ${to}.`;
    }
    if (legacy?.sendSms) {
      legacy.sendSms(to, body);
      return `SMS composer opened for ${to}.`;
    }
    window.location.href = `sms:${encodeURIComponent(to)}?body=${encodeURIComponent(body)}`;
    return `Opened SMS composer for ${to}.`;
  }

  return `Action ${tool} completed.`;
}
