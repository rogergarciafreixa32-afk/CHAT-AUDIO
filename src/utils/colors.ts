import type { ParticipantColorKey } from '../shared/types';

export interface ParticipantStyle {
  avatarBg: string;
  avatarText: string;
  cardBg: string;
  cardBorder: string;
  nameText: string;
}

const STYLES: Record<ParticipantColorKey, ParticipantStyle> = {
  indigo: {
    avatarBg: 'bg-indigo-600',
    avatarText: 'text-white',
    cardBg: 'bg-indigo-50/75',
    cardBorder: 'border-indigo-200',
    nameText: 'text-indigo-800',
  },
  emerald: {
    avatarBg: 'bg-emerald-700',
    avatarText: 'text-white',
    cardBg: 'bg-emerald-50/50',
    cardBorder: 'border-emerald-200',
    nameText: 'text-emerald-800',
  },
  amber: {
    avatarBg: 'bg-amber-700',
    avatarText: 'text-white',
    cardBg: 'bg-amber-50/50',
    cardBorder: 'border-amber-200',
    nameText: 'text-amber-800',
  },
  rose: {
    avatarBg: 'bg-rose-700',
    avatarText: 'text-white',
    cardBg: 'bg-rose-50/50',
    cardBorder: 'border-rose-200',
    nameText: 'text-rose-800',
  },
  sky: {
    avatarBg: 'bg-sky-700',
    avatarText: 'text-white',
    cardBg: 'bg-sky-50/50',
    cardBorder: 'border-sky-200',
    nameText: 'text-sky-800',
  },
  violet: {
    avatarBg: 'bg-violet-700',
    avatarText: 'text-white',
    cardBg: 'bg-violet-50/50',
    cardBorder: 'border-violet-200',
    nameText: 'text-violet-800',
  },
};

export function getParticipantStyle(
  colorKey: ParticipantColorKey | undefined,
  isUser: boolean
): ParticipantStyle {
  if (isUser) {
    // User interventions always receive crisp high-intent Cobalt Indigo highlight across all modes
    return {
      avatarBg: 'bg-indigo-600',
      avatarText: 'text-white',
      cardBg: 'bg-indigo-50/85',
      cardBorder: 'border-indigo-300',
      nameText: 'text-indigo-900',
    };
  }
  const safeKey = colorKey === 'indigo' || !colorKey ? 'emerald' : colorKey;
  return STYLES[safeKey] ?? STYLES.emerald;
}
