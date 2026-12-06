"""Verified phrase boundaries for the base MIDI, and a compact view of the active take."""
import json
import re
from collections import Counter
from pathlib import Path

from splice import parse_part, sounding_notes
from text_to_midi.parser import parse_duration


def source_map(path, base):
    names = [track.name for track in base.tracks[1:]]
    rows = []
    for line in Path(path).read_text().splitlines():
        s = line.strip()
        s = s if s.startswith(';#') else s.split(';', 1)[0].strip()
        if s:
            rows.append(s)
    first = next((i for i, line in enumerate(rows) if line.startswith('phrase ')), len(rows))
    while first and rows[first - 1].startswith(';#'):
        first -= 1
    header = rows[:first]
    if ('@tempo 120' not in header or f'@ppq {base.ticks_per_beat}' not in header
            or [s[1:-1] for s in header if re.fullmatch(r'\[.+\]', s)] != names):
        raise ValueError('Phrase source has a different clock or track layout from the original MIDI.')

    ppq = base.ticks_per_beat
    spans, parts, cursor = [], {}, 0
    comments = []
    notes = {name: [] for name in names}
    tied = {name: {} for name in names}

    def finish():
        span = spans[-1]
        if parts.keys() != notes.keys():
            raise ValueError(f"Missing phrase parts in {span['name']}.")
        for name, body in parts.items():
            end, tied[name] = parse_part(body, ppq, span['startTick'], notes[name], tied[name])
            if end != span['endTick']:
                raise ValueError(f"Wrong part length in {span['name']}: {name}.")

    for row in rows[first:]:
        if row.startswith(';#'):
            if comment := row[2:].strip():
                comments.append(comment)
        elif m := re.fullmatch(r'phrase ([a-zA-Z0-9][a-zA-Z0-9-]{0,79}) length=(.+)', row):
            if spans:
                finish()
            size = sum(parse_duration(token, ppq) for token in m[2].split())
            span = {'name': m[1], 'startTick': cursor, 'endTick': cursor + size}
            if comments:
                span['referenceNotes'] = comments
            spans.append(span)
            cursor += size
            parts, comments = {}, []
        elif row == 'mood:' or row.startswith(('start ', 'mid ')):
            continue  # Use the current take's actual curve, not stale annotations in the seed.
        else:
            name, sep, body = row.partition(':')
            if not spans or not sep or name not in names or name in parts:
                raise ValueError('Invalid or duplicate part in phrase source.')
            parts[name] = body
    if not spans:
        raise ValueError('No phrases found in phrase source.')
    finish()
    if cursor != score_end(base) or any(tied.values()):
        raise ValueError('Phrase source does not cover the full original score.')
    for track in base.tracks[1:]:
        expected = Counter((a, b, pitch, v) for a, b, _, pitch, v in sounding_notes(track))
        actual = Counter((n.start, n.end, n.pitch, n.velocity) for n in notes[track.name])
        if expected != actual:
            raise ValueError(f'Phrase source note timings or velocities differ from the MIDI: {track.name}.')
    return spans


def preferred_source(paths, base):
    errors = []
    for path in paths:
        try:
            return source_map(path, base)
        except (ValueError, OSError) as err:
            errors.append(str(err))
    raise ValueError('; '.join(errors))


def score_end(base):
    return max(sum(msg.time for msg in track) for track in base.tracks)


def read_map(path, base):
    spans = json.loads(Path(path).read_text())
    limit, previous = score_end(base), 0
    if not isinstance(spans, list):
        raise ValueError('Invalid take phrase map.')
    for span in spans:
        if (not isinstance(span, dict) or not isinstance(span.get('name'), str)
                or type(span.get('startTick')) is not int or type(span.get('endTick')) is not int
                or not previous <= span['startTick'] < span['endTick'] <= limit
                or not isinstance(span.get('referenceNotes', []), list)
                or any(not isinstance(n, str) for n in span.get('referenceNotes', []))):
            raise ValueError('Invalid or overlapping take phrases.')
        previous = span['endTick']
    return spans


def context_for(spans, start, end):
    hits = [i for i, p in enumerate(spans) if p['startTick'] < end and start < p['endTick']]
    if not hits:
        return []
    cursor = start
    for i in hits:
        if spans[i]['startTick'] > cursor:
            return []  # Do not substitute a partial map for the full event view.
        cursor = spans[i]['endTick']
    if cursor < end:
        return []
    first, last = hits[0], hits[-1]
    if first > 0 and spans[first - 1]['endTick'] == spans[first]['startTick']:
        first -= 1
    if last + 1 < len(spans) and spans[last]['endTick'] == spans[last + 1]['startTick']:
        last += 1
    return spans[first:last + 1]


def duration_tokens(ticks, ppq):
    """Compact exact spellings; return None rather than rounding a MIDI edge."""
    if ticks == 0:
        return []
    for base in 'whqest':
        for suffix in ('', '.', '3'):
            token = base + suffix
            if parse_duration(token, ppq) == ticks:
                return [token]
    if ticks % (ppq // 8):
        return None
    tokens = []
    for token in 'whqest':
        count, ticks = divmod(ticks, parse_duration(token, ppq))
        tokens.extend([token] * count)
    return tokens


def describe_part(track, size, ppq):
    """Use text for serial note groups; keep exact events for genuine polyphony."""
    events = sorted([*track.get('editable', []), *track.get('crossing', [])])
    fallback = {'id': track['id'], 'events': events}
    carry_in = []
    tokens, cursor = [], 0
    for onset, duration, velocity, pitches in events:
        a, b = max(0, onset), min(size, onset + duration)
        gap = duration_tokens(a - cursor, ppq) if a >= cursor else None
        span = duration_tokens(b - a, ppq)
        if gap is None or not span:
            return fallback
        if onset < 0:
            carry_in.extend(pitches.split())
        pitch = f'({pitches})' if ' ' in pitches else pitches
        tokens.extend(f'r {d}' for d in gap)
        for i, d in enumerate(span):
            tie = i + 1 < len(span) or onset + duration > size
            v = f' v{velocity}' if i == 0 and velocity != 80 else ''
            tokens.append(f'{pitch} {d}{"~" if tie else ""}{v}')
        cursor = b
    trailing = duration_tokens(size - cursor, ppq)
    if trailing is None:
        return fallback
    tokens.extend(f'r {d}' for d in trailing)
    return {'id': track['id'], 'body': ' '.join(tokens), **({'carryIn': carry_in} if carry_in else {})}