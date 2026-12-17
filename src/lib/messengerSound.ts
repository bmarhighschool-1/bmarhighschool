import type {
  MessengerSoundPreset,
  MessageMuteSetting,
  NotificationPreferenceDoc,
} from '../types/school';
import type { MessengerCenterCategory } from './messagePolicy';

export interface SoundPresetOption {
  id: MessengerSoundPreset;
  labelBn: string;
  labelEn: string;
}

export const SOUND_PRESET_OPTIONS: SoundPresetOption[] = [
  { id: 'default_chime', labelBn: 'ডিফল্ট চাইম (Default Chime)', labelEn: 'Default Chime' },
  { id: 'soft_ping', labelBn: 'সফট পিং (Soft Ping)', labelEn: 'Soft Ping' },
  { id: 'school_bell', labelBn: 'স্কুল বেল টোন (School Bell)', labelEn: 'School Bell Tone' },
  { id: 'gentle_drop', labelBn: 'হালকা ড্রপ (Gentle Drop)', labelEn: 'Gentle Drop' },
  { id: 'urgent_alert', labelBn: 'জরুরি সতর্কতা (Urgent Alert)', labelEn: 'Urgent Alert' },
];

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export function unlockMessengerAudio(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

export function normalizeVolumePercent(raw: unknown, fallback = 75): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  if (num > 0 && num <= 1) return Math.round(num * 100);
  return Math.max(0, Math.min(100, Math.round(num)));
}

export async function playMessengerSound(
  preset: MessengerSoundPreset = 'default_chime',
  volumePct = 70
): Promise<{ played: boolean; autoplayBlocked?: boolean }> {
  const ctx = getAudioContext();
  if (!ctx) return { played: false };
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') {
      return { played: false, autoplayBlocked: true };
    }
    const pct = normalizeVolumePercent(volumePct, 70);
    const vol = Math.max(0.05, Math.min(1, pct / 100)) * 0.22;
    const now = ctx.currentTime;

    const scheduleTone = (freq: number, startOffset: number, duration: number, type: OscillatorType) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(vol, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    switch (preset) {
      case 'soft_ping':
        scheduleTone(880, 0, 0.16, 'sine');
        break;
      case 'school_bell':
        scheduleTone(659.25, 0, 0.18, 'triangle');
        scheduleTone(880, 0.14, 0.25, 'triangle');
        scheduleTone(1046.5, 0.3, 0.28, 'sine');
        break;
      case 'gentle_drop':
        scheduleTone(620, 0, 0.12, 'sine');
        scheduleTone(480, 0.1, 0.18, 'sine');
        break;
      case 'urgent_alert':
        scheduleTone(980, 0, 0.12, 'square');
        scheduleTone(1180, 0.14, 0.14, 'square');
        scheduleTone(980, 0.3, 0.16, 'square');
        break;
      case 'default_chime':
      default:
        scheduleTone(784, 0, 0.14, 'sine');
        scheduleTone(1046.5, 0.12, 0.22, 'sine');
        break;
    }

    return { played: true };
  } catch {
    return { played: false, autoplayBlocked: true };
  }
}

export function isMuteActiveUntil(mutedUntil?: string | null): boolean {
  if (!mutedUntil) return false;
  if (mutedUntil === 'forever') return true;
  const ts = new Date(mutedUntil).getTime();
  return Number.isFinite(ts) && ts > Date.now();
}

export function shouldPlaySoundForEvent(options: {
  prefs?: NotificationPreferenceDoc | null;
  muteSettings?: MessageMuteSetting[];
  conversationId?: string;
  senderUid?: string;
  category?: MessengerCenterCategory;
  isBlockedSender?: boolean;
}): boolean {
  const { prefs, muteSettings = [], conversationId, senderUid, category, isBlockedSender } = options;
  if (isBlockedSender) return false;
  if (prefs) {
    if (prefs.soundEnabled === false) return false;
    if (prefs.muteAll) {
      if (!prefs.muteAllUntil || isMuteActiveUntil(prefs.muteAllUntil)) {
        return false;
      }
    }
    if (category && prefs.categorySoundEnabled && prefs.categorySoundEnabled[category] === false) {
      return false;
    }
  }

  for (const m of muteSettings) {
    if (!m.muted) continue;
    if (m.mutedUntil && !isMuteActiveUntil(m.mutedUntil)) continue;
    if (conversationId && m.targetType === 'conversation' && m.targetId === conversationId) {
      return false;
    }
    if (senderUid && m.targetType === 'user' && m.targetId === senderUid) {
      return false;
    }
  }

  return true;
}
