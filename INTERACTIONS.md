| Interaction | Video file that demonstrates it | Ready for `wizard_of_oz` | `wizard_of_oz` implemented |
|---|---|---|---|
| Load a local video using the file picker. | `Part 1.mp4` (0:00–0:05) | Yes — file loading and thumbnail extraction work locally. | ✓ |
| Reveal the initial score and mood trajectory after loading the video. | `Part 1.mp4` (0:04–0:20) | Needs simulation — present a prepared score and trajectory as the result of processing the video. | ✓ |
| Play and pause the video with its score. | `Part 1.mp4` (0:18–0:46, 0:54–1:12) | Yes — playback works with the loaded video and score. | ✓ |
| Jump back to the start. | `Part 1.mp4` (0:30–0:32, 0:53–0:55) | Yes — existing playback control. | ✓ |
| Adjust the score volume. | `Part 1.mp4` (0:07–0:10, 0:49–0:52) | Yes — existing playback control. | ✓ |
| Mute or unmute the video's own audio independently of the score. | `Part 1.mp4` (0:40–0:50) | Yes — existing playback control. | ✓ |
| Choose a target mood directly on the mood wheel. | `Part 2.mp4` (0:02–0:12) | Yes — the wheel sets the target locally. | ✓ |
| Paint a target mood onto a passage by dragging across the trajectory. | `Part 2.mp4` (0:12–0:16, 0:48–1:08) | Needs simulation — the drag works as-is; supply the revised audio and mood trajectory. | ✓ (Wry amusement replay) |
| **Prompt (addendum):** Paint a target mood with a nonblank **Prompt**, sent to the LLM as supplemental musical direction for that stroke. | `Part 5.mp4` (0:22–0:28, prompt entry) | Needs simulation — the field works as-is; stage a revision that follows both the painted mood and the supplemental direction. | ✓ (Wicked glee replay) |
| Zoom and pan the timeline. | `Part 3.mp4` (0:00–0:09) | Yes — existing timeline controls. | ✓ |
| Draw a tension curve on a passage and release to revise the music. | `Part 3.mp4` (0:10–0:20; revised take at 1:08) | Needs simulation — drawing works as-is; supply revised audio and a trajectory that matches the curve. | ✓ (guided tension replay) |
| Seek to a point on the timeline and audition the revised take. | `Part 3.mp4` (1:10–1:27); `Part 4.mp4` (1:08–1:20); `Part 5.mp4` (1:10–1:20, 2:29–2:38) | Yes — once the revised take is available. | ✓ |
| Undo a revision to return to the previous take. | `Part 4.mp4` (0:02–0:05) | Yes — existing take history, as long as the demo adds revisions to it. | ✓ |
| Use **Pick from trajectory** to sample an existing mood as the paint target. | `Part 4.mp4` (0:13–0:21) | Yes — samples the displayed trajectory. | ✓ |
| Cancel a revision while it is still processing. | `Part 4.mp4` (0:27–0:28) | Yes — reuse the existing Cancel control; simulated results must not appear after cancellation. | ✓ |
| Find a mood from text (e.g. “Carefree Joy”) and preview it on the wheel. | `Part 5.mp4` (0:04–0:14) | Needs simulation for open-ended input — use a prepared result for the demo query. The existing word-list fallback covers known terms. | |
| Give a mood a custom name and type a musical prompt (e.g. “more furtive, not louder”). | `Part 5.mp4` (0:22–0:28) | Yes — ordinary text entry. | ✓ |
| Save a mood suggestion to the palette. | `Part 5.mp4` (0:29–0:33) | Yes — once a suggestion is available. | ✓ |
| Apply a mood suggestion and use the search text as the paint prompt. | `Part 5.mp4` (0:33–0:36) | Yes — once a suggestion is available. | ✓ |
| Drag a still frame into **Prompt** to replace the prompt with a generated scene description. | `Part 5.mp4` (1:51–1:56) | Needs simulation — frame capture and dragging work as-is; supply the scene description. | |
| Drag the current mood swatch into the palette to save it. | `Part 5.mp4` (2:01–2:04) | Yes — existing palette interaction. | ✓ |
| Open the **Agent transcript** and inspect the submitted prompt, score reads, edits, lint feedback, and final seal. | `Part 5.mp4` (1:26–1:40); `Part 6.mp4` (0:06–0:21) | Needs simulation for staged revisions — the panel works as-is; replay transcript entries for the shown take. | |
