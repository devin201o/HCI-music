export type TranscriptRow =
  | { id: string; kind: 'paint' | 'agent'; text: string }
  | { id: string; kind: 'call'; name: string; args: string; interrupted?: boolean }
  | { id: string; kind: 'result'; callId: string; name: string; text: string; failed: boolean };

export interface TranscriptFrame {
  // A new connection replaces the recent history; subsequent frames append committed rows.
  reset?: boolean;
  earlier?: boolean;
  entries: TranscriptRow[];
  draft?: TranscriptRow[];
  busy?: boolean;
  tools?: { id: string; status: 'pending' | 'running' | 'sleeping' | 'waiting' | 'done'; output?: string }[];
  unavailable?: boolean;
  ended?: boolean;
}
