# Open a game asset

Game files open in a viewer instead of the "binary file" notice.

| File | What you get |
| --- | --- |
| `.ymf`, `.ymf.xml` | Read the map manifest's dependency groups. Click a binary manifest or use **FiveM: Open Map Manifest Viewer** for its XML export. |
| `.ymap`, `.ytyp` | Entities, interiors, rooms, portals and car generators with world coordinates. Copy a position as `vec3`, a door as a Lua table, or a room as an `ox_lib` box zone. Pick any point on the top-down map. Export binary files as XML. |
| `.ydr`, `.ydd`, `.yft` | A 3D preview with detail levels, materials and the model's size. Select **Textures** to inspect embedded images and export PNGs. |
| `.ybn` | The collision mesh, coloured by surface type. |
| `.ymt` | An XML preview of the metadata. Choose **Open as XML** to search or save the decoded document, or **Edit XML source** if the file already contains text. |
| `.ycd` | Play clips on a skeleton, including clips with multiple animations. Scrub, step by frame and copy Lua playback code. |
| `.dat54.rel`, `.dat151.rel` and related audio dictionaries | Search records, duplicate one under a new name, or add a DAT54 Simple Sound for an existing wave stream. |
| `.awc` | Select a stream to preview a sound effect. Add or replace a WAV in a supported mono SFX bank. |
| `.ypt` | Select a particle effect, inspect its emitters and textures, and copy a CfxLua snippet. |
| `.ynv`, `.ynd` | Inspect pedestrian polygons, road links and lanes. Add adjacent tiles or open a YMAP and overlay paths on its entities. |
| `.gxt2` | Search and edit text entries or compare translations with another language file. |
| `.ytd`, `.dds` | Every texture with its mip levels and channels, and copyable names. In a `.ytd`, replace, add or delete textures from PNG files. |

Use VS Code's Save and Undo commands for edits to a texture dictionary,
audio dictionary, wave bank or text dictionary.
