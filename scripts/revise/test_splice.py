from io import BytesIO
from itertools import accumulate
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import mido
from text_to_midi import text_to_midi

from inspect_score import inspect
from splice import parse_body, splice

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
START, END = 240000, 252480


def encoded(midi):
    out = BytesIO()
    midi.save(file=out)
    return out.getvalue()


def events(track):
    return [(tick, msg.copy(time=0))
            for tick, msg in zip(accumulate(msg.time for msg in track), track)]


def fixture(name):
    return json.loads((HERE / 'fixtures' / f'{name}.json').read_text())


class RealScoreTest(unittest.TestCase):
    def setUp(self):
        self.original = (ROOT / 'composition.mid').read_bytes()
        self.base = mido.MidiFile(file=BytesIO(self.original))

    def test_authoritative_fixture_compiles_byte_for_byte(self):
        self.assertEqual(encoded(text_to_midi((ROOT / 'composition.txt').read_text())), self.original)
        self.assertEqual(self.base.ticks_per_beat, 480)
        self.assertEqual(self.base.tracks[0][0], mido.MetaMessage('set_tempo', tempo=500000))
        self.assertEqual(self.base.length, 407.75)

    def test_identity_patch_on_each_of_the_five_instrument_tracks(self):
        self.assertEqual(encoded(splice(self.base, fixture('identity'))), self.original)

    def test_agent_context_labels_both_boundaries_without_changing_the_notes(self):
        ctx = inspect(self.base, START, END)
        tracks = {t['id']: t for t in ctx['tracks']}
        self.assertEqual(ctx['lengthTicks'], 12480)
        self.assertEqual(tracks['Brass']['reserved'], [(12240, 12480)])
        self.assertEqual(tracks['Brass']['crossing'], [[12240, 480, 114, 'Bb2 B2 E3 F3']])
        self.assertEqual(tracks['Clarinet']['after'][0], [12480, 720, 80, 'E5'])
        self.assertEqual(tracks['Pizzicato']['before'][-1][:2], [-480, 480])
        self.assertEqual(tracks['Drums']['channel'], 9)
        self.assertEqual(encoded(self.base), self.original)

    def test_a_real_change_is_local_and_does_not_change_setup_or_timing(self):
        # Populate the playback cache on the parent before calling splice.
        self.assertEqual(self.base.length, 407.75)
        patch = fixture('furtive')
        candidate = splice(self.base, patch)
        self.assertEqual(candidate.length, 407.75)
        self.assertEqual(encoded(self.base), self.original)
        self.assertNotEqual(encoded(candidate), self.original)
        reread = mido.MidiFile(file=BytesIO(encoded(candidate)))
        self.assertEqual(reread.ticks_per_beat, self.base.ticks_per_beat)
        self.assertEqual([t.name for t in reread.tracks], [t.name for t in self.base.tracks])
        for before, after in zip(self.base.tracks, reread.tracks):
            with self.subTest(track=before.name):
                if before.name not in patch['tracks']:
                    self.assertEqual(before, after)
                    continue
                self.assertNotEqual(before, after)

                def retained(track):
                    # A release at END may end a replaced note. Attacks there
                    # and releases after END must all survive the splice.
                    return [(tick, msg) for tick, msg in events(track)
                            if tick <= START or tick > END
                            or (tick == END and msg.type == 'note_on' and msg.velocity)
                            or msg.type not in ('note_on', 'note_off')]

                self.assertEqual(retained(before), retained(after))
        self.assertEqual(candidate.merged_track, reread.merged_track)
        pizz = events(reread.tracks[3])
        self.assertIn((START + 480, mido.Message('note_on', channel=2, note=35, velocity=74)), pizz)
        self.assertIn((START + 720, mido.Message('note_off', channel=2, note=35, velocity=0)), pizz)
        self.assertFalse(any(END - 240 < tick < END for tick, _ in pizz))

    def test_brass_can_change_without_touching_the_crossing_chord_or_next_attack(self):
        patch = fixture('identity')
        brass = patch['tracks']['Brass']
        patch['tracks'] = {'Brass': brass.replace('v122', 'v100', 1)}
        after = splice(self.base, patch)
        before_brass, after_brass = events(self.base.tracks[2]), events(after.tracks[2])
        self.assertNotEqual(before_brass, after_brass)
        protected = [(tick, msg) for tick, msg in after_brass if 252240 <= tick <= 252720]
        self.assertEqual(protected, [(t, m) for t, m in before_brass if 252240 <= t <= 252720])
        self.assertEqual([(tick, msg.type, msg.note) for tick, msg in protected], [
            (tick, kind, pitch) for tick, kind in [(252240, 'note_on'), (252720, 'note_off')]
            for pitch in (46, 47, 52, 53)
        ])
        self.assertIn((END, mido.Message('note_on', channel=0, note=76, velocity=80)), events(after.tracks[1]))
        patch['tracks']['Brass'] = patch['tracks']['Brass'].removesuffix('r e') + 'C2 e'
        with self.assertRaisesRegex(ValueError, 'protected boundary'):
            splice(self.base, patch)

    def test_wrong_duration_does_not_return_a_partial_edit(self):
        patch = fixture('furtive')
        # The new trailing rests last 90 + 103 + 288 ticks instead of 480.
        patch['tracks']['Clarinet'] = patch['tracks']['Clarinet'].replace(
            'E5 q. v84 F5 e v80', 'E5 q v84 r t. r s7 r e.5',
        )
        with self.assertRaisesRegex(ValueError, 'Clarinet: body occupies 12481 ticks; expected 12480'):
            splice(self.base, patch)
        self.assertEqual(encoded(self.base), self.original)

    def test_rejects_invalid_track_ids_and_intervals(self):
        patch = fixture('furtive')
        for key, value in [('startTick', True), ('endTick', START), ('endTick', 252480.0), ('endTick', 391441)]:
            with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, 'integer tick interval'):
                splice(self.base, {**patch, key: value})
        with self.assertRaisesRegex(ValueError, 'unknown instrument track'):
            splice(self.base, {**patch, 'tracks': {'Conductor': 'r w'}})


