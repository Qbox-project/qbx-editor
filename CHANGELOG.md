# Changelog

Notable changes to the Qbox Lua extension. Releases follow the version of the
[qbx-lua](https://github.com/Qbox-project/qbx-lua) language server they bundle;
its changes are in that repository's release notes.

## Unreleased

### Added

- **Check SQL Queries:** unknown columns and placeholder counts that do not
  match are underlined in Lua database calls, checked against qbxsql schemas and
  the workspace's SQL migrations. `F12` on a table or column opens its declaration.
- **Convar Explorer:** follow a `GetConvar*` read through `server.cfg` and its
  `exec` includes to the value that applies, the assignments it overrides and the
  script's fallback. Client reads of a setting only the server has are marked.
- **State Bag Explorer:** the readers, writers and change handlers of a state key
  across resources, with bag scope and replication.
- **Check Resource API Changes:** compare a resource's exports and events with
  Git HEAD and open the calls in other resources that a change breaks.
- **Resource tests:** run the `*_test.lua` files of a resource from the VS Code
  Testing panel, with fixtures for players, exports and natives. Needs Lua 5.4 on
  the PATH or in `qbxLua.testing.luaPath`.
- **Placement Capture:** record a position or polygon in game with
  `/qbx_capture`, preview it and insert it into Lua as `vec4` or `vec3` values.
  **Install Placement Companion** adds the resource it needs to a development server.
- **OneSync Entity Inspector:** record a vehicle or ped with `/qbx_inspect` and
  compare its visibility, owner, routing bucket and state keys on the server and
  up to two clients. **Install OneSync Inspector Companion** adds the resource it needs.
- **Profiler captures:** open a `profiler saveJSON` file to inspect slow frames,
  jump to the Lua functions in them and compare resource times with a second capture.
- **NUI scenarios:** record messages, clicks and callbacks in the NUI preview,
  save them as a `*.nui-scenario.json` file in the resource and replay them.
- **Audio editor:** search compiled audio dictionaries (`.dat54.rel`,
  `.dat151.rel` and others), copy records and add sounds. **Create Playable Sound**
  maps an event to a wave and gives the Lua call that plays it, and **Trace Sound**
  follows an event to its wave to find out why it is silent. DAT4 files are read-only.
- **Wave banks:** play mono PCM and ADPCM streams of an `.awc`, and add or
  replace streams from mono 16-bit WAV files.
- **Text dictionaries:** search and edit `.gxt2` files and compare two languages.
- **Viewers for more game files:** `.ymt` metadata and `.ymf` map manifests,
  `.ypt` particle effects with a Lua playback snippet, and `.ynv` navigation
  meshes and `.ynd` road paths, which can also be laid over a map.
- **Go to Game Asset Definition:** `F12` on a literal particle effect, sound event
  or text label in Lua opens the file that defines it.
- **Compare Asset with Git HEAD:** see what changed inside a binary asset, such as
  a replaced audio stream or an edited text entry.
- **Set Up Pull Request Asset Checks:** a GitHub Actions workflow that reports the
  asset warnings a pull request introduces, for Enhanced and Legacy separately.

### Changed

- The asset browser shows the files one edition loads, starting with Enhanced, and
  reports vehicle texture dictionaries that only the other edition has. A file in
  both `stream` and `stream_enhanced` is not a duplicate.

### Fixed

- The asset browser no longer reports audio `data_file` entries as missing when the
  resource has the compiled `.rel` file.
- Escapes such as `\x41` and `\u{e9}` in manifest and Lua locale strings are decoded.

## 2.1.0

### Added

- Set `qbxLua.workspace.ignoreDir` to skip files and folders during Lua indexing
  and diagnostics. Changing the setting refreshes the workspace immediately.
- The animation viewer plays `.ycd` clips that combine multiple animations and
  frames the camera around the motion, including poses on the ground.
- Open **Textures** in a `.ydr`, `.ydd` or `.yft` to inspect embedded images and
  export a full-size PNG. Livery fragments with a placeholder quad open on the
  artwork. The texture view also works without WebGL.

### Changed

- Asset viewers use the VS Code interface font with larger labels. Model and
  animation previews share camera controls, and the details panel can be
  hidden or viewed below the preview in a narrow editor.

### Fixed

- The bundled language server keeps unsaved changes in sync with Rename and
  diagnostics on Windows. It also picks up changes to workspace folders,
  manifests and project exclusions without a restart.
- The texture editor keeps concurrent edits during PNG import, restores
  backups when the original is missing, and refuses saves larger than the
  reader supports. Exporting all textures keeps existing files and gives
  colliding names distinct filenames.
- The animation viewer starts a new loop at fractional frame boundaries
  while still showing the final pose at the end of the clip.
- `server.cfg` checks include the dependencies of category members, resolve
  aliases declared by manifests and refresh when a manifest changes.

## 2.0.0

### Added

- **Restart the resource you are editing:** `Ctrl+Alt+R` (`Ctrl+Cmd+R` on macOS),
  the editor and tab menus, and an editor title button act on the resource of
  the active file. **Ensure Resource** and **Refresh Server Resource List** are
  new, and a reply that the server cannot find a resource offers a refresh.
- **Tool list on the status bar:** clicking **Qbox Lua** lists every tool, with
  the actions for the resource being edited first. The item now also shows in
  editors that are not Lua, in a workspace with resources.
- **Map, model, texture and animation viewers:** `.ymap`, `.ytyp`, `.ydr`, `.ydd`,
  `.yft`, `.ybn`, `.ytd`, `.dds` and `.ycd` files open in viewers, with a FiveM
  sidebar and a getting-started walkthrough.
- **Check Resource Data:** vehicle and weapon metadata against streamed files,
  data files clients never receive, mod kit and siren IDs used twice, assets two
  resources stream under one name, assets too large to stream reliably, and
  Asset Escrow settings. Escrowed resources show a lock in the sidebar.
- **Locale Matrix:** missing translations and placeholder differences per language.
- **server.cfg support:** highlighting, completion, hovers, `exec` links and
  checks of what a server starts against the resources beside the file.
- **Reference catalogs:** blip sprites and colours, markers, and vehicle, ped
  and weapon models in the FiveM reference tab.
- **Save PNG** in the asset browser for the texture mip and channels shown.
- **Texture editing:** replace, add, rename and delete the textures of a `.ytd`
  from PNG files in the texture viewer, with undo and an ordinary save. Sizes,
  mip levels and BC1, BC3 or BC7 compression are worked out from the image.
  **New Texture Dictionary from Images** makes a `.ytd`, and textures export
  as PNG at full size.
- **Runtime log:** the followed file is remembered per workspace, errors and
  warnings are coloured and can be shown alone, and `@resource/file.lua:12`
  traces are links in the integrated terminal.
- **Copy MCP Configuration** for Claude Code, Cursor, VS Code and other
  assistants, with a launcher path that survives extension updates.
- **Restricted Mode:** language features, the reference and the viewers work in
  a workspace that is not trusted.
- Tool tabs are restored after a window reload.
- Packages for Windows ARM64 and Alpine Linux x64/ARM64.

### Changed

- A resource action returns once the server has answered instead of always
  waiting three seconds.
- `qbxLua.library`, `diagnostics`, `inlayHints` and `semanticTokens` are window
  settings, as one language server serves the whole window.
- The whole-manifest snippet is offered in manifest files only.
- The warning about other Lua extensions appears only in workspaces with FiveM resources.
- The shared SQL highlighting grammar keeps at most 256 query functions and is
  written atomically; **Reset SQL Highlighting Functions** drops those of other workspaces.

### Fixed

- Restarting the language server while it was starting could leave two servers running.
- A build that emptied or created a folder without Lua files, such as `web/dist`,
  caused a full reindex.
- Activation no longer waits for the language server to index the workspace.
- Every Lua completion asked the language server for the quote style.

## 1.2.1 and earlier

See [GitHub Releases](https://github.com/Qbox-project/qbx-editor/releases).
