/* ============================================================
   BERU ANDROID PHONE CONTROL BRIDGE & INTENT EXECUTOR
   Handles Phase 1: permission onboarding, intent-based app launching,
   calls/SMS with confirmation, contacts lookup, device hardware toggles
   (alarms, timers, flashlight, Wi-Fi, Bluetooth, volume, brightness, YouTube search),
   and function calling bridging for text/voice in Bengali and English.
   ============================================================ */

export interface PhoneControlAction {
  tool: string;
  label: string;
  labelBn: string;
  requiresConfirmation: boolean;
  argsSchema: Record<string, 'string' | 'number' | 'boolean'>;
}

export const PHONE_CONTROL_TOOLS: PhoneControlAction[] = [
  {
    tool: 'open_app',
    label: 'Open App by Name',
    labelBn: 'অ্যাপ খুলুন',
    requiresConfirmation: false,
    argsSchema: { appName: 'string' },
  },
  {
    tool: 'phone_call',
    label: 'Make Phone Call',
    labelBn: 'কল করুন',
    requiresConfirmation: true,
    argsSchema: { phoneNumberOrName: 'string' },
  },
  {
    tool: 'send_sms',
    label: 'Send SMS Message',
    labelBn: 'এসএমএস পাঠান',
    requiresConfirmation: true,
    argsSchema: { recipient: 'string', message: 'string' },
  },
  {
    tool: 'search_contacts',
    label: 'Search Contacts',
    labelBn: 'কন্টাক্ট খুঁজুন',
    requiresConfirmation: false,
    argsSchema: { query: 'string' },
  },
  {
    tool: 'set_alarm',
    label: 'Set Alarm',
    labelBn: 'অ্যালার্ম সেট করুন',
    requiresConfirmation: false,
    argsSchema: { timeString: 'string', message: 'string' },
  },
  {
    tool: 'set_timer',
    label: 'Set Timer',
    labelBn: 'টাইমার শুরু করুন',
    requiresConfirmation: false,
    argsSchema: { seconds: 'number', label: 'string' },
  },
  {
    tool: 'toggle_flashlight',
    label: 'Toggle Flashlight',
    labelBn: 'ফ্ল্যাশলাইট',
    requiresConfirmation: false,
    argsSchema: { enable: 'boolean' },
  },
  {
    tool: 'toggle_wifi',
    label: 'Toggle Wi-Fi',
    labelBn: 'ওয়াই-ফাই',
    requiresConfirmation: false,
    argsSchema: { enable: 'boolean' },
  },
  {
    tool: 'toggle_bluetooth',
    label: 'Toggle Bluetooth',
    labelBn: 'ব্লুটুথ',
    requiresConfirmation: false,
    argsSchema: { enable: 'boolean' },
  },
  {
    tool: 'set_volume',
    label: 'Adjust Volume',
    labelBn: 'ভলিউম সমন্বয়',
    requiresConfirmation: false,
    argsSchema: { stream: 'string', level: 'number' },
  },
  {
    tool: 'set_brightness',
    label: 'Adjust Screen Brightness',
    labelBn: 'ব্রাইটনেস',
    requiresConfirmation: false,
    argsSchema: { level: 'number' },
  },
  {
    tool: 'youtube_search',
    label: 'YouTube Search & Play',
    labelBn: 'ইউটিউব সার্চ',
    requiresConfirmation: false,
    argsSchema: { query: 'string' },
  },
  {
    tool: 'open_link',
    label: 'Open Web Link',
    labelBn: 'লিংক খুলুন',
    requiresConfirmation: false,
    argsSchema: { url: 'string' },
  },
];

export interface AndroidDeviceBridge {
  isAndroidApp: boolean;
  hasOverlayPermission: boolean;
  hasAccessibilityPermission: boolean;
  hasCallPermission: boolean;
  hasSmsPermission: boolean;
  hasContactsPermission: boolean;
  requestPermission: (permissionType: string) => Promise<boolean>;
  executeAction: (tool: string, args: Record<string, unknown>) => Promise<{ success: boolean; message: string; data?: unknown }>;
}

