"""Replace compact note bodies in a copy of a type-1 score, using absolute MIDI ticks."""
from __future__ import annotations

import argparse
import copy
import json
import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

import mido
from text_to_midi.parser import parse_duration, parse_pitch


@dataclass
class Note:
    start: int
    end: int
    pitch: int
    velocity: int


def parse_part(body: str, ppq: int, cursor: int, notes: list[Note], tied: dict[int, Note]):
    """Small, strict subset of v2: no headers, controller messages or implicit padding."""
    if not isinstance(body, str):
        raise ValueError('body must be compact notation text')
    tokens = iter(re.findall(r'[()]|[^\s()]+', body))
    token = next(tokens, None)
    while token is not None:
        if token == '(':
            pitches = []
            for token in tokens:
                if token == ')':
                    break
                pitches.append(parse_pitch(token))
            else:
                raise ValueError('unterminated chord')
            if not pitches or len(set(pitches)) != len(pitches):
                raise ValueError('chord needs distinct pitches')
        else:
            pitches = [] if token.lower() == 'r' else [parse_pitch(token)]
        duration = next(tokens, '')
        tie = duration.endswith('~')
        end = cursor + parse_duration(duration.removesuffix('~'), ppq)
        token = next(tokens, None)
        velocity = 80
        if token and re.fullmatch(r'v[0-9]{1,3}', token):
            velocity = int(token[1:])
            if not pitches or not 1 <= velocity <= 127:
                raise ValueError('velocity must describe a sounding attack (1–127)')
            token = next(tokens, None)
        if token == '~':
            tie = True
            token = next(tokens, None)
        if (tie and not pitches) or (tied and tied.keys().isdisjoint(pitches)):
            raise ValueError('tie needs an adjacent matching pitch')
        chord = {}
        for pitch in pitches:
            if pitch in tied:
                note = tied[pitch]
                note.end = end
            else:
                note = Note(cursor, end, pitch, velocity)
                notes.append(note)
            chord[pitch] = note
        tied = chord if tie else {}
        cursor = end  # Explicit rests count, including silence after the final release.
    return cursor, tied


def parse_body(body: str | list[str], ppq: int, length: int, phrase_lengths: list[int] | None = None) -> list[Note]:
    notes: list[Note] = []
    tied: dict[int, Note] = {}
    cursor = 0
    if phrase_lengths is None:
        cursor, tied = parse_part(body, ppq, cursor, notes, tied)
        if not tied and cursor != length:
            raise ValueError(f'body occupies {cursor} ticks; expected {length}')
    else:
        if not isinstance(body, list) or len(body) != len(phrase_lengths):
            raise ValueError('expected one body per phrase')
        for i, (part, size) in enumerate(zip(body, phrase_lengths), 1):
            start = cursor
            cursor, tied = parse_part(part, ppq, cursor, notes, tied)
            if cursor - start != size:
                raise ValueError(f'phrase {i} body occupies {cursor - start} ticks; expected {size}')
    if tied:
        raise ValueError('tie extends past the patch')
    return notes


def absolute(track):
    tick = 0
    for msg in track:
        tick += msg.time
        yield tick, msg


def note_pairs(events):
    """Indices, not just times: an attack at the same tick as a release is distinct."""
    active = {}
    for i, (_, msg) in enumerate(events):
        if msg.type not in ('note_on', 'note_off'):
            continue
        key = (msg.channel, msg.note)
        if msg.type == 'note_on' and msg.velocity:
            if key in active:
                raise ValueError('ambiguous overlapping attacks on the same pitch')
            active[key] = i
        elif key in active:
            yield active.pop(key), i
        else:
            raise ValueError('unmatched note release')
    if active:
        raise ValueError('unterminated source note')