class BoundaryTest(unittest.TestCase):
    def test_left_crossing_note_and_adjacent_same_pitch_release_and_attack(self):
        score = text_to_midi('[Strings]\nC4 q. D4 e C4 e\n')
        patch = {'startTick': 480, 'endTick': 960, 'tracks': {'Strings': 'r e C4 e'}}
        expected = text_to_midi('[Strings]\nC4 q. C4 e C4 e\n')
        self.assertEqual(encoded(splice(score, patch)), encoded(expected))
        with self.assertRaisesRegex(ValueError, 'protected boundary'):
            splice(score, {**patch, 'tracks': {'Strings': 'D4 q'}})

    def test_removing_last_note_leaves_original_end_marker(self):
        base = text_to_midi('[Strings]\nC4 q D4 q\n')
        result = splice(base, {'startTick': 480, 'endTick': 960, 'tracks': {'Strings': 'r q'}})
        self.assertEqual(events(result.tracks[1])[-2:], [
            (480, mido.Message('note_off', note=60, velocity=0)),
            (960, mido.MetaMessage('end_of_track')),
        ])

    def test_tie_and_leading_and_trailing_rests_use_full_cursor(self):
        notes = parse_body('r e (C4 E4) e~ (C4 F4) e v63 r e', 480, 960)
        self.assertEqual([(n.start, n.end, n.pitch, n.velocity) for n in notes], [
            (240, 720, 60, 80), (240, 480, 64, 80), (480, 720, 65, 63)
        ])
        with self.assertRaisesRegex(ValueError, 'body occupies 720 ticks; expected 960'):
            parse_body('r e (C4 E4) e~ (C4 F4) e v63', 480, 960)

    def test_bodies_accept_music_only(self):
        for body in ('[Strings]\nC4 q', '@tempo 99\nC4 q', '@program 9\nC4 q',
                     'C4 q v128', 'C4 q v0', 'G#10 q', 'C4 y', '() q', '(C4 C4) q',
                     '(C4 q', 'C4 q~', 'C4 e~ r e', 'note_on channel=0', 'C4 q r q # hello'):
            with self.subTest(body=body), self.assertRaises(ValueError):
                parse_body(body, 480, 480)


class CommandLineTest(unittest.TestCase):
    def test_cli_only_creates_a_new_take_after_validation(self):
        with TemporaryDirectory() as temp:
            output = Path(temp) / 'take.mid'
            base = ROOT / 'composition.mid'

            def run(patch, *flags):
                return subprocess.run([sys.executable, HERE / 'splice.py', *flags, base, patch, output],
                                      capture_output=True, text=True)

            invalid = Path(temp) / 'duplicate.json'
            invalid.write_text('{"startTick":0,"startTick":240000,"endTick":252480,"tracks":{}}')
            self.assertIn('duplicate keys', run(invalid).stderr)
            self.assertFalse(output.exists())
            noop = run(HERE / 'fixtures' / 'identity.json', '--require-change')
            self.assertEqual(noop.returncode, 2)
            self.assertIn('did not change any sounding notes', noop.stderr)
            self.assertFalse(output.exists())
            first = run(HERE / 'fixtures' / 'furtive.json', '--require-change')
            self.assertEqual(first.returncode, 0, first.stderr)
            take = output.read_bytes()
            self.assertNotEqual(take, base.read_bytes())
            self.assertNotEqual(run(HERE / 'fixtures' / 'identity.json').returncode, 0)
            self.assertEqual(output.read_bytes(), take)


if __name__ == '__main__':
    unittest.main()
