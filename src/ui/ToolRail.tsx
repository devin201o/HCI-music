import BrushIcon from '@mui/icons-material/Brush';
import DrawIcon from '@mui/icons-material/Draw';
import TimelineIcon from '@mui/icons-material/Timeline';
import VideoFileIcon from '@mui/icons-material/VideoFile';
import type { ReactNode } from 'react';
import { moodConfig } from '../config/moodSpace';
import { useStore } from '../state/store';
import { pickVideo } from './loadVideo';

type CurveTool = 'edit' | 'draw' | 'mood';

/** Vertical button menu on the left: video loading and the intensity-lane tools. */
export function ToolRail() {
  const hasVideo = useStore((s) => !!s.video);
  const curveTool = useStore((s) => s.curveTool);
  const moodTool = useStore((s) => s.moodTool);
  const store = useStore.getState;

  const tools: { id: CurveTool; icon: ReactNode; label: string; hint: string; color?: string }[] = [
    { id: 'edit', icon: <TimelineIcon fontSize="inherit" />, label: 'Points', hint: 'Click the intensity lane to add a point, drag to move, double-click to delete' },
    { id: 'draw', icon: <DrawIcon fontSize="inherit" />, label: 'Draw', hint: 'Draw the intensity curve freehand; the stroke is simplified into points' },
    {
      id: 'mood',
      icon: <BrushIcon fontSize="inherit" />,
      label: 'Paint mood',
      hint: `Drag across the intensity lane to paint ${moodConfig(moodTool).label.toLowerCase()} (pick the mood in the toolbar); drag a mood's edges to resize it`,
      color: moodConfig(moodTool).color,
    },
  ];

  return (
    <nav className="tool-rail" aria-label="Tools">
      <div className="rail-inner">
      <button className="rail-btn" onClick={pickVideo} title={hasVideo ? 'Replace the current video' : 'Load a video clip to score'}>
        <span className="rail-icon"><VideoFileIcon fontSize="inherit" /></span>
        {hasVideo ? 'Change video' : 'Load video'}
      </button>
      <div className="rail-sep" />
      <span className="rail-label">Curve</span>
      {tools.map((t) => (
        <button
          key={t.id}
          className={`rail-btn chip${curveTool === t.id ? ' active' : ''}`}
          style={t.color ? { ['--chip' as string]: t.color } : undefined}
          aria-pressed={curveTool === t.id}
          title={t.hint}
          onClick={() => store().set({ curveTool: t.id })}
        >
          <span className="rail-icon">{t.icon}</span>
          {t.label}
        </button>
      ))}
      </div>
    </nav>
  );
}
