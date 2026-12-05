export type VoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export const AVAILABLE_VOICES: { id: VoiceName; label: string; tone: string }[] = [
  { id: 'Kore', label: 'Kore', tone: 'Clara y equilibrada' },
  { id: 'Puck', label: 'Puck', tone: 'Expresiva y ágil' },
  { id: 'Charon', label: 'Charon', tone: 'Grave y pausada' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Firme y directa' },
  { id: 'Zephyr', label: 'Zephyr', tone: 'Cálida y natural' },
];

export const SPEED_OPTIONS = [0.5, 0.6, 0.75, 0.85, 1, 1.1, 1.25] as const;
export type SpeedRate = (typeof SPEED_OPTIONS)[number];

export type AudioMode =
  | 'all'
  | 'user_individual'
  | 'user_combined'
  | 'reduced_narrative';

export type ParticipantColorKey =
  | 'indigo'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'sky'
  | 'violet';

export interface Participant {
  id: string;
  name: string;
  colorKey: ParticipantColorKey;
  voice: VoiceName;
  styleHint?: string;
  isUser: boolean;
}

export type ScriptItemType = 'spoken' | 'marker' | 'non_script';

export type BracketMode = 'script' | 'markers';

export interface ScriptItem {
  id: string;
  order: number;
  type: ScriptItemType;
  participantId: string | null;
  text: string;
  markerLabel?: string;
}

export interface AnalyzedScriptCandidate {
  tempId: string;
  title: string;
  sourceFormat: ScriptSourceFormat;
  rawText: string;
  participants: Participant[];
  items: ScriptItem[];
}

export interface AnalyzeDocumentResult {
  suggestedDocumentTitle: string;
  sourceFormat: ScriptSourceFormat;
  rawText: string;
  analysisMethod: 'structural' | 'ai';
  scripts: AnalyzedScriptCandidate[];
  warning?: string;
}

export type ReducedScope =
  | 'user_only'
  | 'full_reduced'
  | 'user_full_others_reduced';

export type ReducedLevel = 'light' | 'balanced' | 'essential';

export interface ReducedNarrativeConfig {
  scope: ReducedScope;
  level: ReducedLevel;
  preserveMarkers: boolean;
  items: ScriptItem[];
  lastGeneratedAt?: string;
}

export type ScriptSourceFormat = 'pdf' | 'docx' | 'txt' | 'md' | 'paste' | 'demo';

export interface ScriptDocument {
  id: string;
  title: string;
  sourceFormat: ScriptSourceFormat;
  rawText: string;
  participants: Participant[];
  items: ScriptItem[];
  reducedNarrative: ReducedNarrativeConfig;
  generatedAudio?: Record<string, AudioGenerationResult>;
  createdAt: string;
  updatedAt: string;
}

export interface SubPhraseTiming {
  index: number;
  text: string;
  startTime: number;
  endTime: number;
}

export interface TimelineSegment {
  id: string;
  itemId: string;
  type: ScriptItemType;
  participantId: string | null;
  participantName: string | null;
  isUser: boolean;
  text: string;
  appliedSpeed: number;
  startTime: number;
  endTime: number;
  subPhrases: SubPhraseTiming[];
}

export type AudioEnginePreference =
  | 'auto'
  | 'gemini_tts'
  | 'gemini_live'
  | 'browser';

export type ServerAudioEngine = 'gemini_tts' | 'gemini_live';

export type AudioEngineUsed = 'gemini_tts' | 'gemini_live' | 'browser';

export interface GeneratedAudioTrack {
  trackId: string;
  title: string;
  itemId?: string;
  audioUrl: string;
  duration: number;
  segments: TimelineSegment[];
}

export interface AudioGenerationResult {
  scriptId: string;
  mode: AudioMode;
  speed: SpeedRate;
  engineUsed: AudioEngineUsed;
  fallbackReason?: string;
  tracks: GeneratedAudioTrack[];
  generatedAt: string;
  /**
   * Fingerprint of the script content this audio was built from. When the script is
   * edited afterwards the studio warns that the saved audio may be outdated.
   */
  sourceSignature?: string;
}