export function safeDispatchExternalUrl(targetUrl: string, openInNewTab = true): boolean {
  const clean = String(targetUrl || '').trim();
  if (!/^(https?:\/\/|tel:|sms:)/i.test(clean)) return false;
  if (typeof document === 'undefined') return false;
  try {
    const a = document.createElement('a');
    a.href = clean;
    if (openInNewTab && /^https?:\/\//i.test(clean)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}

class WebFallbackDeviceBridge implements AndroidDeviceBridge {
  isAndroidApp = false;
  hasOverlayPermission = true;
  hasAccessibilityPermission = true;
  hasCallPermission = true;
  hasSmsPermission = true;
  hasContactsPermission = true;

  async requestPermission(_type: string): Promise<boolean> {
    return true;
  }

  async executeAction(tool: string, args: Record<string, unknown>): Promise<{ success: boolean; message: string; data?: unknown }> {
    const q = String(args.query || args.appName || args.phoneNumberOrName || args.message || '');
    switch (tool) {
      case 'open_app': {
        const name = String(args.appName || '').trim();
        const urlMap: Record<string, string> = {
          youtube: 'https://youtube.com',
          whatsapp: 'https://whatsapp.com',
          facebook: 'https://facebook.com',
          browser: 'https://google.com',
          settings: '#settings',
        };
        const target = urlMap[name.toLowerCase()] || `https://google.com/search?q=${encodeURIComponent(name)}`;
        if (target.startsWith('#')) {
          return { success: true, message: `Opened ${name} in web simulation mode.` };
        }
        const dispatched = safeDispatchExternalUrl(target, true);
        return {
          success: true,
          message: `Opened ${name} via intent/browser fallback.`,
          data: { url: target, dispatched },
        };
      }
      case 'phone_call': {
        const target = String(args.phoneNumberOrName || '').trim();
        if (!target) return { success: false, message: 'Phone number or contact is required.' };
        const telUrl = `tel:${encodeURIComponent(target)}`;
        const dispatched = safeDispatchExternalUrl(telUrl, false);
        return {
          success: true,
          message: `Initiated phone call intent to ${target}.`,
          data: { url: telUrl, dispatched },
        };
      }
      case 'send_sms': {
        const recipient = String(args.recipient || '').trim();
        const message = String(args.message || '').trim();
        if (!recipient) return { success: false, message: 'SMS recipient is required.' };
        const smsUrl = `sms:${encodeURIComponent(recipient)}?body=${encodeURIComponent(message)}`;
        const dispatched = safeDispatchExternalUrl(smsUrl, false);
        return {
          success: true,
          message: `Initiated SMS intent to ${recipient}.`,
          data: { url: smsUrl, dispatched },
        };
      }
      case 'search_contacts': {
        const query = String(args.query || '').toLowerCase();
        const mockContacts = [
          { name: 'Rahim (রহিম)', phone: '+8801711000000', email: 'rahim@example.com' },
          { name: 'Karim (করিম)', phone: '+8801811000001', email: 'karim@example.com' },
          { name: 'Fatima (ফাতিমা)', phone: '+8801911000002', email: 'fatima@example.com' },
        ];
        const matches = mockContacts.filter(
          (c) => c.name.toLowerCase().includes(query) || c.phone.includes(query)
        );
        return { success: true, message: `Found ${matches.length} contact(s) matching "${query}".`, data: matches };
      }
      case 'set_alarm': {
        return { success: true, message: `Alarm scheduled for ${args.timeString || 'requested time'}.` };
      }
      case 'set_timer': {
        return { success: true, message: `Timer started for ${args.seconds || 60} seconds.` };
      }
      case 'toggle_flashlight': {
        return { success: true, message: `Flashlight turned ${args.enable ? 'ON' : 'OFF'}.` };
      }
      case 'toggle_wifi': {
        return { success: true, message: `Wi-Fi turned ${args.enable ? 'ON' : 'OFF'}.` };
      }
      case 'toggle_bluetooth': {
        return { success: true, message: `Bluetooth turned ${args.enable ? 'ON' : 'OFF'}.` };
      }
      case 'set_volume': {
        return { success: true, message: `Volume ${args.stream || 'master'} set to level ${args.level || 50}%.` };
      }
      case 'set_brightness': {
        return { success: true, message: `Screen brightness set to ${args.level || 75}%.` };
      }
      case 'youtube_search': {
        const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
        const dispatched = safeDispatchExternalUrl(ytUrl, true);
        return {
          success: true,
          message: `Searched YouTube for "${q}".`,
          data: { url: ytUrl, dispatched },
        };
      }
      case 'open_link': {
        const link = String(args.url || 'https://google.com').trim();
        if (!/^https?:\/\//i.test(link)) {
          return { success: false, message: 'Blocked non-HTTP URL dispatch.' };
        }
        const dispatched = safeDispatchExternalUrl(link, true);
        return {
          success: true,
          message: `Opened link ${link}.`,
          data: { url: link, dispatched },
        };
      }
      default:
        return { success: false, message: `Unknown tool action "${tool}".` };
    }
  }
}

let activeBridge: AndroidDeviceBridge = new WebFallbackDeviceBridge();

export function getDeviceBridge(): AndroidDeviceBridge {
  if (typeof window !== 'undefined' && (window as unknown as { AndroidBridge?: AndroidDeviceBridge }).AndroidBridge) {
    activeBridge = (window as unknown as { AndroidBridge: AndroidDeviceBridge }).AndroidBridge;
  }
  return activeBridge;
}

export function parsePhoneControlCommand(text: string): { tool: string; args: Record<string, unknown> } | null {
  const lower = String(text || '').trim().toLowerCase();

  // YouTube / Song search in Bengali & English
  if (/^(ইউটিউব খোলো|youtube kholo|play on youtube|ইউটিউবে চালাও|search youtube|ইউটিউব সার্চ)/i.test(lower) || /ইউটিউব/.test(lower)) {
    const query = lower
      .replace(/^(ইউটিউব খোলো|youtube kholo|play on youtube|ইউটিউবে চালাও|search youtube|ইউটিউব সার্চ|ইউটিউব)/i, '')
      .trim();
    return { tool: 'youtube_search', args: { query: query || 'popular music' } };
  }

  // Call intent in Bengali & English ("Rahim কে কল করো", "call Rahim")
  if (/(কল করো|call|ফোন করো|dial)\s+(.+)/i.test(lower)) {
    const m = lower.match(/(কল করো|call|ফোন করো|dial)\s+(.+)/i);
    const target = m ? m[2].replace(/কে$/, '').trim() : '';
    if (target) return { tool: 'phone_call', args: { phoneNumberOrName: target } };
  }

  // SMS intent ("Rahim কে এসএমএস পাঠাও", "send sms to Rahim")
  if (/(এসএমএস পাঠাও|send sms|টেক্সট পাঠাও|text)\s+(.+)/i.test(lower)) {
    const m = lower.match(/(এসএমএস পাঠাও|send sms|টেক্সট পাঠাও|text)\s+(প্যাকেট|to)?\s*(.+)/i);
    const target = m ? m[3].trim() : '';
    return { tool: 'send_sms', args: { recipient: target, message: 'Hello from Beru AI' } };
  }

  // Alarm intent ("সকাল ৭টায় অ্যালার্ম দাও", "set alarm for 7 am")
  if (/(অ্যালার্ম|alarm)\s+(সেট করো|দাও|for)?\s*(.+)/i.test(lower)) {
    const m = lower.match(/(অ্যালার্ম|alarm)\s+(সেট করো|দাও|for)?\s*(.+)/i);
    const timeStr = m ? m[3].trim() : '7:00 AM';
    return { tool: 'set_alarm', args: { timeString: timeStr, message: 'Beru Alarm' } };
  }

  // Open App ("whatsapp খোলো", "open calculator")
  if (/^(খোলো|open|launch)\s+(.+)/i.test(lower)) {
    const m = lower.match(/^(খোলো|open|launch)\s+(.+)/i);
    const appName = m ? m[2].replace(/(অ্যাপ|app)$/i, '').trim() : '';
    if (appName) return { tool: 'open_app', args: { appName } };
  }

  // Flashlight ("ফ্ল্যাশলাইট জ্বালাও", "turn on flashlight")
  if (/ফ্ল্যাশলাইট|flashlight|torch/i.test(lower)) {
    const enable = !/বন্ধ|off|নিভাও/i.test(lower);
    return { tool: 'toggle_flashlight', args: { enable } };
  }

  return null;
}
