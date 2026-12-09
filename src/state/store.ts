import { create } from 'zustand';
import { TEMPO } from '../config/mappings';
import {
  acceptAllSuggestions, acceptSuggestion, addVariation, setDuration, setSegmentLocked, stepVariation,
} from '../model/edits';
import type { ProjectFile } from '../model/project';
import { violatesLocks } from '../model/segments';
import type { LayerName, MarkerType, Mood, ProjectDoc, Settings, Suggestion } from '../model/types';
import { MOOD_NAMES, blankDoc, clamp, defaultSettings } from '../model/types';
import type { History } from './history';
import { commit, initHistory, redo, undo } from './history';

export type Selection = { kind: 'point' | 'marker' | 'region'; id: string } | null;

type LoadedVideo = { url: string; name: string; file?: File };

export interface Thumb {
  t: number;
  url: string;
}

export interface AnalysisState {
  status: 'idle' | 'running' | 'done' | 'error';
  progress: number;
  message?: string;
}

interface AppState {
  history: History<ProjectDoc>;
  /** Document as it was when the current drag started; set while a drag is in progress. */
  gestureBase: ProjectDoc | null;
  settings: Settings;

  video: LoadedVideo | null;
  /** Video file name recorded in a loaded project, until the user re-selects it. */
  expectedVideoName: string | null;
  videoMuted: boolean;
  thumbs: Thumb[];
  cuts: number[];
  analysis: AnalysisState;
  suggestions: Suggestion[];

  zoom: number;
  markerTool: MarkerType;
  curveTool: 'edit' | 'draw' | 'mood';
  moodTool: Mood;
  /** Custom moods made this session (ones already used in the project are shown too). */
  customMoods: Mood[];
  /** The 5 moods shown as toolbar chips; the rest are in the "More" menu. Starts as the built-ins. */
  moodSlots: Mood[];
  selection: Selection;
  notice: { text: string; id: number } | null;

  /** Apply an edit. Returns false if it changed nothing or was blocked by a lock. */
  edit: (fn: (doc: ProjectDoc) => ProjectDoc) => boolean;
  beginGesture: () => void;
  endGesture: () => void;
  undo: () => void;
  redo: () => void;

  setLocked: (key: string, locked: boolean) => void;
  newVariation: (key: string) => void;
  stepVariation: (key: string, delta: number) => void;