def replace_track(track, start, end, notes):
    events = list(absolute(track))
    channels = {msg.channel for _, msg in events if hasattr(msg, 'channel')}
    if len(channels) != 1:
        raise ValueError('expected one instrument channel')
    channel = channels.pop()
    remove = set()
    reserved = set()
    for on, off in note_pairs(events):
        a, b = events[on][0], events[off][0]
        if start <= a < end and b <= end:
            remove.update((on, off))
        elif a < end and start < b:
            reserved.add((a, b))

    # Stable order for all retained messages, even at a shared tick. Place new
    # releases before retained attacks and new attacks after retained setup/releases.
    merged = [(tick, 1, msg) for i, (tick, msg) in enumerate(events)
              if i not in remove and msg.type != 'end_of_track']
    for note in notes:
        a, b = start + note.start, start + note.end
        if any(a < right and left < b for left, right in reserved):
            raise ValueError(f'note at [{a}, {b}) overlaps a protected boundary note')
        merged.append((a, 2, mido.Message('note_on', channel=channel, note=note.pitch, velocity=note.velocity)))
        merged.append((b, 0, mido.Message('note_off', channel=channel, note=note.pitch, velocity=0)))
    result = mido.MidiTrack()
    prev = 0
    for tick, _, msg in sorted(merged, key=lambda event: event[:2]):
        result.append(msg.copy(time=tick - prev))
        prev = tick
    # A track may have gone silent before the edit. Keep its old end marker
    # unless a new note actually requires a later one; never shorten the score.
    result.append(mido.MetaMessage('end_of_track', time=max(0, events[-1][0] - prev)))
    return result


def splice(base: mido.MidiFile, patch: dict) -> mido.MidiFile:
    if base.type != 1:
        raise ValueError('expected a type-1 score with a conductor track')
    if not isinstance(patch, dict) or patch.keys() - {'phraseLengths'} != {'startTick', 'endTick', 'tracks'}:
        raise ValueError('expected startTick, endTick, tracks and optional phraseLengths')
    start, end, bodies = patch['startTick'], patch['endTick'], patch['tracks']
    last = max((sum(msg.time for msg in track) for track in base.tracks), default=0)
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= last:
        raise ValueError(f'expected an integer tick interval within [0, {last}]')
    phrase_lengths = patch.get('phraseLengths')
    if 'phraseLengths' in patch and (not isinstance(phrase_lengths, list) or not phrase_lengths
                                     or any(type(size) is not int or size <= 0 for size in phrase_lengths)
                                     or sum(phrase_lengths) != end - start):
        raise ValueError('phrase lengths must be positive ticks and sum to the patch length')
    if not isinstance(bodies, dict) or not bodies:
        raise ValueError('expected at least one track body')
    ids = {t.name: i for i, t in enumerate(base.tracks[1:], 1)}
    if '' in ids or len(ids) != len(base.tracks) - 1:
        raise ValueError('instrument tracks need unique names')
    candidate = copy.deepcopy(base)
    for name, body in bodies.items():
        if name not in ids:
            raise ValueError(f'unknown instrument track: {name!r}')
        try:
            notes = parse_body(body, base.ticks_per_beat, end - start, phrase_lengths)
            candidate.tracks[ids[name]] = replace_track(base.tracks[ids[name]], start, end, notes)
        except ValueError as e:
            raise ValueError(f'{name}: {e}') from e
    # mido caches the merged playback track if the caller previously read .length.
    del candidate.merged_track
    return candidate


def sounding_notes(track):
    events = list(absolute(track))
    return sorted((events[on][0], events[off][0], msg.channel, msg.note, msg.velocity)
                  for on, off in note_pairs(events) for msg in [events[on][1]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--require-change', action='store_true')
    for arg in ('base', 'patch', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()

    def unique_keys(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError('duplicate keys in patch JSON')
        return obj

    try:
        base = mido.MidiFile(args.base)
        patch = json.loads(args.patch.read_text(), object_pairs_hook=unique_keys)
        try:
            result = splice(base, patch)
            if args.require_change and all(sounding_notes(before) == sounding_notes(after)
                                           for before, after in zip(base.tracks, result.tracks)):
                raise ValueError('Patch did not change any sounding notes.')
        except ValueError as e:
            parser.exit(2, str(e) + '\n')
        buffer = BytesIO()
        result.save(file=buffer)
        with args.output.open('xb') as f:  # Never replace a parent or existing take.
            f.write(buffer.getbuffer())
    except (ValueError, OSError) as e:
        parser.exit(1, f'{parser.prog}: {e}\n')


if __name__ == '__main__':
    main()
