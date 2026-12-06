"""Present the current passage and two bars of context on either side to the revision agent."""
import argparse
import json
from collections import defaultdict

import mido

from phrase_score import context_for, describe_part, preferred_source, read_map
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


def with_phrases(result, base, start, end, sources=None, map_path=None):
    try:
        spans = preferred_source(sources, base) if sources else read_map(map_path, base)
    except (ValueError, OSError) as err:
        result['phraseWarning'] = str(err)
        return result
    result['phraseMap'] = spans
    blocks = []
    for span in context_for(spans, start, end):
        left, right = span['startTick'], span['endTick']
        score = inspect(base, left, right, 0)
        parts = [describe_part(track, right - left, score['ppq']) for track in score['tracks']]
        blocks.append({**span, 'parts': parts, 'readOnly': right <= start or left >= end})
    if blocks and len(json.dumps(blocks)) <= 60_000:
        result['phraseContext'] = blocks
        for track in result['tracks']:
            for section in ('editable', 'before', 'after'):
                track.pop(section, None)  # Blocks carry the notes; keep exact crossing and reserved events.
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('midi')
    parser.add_argument('start', type=int)
    parser.add_argument('end', type=int)
    parser.add_argument('context', type=int, nargs='?')
    phrase = parser.add_mutually_exclusive_group()
    phrase.add_argument('--phrase-source', action='append')
    phrase.add_argument('--phrase-map')
    args = parser.parse_args()
    base = mido.MidiFile(args.midi)
    result = inspect(base, args.start, args.end, args.context)
    if args.phrase_source or args.phrase_map:
        result = with_phrases(result, base, args.start, args.end, args.phrase_source, args.phrase_map)
    print(json.dumps(result, separators=(',', ':')))