  setTempo: (tempo: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: (layer: LayerName) => void;
  setUserDuration: (seconds: number) => void;

  setVideo: (video: LoadedVideo | null) => void;
  setVideoDuration: (seconds: number, fixed?: boolean) => void;
  setVideoMuted: (muted: boolean) => void;
  setAnalysis: (a: AnalysisState) => void;
  setDraft: (thumbs: Thumb[], cuts: number[], suggestions: Suggestion[]) => void;

  acceptSuggestion: (id: string) => void;
  dismissSuggestion: (id: string) => void;
  acceptAll: () => void;
  dismissAll: () => void;

  loadProject: (file: ProjectFile) => void;
  newProject: () => void;

  set: (patch: Partial<Pick<AppState, 'zoom' | 'markerTool' | 'curveTool' | 'moodTool' | 'selection'>>) => void;
  notify: (text: string) => void;
  /** Add a custom mood (replacing one with the same name) and pick it as the mood tool. */
  addCustomMood: (mood: Mood) => void;
  /** Pick a mood to paint with. */
  pickMood: (mood: Mood) => void;
  /** Put a mood in toolbar slot i (swapping places if it is already in another slot). */
  setMoodSlot: (i: number, mood: Mood) => void;
  /** Forget a custom mood made this session (the toolbar only offers this when the project does not use it). */
  removeCustomMood: (mood: Mood) => void;
}

let noticeId = 0;
const LOCKED_MSG = 'That segment is locked. Unlock it to change it.';

export const useStore = create<AppState>((set, get) => ({
  history: initHistory(blankDoc(30, Math.floor(Math.random() * 1e9))),
  gestureBase: null,
  settings: defaultSettings(),

  video: null,
  expectedVideoName: null,
  videoMuted: true,
  thumbs: [],
  cuts: [],
  analysis: { status: 'idle', progress: 0 },
  suggestions: [],

  zoom: 1,
  markerTool: 'accent',
  curveTool: 'edit',
  moodTool: 'tense',
  customMoods: [],
  moodSlots: [...MOOD_NAMES],
  selection: null,
  notice: null,

  edit: (fn) => {
    const { history, gestureBase } = get();
    const before = history.present;
    const after = fn(before);
    if (after === before) return false;
    if (violatesLocks(before, after)) {
      get().notify(LOCKED_MSG);
      return false;
    }
    // During a drag the document changes live but history is written once, at the end.
    set({ history: gestureBase ? { ...history, present: after } : commit(history, after) });
    return true;
  },
  beginGesture: () => set({ gestureBase: get().history.present }),
  endGesture: () => {
    const { history, gestureBase } = get();
    if (!gestureBase) return;
    set({ gestureBase: null, history: commit(history, history.present, gestureBase) });
  },
  undo: () => set((s) => ({ history: undo(s.history), gestureBase: null, selection: null })),
  redo: () => set((s) => ({ history: redo(s.history), gestureBase: null, selection: null })),

  // Locking is the one edit that is allowed to touch a locked segment.
  setLocked: (key, locked) => set((s) => ({ history: commit(s.history, setSegmentLocked(s.history.present, key, locked)) })),
  newVariation: (key) => {
    get().edit((doc) => addVariation(doc, key, Math.floor(Math.random() * 4294967296)));
  },
  stepVariation: (key, delta) => {
    get().edit((doc) => stepVariation(doc, key, delta));
  },

  setTempo: (tempo) => set((s) => ({ settings: { ...s.settings, tempo: clamp(Math.round(tempo), TEMPO.min, TEMPO.max) } })),
  setVolume: (volume) => set((s) => ({ settings: { ...s.settings, volume: clamp(volume, 0, 1) } })),
  toggleMute: (layer) =>
    set((s) => ({ settings: { ...s.settings, mutes: { ...s.settings.mutes, [layer]: !s.settings.mutes[layer] } } })),
  setUserDuration: (seconds) => {
    if (get().video) return;
    get().edit((doc) => setDuration(doc, seconds));
  },

  setVideo: (video) => {
    const old = get().video;
    if (old && old.url !== video?.url) URL.revokeObjectURL(old.url);
    set({
      video,
      expectedVideoName: video ? null : get().expectedVideoName,
      thumbs: [],
      cuts: [],
      suggestions: [],
      analysis: { status: 'idle', progress: 0 },
    });
  },
  // The video dictates the timeline length. This is not an undo step: undoing
  // it would leave a timeline that no longer matches the clip.
  setVideoDuration: (seconds, fixed = false) => {
    const { history } = get();
    if (Math.abs(history.present.duration - seconds) < 0.01) return;
    const doc = fixed ? { ...history.present, duration: seconds } : setDuration(history.present, seconds);
    set({ history: initHistory(doc), gestureBase: null });
  },
  setVideoMuted: (videoMuted) => set({ videoMuted }),
  setAnalysis: (analysis) => set({ analysis }),
  setDraft: (thumbs, cuts, suggestions) => set({ thumbs, cuts, suggestions }),

  acceptSuggestion: (id) => {
    const s = get().suggestions.find((x) => x.id === id);
    if (!s) return;
    const before = get().history.present;
    const ok = get().edit((doc) => acceptSuggestion(doc, s));
    // If nothing changed (e.g. a point already sits there) the suggestion is spent; if a lock blocked it, keep it.
    if (ok || acceptSuggestion(before, s) === before) set({ suggestions: get().suggestions.filter((x) => x.id !== id) });
  },
  dismissSuggestion: (id) => set((s) => ({ suggestions: s.suggestions.filter((x) => x.id !== id) })),
  acceptAll: () => {
    const { suggestions } = get();
    if (!suggestions.length) return;
    get().edit((doc) => acceptAllSuggestions(doc, suggestions));
    set({ suggestions: [] });
  },
  dismissAll: () => set({ suggestions: [] }),

  loadProject: (file) => {
    get().setVideo(null);
    set({
      history: initHistory(file.doc),
      gestureBase: null,
      settings: file.settings,
      expectedVideoName: file.videoName,
      selection: null,
    });
  },
  newProject: () => {
    get().setVideo(null);
    set({
      history: initHistory(blankDoc(30, Math.floor(Math.random() * 1e9))),
      gestureBase: null,
      settings: defaultSettings(),
      expectedVideoName: null,
      selection: null,
    });
  },

  set: (patch) => set(patch),
  notify: (text) => {
    noticeId += 1;
    set({ notice: { text, id: noticeId } });
  },
  addCustomMood: (mood) => {
    const name = mood.split('@')[0].toLowerCase();
    const others = get().customMoods.filter((m) => m.split('@')[0].toLowerCase() !== name);
    const old = get().customMoods.find((m) => m.split('@')[0].toLowerCase() === name);
    set({
      customMoods: [...others, mood],
      moodSlots: get().moodSlots.map((m) => (m === old ? mood : m)),
    });
    get().pickMood(mood);
  },
  pickMood: (mood) => set({ moodTool: mood, curveTool: 'mood' }),
  setMoodSlot: (i, mood) =>
    set((s) => {
      const slots = [...s.moodSlots];
      const j = slots.indexOf(mood);
      if (j >= 0) slots[j] = slots[i];
      slots[i] = mood;
      return { moodSlots: slots };
    }),
  removeCustomMood: (mood) =>
    set((s) => {
      // a removed mood's slot gets back the first built-in that is not on the toolbar
      const free = MOOD_NAMES.filter((m) => !s.moodSlots.includes(m));
      return {
        customMoods: s.customMoods.filter((m) => m !== mood),
        moodSlots: s.moodSlots.map((m) => (m === mood ? free.shift()! : m)),
        moodTool: s.moodTool === mood ? s.history.present.defaultMood : s.moodTool,
      };
    }),
}));

// A hot-swapped store would be empty while the old components kept the old one: reload instead.
if (import.meta.hot) import.meta.hot.dispose(() => window.location.reload());

export const useDoc = () => useStore((s) => s.history.present);
export const getDoc = () => useStore.getState().history.present;
