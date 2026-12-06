"""Present the current passage and two bars of context on either side to the revision agent."""
import json
import sys
from collections import defaultdict

import mido

from splice import absolute, note_pairs


def inspect(base, start, end, context=None):
    if base.ticks_per_beat != 480:
        raise ValueError('Revise requires a 480 PPQ score.')
    tempos = [(tick, msg.tempo) for track in base.tracks for tick, msg in absolute(track)
              if msg.type == 'set_tempo']
    if tempos != [(0, 500000)]:
        raise ValueError('Revise requires a constant 120 BPM score.')

    context = base.ticks_per_beat * 8 if context is None else context
    tracks = []
    for track in base.tracks[1:]:
        events = list(absolute(track))
        setup = next((msg for _, msg in events if msg.type == 'program_change'), None)
        groups = defaultdict(list)
        protected = set()
        for on, off in note_pairs(events):
            a, msg = events[on]
            b = events[off][0]
            if b <= start - context or a >= end + context:
                continue
            if start <= a < end and b <= end:
                section = 'editable'
            elif a < end and start < b:
                section = 'crossing'
                protected.add((max(a, start) - start, min(b, end) - start))
            else:
                section = 'before' if b <= start else 'after'
            pitch = 'C C# D Eb E F F# G Ab A Bb B'.split()[msg.note % 12] + str(msg.note // 12 - 1)
            groups[section, a - start, b - a, msg.velocity].append(pitch)

        notes = defaultdict(list)
        for (section, onset, duration, velocity), pitches in groups.items():
            notes[section].append([onset, duration, velocity, ' '.join(pitches)])
        notes = {section: sorted(chords) for section, chords in notes.items()}
        tracks.append({'id': track.name, 'program': setup.program if setup else None,
                       'channel': setup.channel if setup else None,
                       'reserved': sorted(protected), **notes})

    return {'ppq': base.ticks_per_beat, 'bpm': 120, 'lengthTicks': end - start,
            'tracks': tracks}


if __name__ == '__main__':
    path, start, end, *context = sys.argv[1:]
    print(json.dumps(inspect(mido.MidiFile(path), int(start), int(end), *(int(t) for t in context)), separators=(',', ':')))
