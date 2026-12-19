# Animation dictionary viewer

Click a `.ycd` file in the Explorer or run **FiveM: Open Animation Dictionary**. The first clip starts playing automatically. For a dictionary with several clips, search by name or hash and select a result. Press Enter in the search box to play the first match.

**Details** shows or hides the clip list, timing, copy actions and Lua code. In a narrow editor these appear below the preview. The viewer is local and read-only. It refreshes when the file changes on disk.

## Playback

The camera frames the movement in the clip, including poses on the ground. The legend identifies the ped's left and right limbs. The grid sits one metre below the ped's origin and the green arrow marks the forward axis.

| Input | Action |
| --- | --- |
| Play or pause button, or Space with the figure focused | Start or pause playback |
| Timeline | Pause and scrub to a position |
| Previous or next frame button, or ← and → on the figure | Step one frame |
| Speed menu and **Loop** | Change the preview speed and repeat setting |
| Drag, Shift-drag or right-drag | Orbit, or pan with Shift or the right button |
| Scroll, `+` or `-` | Zoom |
| Camera menu | Choose Perspective, Front, Right, Back, Left or Top |
| **Reset view** or `0` | Restore the starting angle and fit the figure |
| **Copy phase** | Copy the position from 0 to 1 for `startPhase` or comparison with `GetEntityAnimCurrentTime` |

The timeline shows elapsed time and length at normal playback speed. A single pose appears as a still figure.

### Clips with multiple animations

A clip can use one animation for the body and another for the hands. The viewer plays the entries together, using each entry's start, end and rate. A shorter entry repeats over the clip. When two entries set the same bone's position or rotation, the preview uses the last one for that track. **Animations** shows the entry count and **Frames** describes the combined timeline.

A bone without an animated transform keeps its bind pose. **Preview details** lists any assumptions about missing positions and any bones omitted from the figure. You can still copy names and code for clips that animate an animal, vehicle or prop.

## Names and snippets

The dictionary name comes from the file name without `.ycd`. The clip name comes from inside the file.

| Action | Result |
| --- | --- |
| **Copy dictionary** | `anim@heists@box_carry@` |
| **Copy clip** | `idle` |
| **Copy both** | `'anim@heists@box_carry@', 'idle'` |
| **ox_lib** → **Copy code** | `lib.playAnim(cache.ped, 'dictionary', 'clip')` |
| **Natives** → **Copy code** | `RequestAnimDict`, a wait for `HasAnimDictLoaded`, `TaskPlayAnim` and `RemoveAnimDict` |

The native snippet plays the clip once with default blend speeds. Change the flag argument of `TaskPlayAnim` for looping, upper-body or movement-enabled playback.

## Limits

- Resource version 46, up to 64 MiB on disk and 128 MiB of expanded RSC7 pages.
- Up to 20,000 clips and 100,000 animation list entries per file.
- Up to four million values (frames × tracks) across a clip's source animations and another four million for the combined timeline, with at most 4,096 tracks and 65,535 combined frames.
- The figure shows the standard ped skeleton. It omits meshes, clothing, face and helper bones, props, root motion and events such as footsteps.

## Format sources

The reader and decoder are written for this extension. The layout and the channel encodings were checked against CodeWalker at commit `485d56bec00262ed7fa472261cce7bbc6202b96e` ([Clip.cs](https://github.com/dexyfex/CodeWalker/blob/485d56bec00262ed7fa472261cce7bbc6202b96e/CodeWalker.Core/GameFiles/Resources/Clip.cs)) and against openly published emote dictionaries: every decoded rotation has unit length, and files from four authors agree on the ped's bone offsets. The bone tags and parent links of the ped skeleton are the published bone list; the bind offsets are the values those animation files store.

Tests build their own dictionaries, covering each channel encoding; no game asset is distributed.
