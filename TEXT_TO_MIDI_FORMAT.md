# Text-to-MIDI v2 format reference

A compact, human- and LLM-readable representation of symbolic music used by
[potkolainen/text-to-midi](https://github.com/potkolainen/text-to-midi).
The format describes notes, rests, durations, velocities, instrumentation,
and track metadata. It supports conversion to and from Standard MIDI Files
(SMF), including multitrack Type 1 files.

This reference describes the notation independently of any composition,
analysis, transformation, or other task.

## Document structure

A document consists of a global header followed by one or more named tracks.
Each track contains metadata directives and a sequence of musical events.

```text
@tempo 90
@time 4/4
@key Am
@ppq 480

[Piano]
@channel 0
@program 0
@volume 100
@pan 64
(A3 C4 E4) h v65  (E3 G#3 B3 D4) h v75
(A3 C4 E4) w v55

[Cello]
@channel 1
@program 42
A2 w v60
A2 h v50  r h
```

Tracks have independent cursors on a shared musical timeline: their events
are simultaneous across tracks, not concatenated in document order.

## Global directives

| Directive | Meaning | Example |
| --- | --- | --- |
| `@tempo <BPM>` | Tempo in quarter-note beats per minute | `@tempo 90` |
| `@time <N>/<D>` | Time signature | `@time 6/8` |
| `@key <NAME>` | Key signature (optional) | `@key Am` |
| `@ppq <N>` | MIDI ticks per quarter note; default 480 | `@ppq 480` |

Key names use a pitch name with an optional accidental and an optional minor
suffix (`m`), for example `C`, `F#`, `Bbm`. A key signature is metadata,
not a prohibition on pitches outside that key.

## Track directives

A section begins with a unique bracketed track name, such as `[Piano]`.

| Directive | Meaning | Range / default |
| --- | --- | --- |
| `@channel <N>` | Zero-based MIDI channel | 0–15; channel 9 is GM percussion |
| `@program <N>` | Zero-based General MIDI program | 0–127 |
| `@volume <N>` | Track/channel volume (CC7) | 0–127; default 100 |
| `@pan <N>` | Stereo pan (CC10) | 0–127; centre 64 |

Each instrument normally has its own named track, with channel and program
specified. A track name is a label; the program number identifies the
General MIDI instrument. For example, 0 denotes acoustic grand piano,
42 cello, and 48 string ensemble 1. On channel 9, note numbers identify
percussion sounds under the General MIDI convention.

## Musical events

The music body is a whitespace-separated sequence of events. Newlines are
for readability and do not by themselves indicate measure boundaries.

| Form | Interpretation | Example |
| --- | --- | --- |
| `PITCH DUR` | One note | `C4 q` |
| `(PITCH PITCH ...) DUR` | Simultaneous pitches sharing a duration | `(D4 F4 A4) h` |
| `r DUR` | Rest | `r e` |
| `PITCH DUR vN` | Note with explicit velocity | `G4 q v90` |
| `(PITCH PITCH ...) DUR vN` | Chord with shared velocity | `(C4 E4 G4) q v72` |
| `PITCH DUR~ PITCH DUR` | Tied occurrences of the same pitch | `C4 q~ C4 q` |

Pitch notation follows scientific pitch notation: `C4` is middle C
(MIDI note 60). Sharps use `#`, flats use `b`, and the octave number
follows the pitch class (e.g. `F#3`, `Bb5`).

Velocity is an integer from 0 to 127, with 80 as the notation's default.
It is a MIDI note-event value, not a direct measurement of acoustic
loudness. A MIDI note-on velocity of zero conventionally represents note-off.

## Durations

Durations are expressed relative to a quarter note.

| Token | Note value | Quarter-note units |
| --- | --- | ---: |
| `w` | Whole | 4 |
| `h` | Half | 2 |
| `q` | Quarter | 1 |
| `e` | Eighth | 1/2 |
| `s` | Sixteenth | 1/4 |
| `t` | Thirty-second | 1/8 |

Modifiers:

- A trailing dot multiplies the base duration by 1.5: `q.` represents
  one and a half quarter notes.
- A numeric tuplet suffix denotes a tuplet: `q3` is a quarter-note
  triplet, lasting two thirds of a quarter note.
- A tie (`~`) extends a note into the next matching pitch without a new
  note attack.

A rest advances the cursor by its duration without playing a note. A chord
advances it once by the shared duration, irrespective of the number of pitches.

## Timing and alignment

Every track starts at musical position zero. For an untied note, chord,
or rest, the next event begins at the current cursor plus its duration.

For constant tempo and a cumulative position of `b` quarter-note units:

- MIDI tick position = `b × PPQ`.
- Time in seconds = `b × 60 / BPM`.

A measure in time signature N/D spans `N × 4/D` quarter-note units.
For changing tempo, absolute time requires the applicable tempo map rather
than a single BPM value.

In the example above, at 90 BPM in 4/4, each whole-note duration spans
four quarter notes (approximately 2.667 seconds). The second piano chord
begins halfway through the first measure, while the cello's first note
continues sounding.

## Comments

Semicolon-prefixed and hash-prefixed comments are ignored by the
converter. They are not musical events or timing instructions.

```text
; First measure
C4 q  E4 q  G4 h
```

## Representation boundaries

This compact format is not a complete specification of all MIDI messages.
In particular, its documented chord syntax groups pitches with the same
onset and duration; arbitrary overlapping voices in one track, distinct
velocities within a chord, continuous controller automation, pitch bends,
precise expressive timing, and complete tempo maps are not fully described
by this compact grammar. Their preservation in conversion depends on the
implementation and should not be assumed.

The original MIDI file remains authoritative for exact event timing and
message data. Instrument programs, velocities and note durations do not
fully specify the sound of a rendered performance (sample libraries,
articulations, effects, and mixing may also matter).

The repository also documents compatibility with its older raw MIDI-event
text format. That format is separate from the compact v2 notation described
here.

## Conversion

The repository's command-line interface supports the following directions
(after installing the package):

```bash
python -m text_to_midi.cli midi song.mid song.txt
python -m text_to_midi.cli text song.txt song.mid
```

## Source

Adapted and reorganized from the upstream
[PROMPT.md](https://github.com/potkolainen/text-to-midi/blob/main/PROMPT.md)
and [README](https://github.com/potkolainen/text-to-midi).
The upstream repository documents the format and is distributed under the
MIT license. This document is an independent reference to the documented
v2 notation, not a formal parser specification.
