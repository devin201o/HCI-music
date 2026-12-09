import { expect, it } from 'vitest';
import { useStore } from './store';

it('keeps the toolbar mood slots the user set, and frees a slot when its custom mood is removed', () => {
  const s = useStore.getState;
  const builtins = ['calm', 'uneasy', 'tense', 'triumphant', 'sad'];
  expect(s().moodSlots).toEqual(builtins);

  // adding a mood selects it but does not change the toolbar
  s().addCustomMood('night drive@0.1,0.4,0.6');
  expect(s().moodSlots).toEqual(builtins);
  expect(s().moodTool).toBe('night drive@0.1,0.4,0.6');
  expect(s().curveTool).toBe('mood');

  // dragging it onto "tense" replaces that chip; dragging a chip onto another swaps them
  s().setMoodSlot(2, 'night drive@0.1,0.4,0.6');
  expect(s().moodSlots).toEqual(['calm', 'uneasy', 'night drive@0.1,0.4,0.6', 'triumphant', 'sad']);
  s().setMoodSlot(0, 'sad');
  expect(s().moodSlots).toEqual(['sad', 'uneasy', 'night drive@0.1,0.4,0.6', 'triumphant', 'calm']);

  // re-adding the same name updates the chip in place
  s().addCustomMood('Night drive@-0.2,0.4,0.6');
  expect(s().customMoods).toEqual(['Night drive@-0.2,0.4,0.6']);
  expect(s().moodSlots[2]).toBe('Night drive@-0.2,0.4,0.6');

  // removing it gives the slot back to the missing built-in
  s().removeCustomMood('Night drive@-0.2,0.4,0.6');
  expect(s().customMoods).toEqual([]);
  expect(s().moodSlots).toEqual(['sad', 'uneasy', 'tense', 'triumphant', 'calm']);
  expect(s().moodTool).toBe(s().history.present.defaultMood);
});
