# PhraseSlice compiler source

`midi.ts` and `phrase-slice.ts` are the runtime sources from the TypeScript PhraseSlice fork at `72bce31e477e68da7d4ab01f2277a2d96a429726` (a fork of [`potkolainen/text-to-midi`](https://github.com/potkolainen/text-to-midi)). The fork's manifest declares MIT. This snapshot has no runtime dependency on the fork checkout or the Python converter.

Local change: `parseDuration()` also accepts an explicit positive integer followed by `ticks`, so a host-inserted slice can split a tuplet without rounding. `phrase-slice.ts` is unchanged. The fork's verified `fixture_score.txt` is bundled as `scripts/revise/fixtures/phraseslices_score.txt`, with the uncertainty annotations removed.
